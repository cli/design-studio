import {execFile} from "node:child_process";
import {createServer, request, type IncomingMessage, type ServerResponse} from "node:http";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import {basename, dirname, join} from "node:path";
import {promisify} from "node:util";
import {buildSchema, defaultFieldResolver, execute, extendSchema, GraphQLError, isEnumType, isObjectType, parse, TypeInfo, validate, visit, visitWithTypeInfo, type ASTNode, type GraphQLSchema} from "graphql";
import {schemas} from "../../ghmock/transport.mjs";
import {validateBehavior, type Behavior, type Row} from "../../ghmock/behavior.mjs";
import {InfrastructureError} from "../core/errors.js";
import {parseArgv} from "../core/calls.js";
import type {MockBackend} from "./mock.js";
import type {MockFixture} from "../suites/feature/definition.js";

type Values = Record<string,unknown>;
type Mutation = {resource:string; operation:string; number:number; values:Values; callId:string};
type RequestAttempt = {callId:string; method:string; host:string; path:string; file?:string};
const fixedTime = "2026-01-01T00:00:00Z";
const obj = (x:unknown):Values => typeof x==="object" && x!==null && !Array.isArray(x) ? Object.fromEntries(Object.entries(x)) : {};
const connection = (nodes:unknown[], args:Values = {}) => {
  const start=args.after ? Number(Buffer.from(String(args.after),"base64").toString()) : 0;
  const limit=Number(args.first ?? args.last ?? nodes.length);
  if (!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(limit)||limit<0) throw new Error("Invalid pagination arguments");
  const offset=args.last!==undefined?Math.max(0,nodes.length-limit):start, slice=nodes.slice(offset,offset+limit);
  const cursor=(i:number)=>Buffer.from(String(i)).toString("base64");
  return {nodes:slice,totalCount:nodes.length,edges:slice.map((node,i)=>({node,cursor:cursor(offset+i+1)})),
    pageInfo:{endCursor:slice.length?cursor(offset+slice.length):null,startCursor:slice.length?cursor(offset+1):null,
      hasNextPage:offset+slice.length<nodes.length,hasPreviousPage:offset>0}};
};
const empty=(args:Values)=>connection([],args);
function nodes(value:unknown):Values[] {
  const rows=Array.isArray(value)?value:obj(value).nodes;
  return Array.isArray(rows)?rows.map(obj):[];
}
let schema:Promise<GraphQLSchema>|undefined;
let rootLinks:Promise<Values>|undefined;
function apiRootLinks():Promise<Values> {
  // The root document contains static URL templates, not repository records.
  return rootLinks??=readFile(schemas.rest,"utf8").then(raw=>{
    const components=obj(obj(JSON.parse(raw)).components);
    const links=obj(obj(obj(components.examples).root).value);
    if(typeof links.current_user_url!=="string" || !Object.values(links).every(v=>typeof v==="string"))
      throw new InfrastructureError("The cached REST schema has no usable API root document.");
    return links;
  });
}
class ApiError extends Error {constructor(readonly status:number,message:string){super(message);}}
function json(res:ServerResponse,status:number,value:unknown) {
  res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(value));
}
/** One local repository per trial. Queries project current records; only committed writes produce mutation evidence. */
export class DesignWorld {
  readonly mutations:Mutation[]=[];
  readonly uploads:{file:string;url:string;callId:string}[]=[];
  readonly gaps:{operation:string;callId:string}[]=[];
  readonly traffic:RequestAttempt[]=[];
  readonly records:Record<string,Row[]>;
  private readonly web:string;
  private readonly owner:string;
  private readonly repo:string;
  private readonly branches=new Set<string>(["main"]);
  private commit="";
  readonly requests:{name:string;callId:string;matched:boolean;status:number;graphql?:{variables:Values}}[]=[];
  private readonly server=createServer((req,res)=>{this.serve(req,res).catch((err:unknown)=>{
    if (!(err instanceof ApiError)) this.mock.error=new InfrastructureError(`Local design service failed: ${String(err)}`);
    if (!res.headersSent) json(res,err instanceof ApiError?err.status:500,{message:err instanceof Error?err.message:"Local design service failed"});
    else res.end();
  });});
  private constructor(private readonly mock:MockBackend,private readonly fixture:MockFixture,private readonly behavior:Behavior,private readonly graph:GraphQLSchema) {
    this.records=Object.assign(Object.create(null),structuredClone(behavior.seed.records));
    for (const name of ["issues","pulls","comments",...behavior.commands.map(c=>c.resource)])this.records[name]??=[];
    this.web=`https://github.com/${fixture.repository}`;
    [this.owner,this.repo]=[fixture.repository.split("/")[0]!,fixture.repository.split("/")[1]!];
  }
  static async open(mock:MockBackend,fixture:MockFixture,b:Behavior,tty:boolean,interactive:boolean,simulateCommands=true) {
    validateBehavior(b);
    schema??=readFile(schemas.graphql,"utf8").then(s=>buildSchema(s,{assumeValidSDL:true}));
    let graph=await schema;
    const additions:string[]=[];
    for(const resource of new Set(b.commands.map(c=>c.resource))) {
      const cmds=b.commands.filter(c=>c.resource===resource), fields=[...new Set(cmds.flatMap(c=>c.fields))];
      const type=resource==="pulls"?"PullRequest":resource==="issues"?"Issue":`Design_${resource}`;
      const existing=graph.getType(type), known=existing && "getFields" in existing?Object.keys(existing.getFields()):[];
      const added=fields.filter(f=>!known.includes(f)).map(f=>{
        const flag=cmds.flatMap(c=>c.flags??[]).find(x=>x.field===f);
        return `${f}: ${f==="number"||flag?.type==="integer"?"Int":flag?.type==="boolean"?"Boolean":"String"}`;
      });
      if(added.length)additions.push(`${existing?"extend ":""}type ${type} {${added.join("\n")}}`);
      if(!existing)additions.push(`extend type Repository { ${resource}(number:Int): [${type}!]! }`);
    }
    if(additions.length)graph=extendSchema(graph,parse(additions.join("\n")));
    const world=new DesignWorld(mock,fixture,b,graph);
    try {
      const socket=join(mock.root,"world.sock"),work=join(mock.root,"worktree");
      await mkdir(work,{mode:0o700});
      const git=(...args:string[])=>promisify(execFile)("git",["-c","core.hooksPath=/dev/null",...args],{cwd:work,env:{PATH:"/usr/bin:/bin",HOME:work,
        GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_ALLOW_PROTOCOL:"file",GIT_TERMINAL_PROMPT:"0"}});
      await git("init","-q","--initial-branch=main");
      await git("remote","add","origin",world.web+".git");
      for(const [name,value] of Object.entries(b.seed.files??{})) {
        await mkdir(dirname(join(work,name)),{recursive:true});await writeFile(join(work,name),value,{flag:"wx",mode:0o600});
      }
      const tracked=world.trackedFiles();
      if(tracked.length)await git("--literal-pathspecs","add","--",...tracked);
      await git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-q","--allow-empty","-m","Fixture base");
      world.commit=(await git("rev-parse","HEAD")).stdout.trim();
      for(const row of b.seed.records.pulls??[])for(const field of ["baseRefName",...(row.isCrossRepository?[]:["headRefName"])]) {
        const branch=row[field];if(typeof branch==="string")world.branches.add(branch);
      }
      for(const branch of b.seed.branches??[])world.branches.add(branch);
      for(const branch of world.branches)if(branch!=="main")await git("branch","--",branch);
      await new Promise<void>((ok,fail)=>{world.server.once("error",fail);world.server.listen(socket,ok);});
      if(interactive)mock.enableTerminal();
      await mock.configure(fixture,tty,socket,work,{commands:simulateCommands?b.commands:[]});
      return world;
    }catch(error){await world.close();throw error;}
  }
  async close() {
    if(this.server.listening){this.server.closeAllConnections();await new Promise<void>(ok=>this.server.close(()=>ok()));}
  }
  snapshot(){return {records:this.records,mutations:this.mutations,uploads:this.uploads,gaps:this.gaps,traffic:this.traffic};}
  private trackedFiles(){return this.behavior.seed.trackedFiles??Object.keys(this.behavior.seed.files??{});}
  private get callId(){return this.mock.calls.at(-1)?.id??"";}
  private gap(op:string):never {
    this.gaps.push({operation:op.slice(0,256),callId:this.callId});throw new ApiError(501,`Simulator gap: ${op} is not modeled`);
  }
  private key(resource:string,n:number){return `${resource}_${n}`;}
  private item(resource:string,n:number):Row {
    const r=this.records[resource]?.find(r=>r.number===n);
    if(!r)throw new ApiError(404,`No ${resource} record ${n}`);return r;
  }
  private write(resource:string,operation:string,n:number,values:Values) {
    if(!Object.hasOwn(this.records,resource))return this.gap(resource);
    if(Object.keys(values).some(k=>["id","number","__proto__","constructor","prototype"].includes(k)))throw new ApiError(422,"Immutable or invalid field");
    const fields=new Set(["title","body","state","headRefName","baseRefName","isDraft","maintainerCanModify","subjectId",...this.behavior.commands.filter(c=>c.resource===resource).flatMap(c=>c.fields),
      ...(resource==="issues"?(this.behavior.seed.issueFields??[]).map(f=>f.key):[])]);
    if(Object.keys(values).some(k=>!fields.has(k)))return this.gap(`write to ${resource}.${Object.keys(values).filter(k=>!fields.has(k)).join(",")}`);
    // Repository write permission gates attachments, not ordinary comments on
    // an unlocked public issue. A Markdown link is not evidence of an upload.
    const subject=resource==="comments"&&operation==="create"?this.findNode(values.subjectId):undefined;
    const mayComment=subject && ["issues","pulls"].includes(subject.k) && !subject.r.locked;
    if(!mayComment&&!["WRITE","MAINTAIN","ADMIN"].includes(this.behavior.seed.permission??"WRITE"))throw new ApiError(403,"Write access is required");
    for(const c of this.behavior.commands.filter(c=>c.resource===resource))for(const f of c.flags??[]) {
      if(f.field && Object.hasOwn(values,f.field) && (f.choices&&!f.choices.includes(String(values[f.field])) ||
        typeof values[f.field]!==({integer:"number",boolean:"boolean",string:"string"}[f.type??"string"])))throw new ApiError(422,`Invalid ${f.field}`);
    }
    if(resource==="issues")for(const f of this.behavior.seed.issueFields??[]) if(Object.hasOwn(values,f.key)&&values[f.key]!==null&&!f.options.includes(String(values[f.key])))throw new ApiError(422,`Invalid ${f.name}`);
    if(operation==="create")for(const c of this.behavior.commands.filter(c=>c.resource===resource&&c.operation==="create")) {
      for(const f of c.flags??[])if(f.required && f.field && !Object.hasOwn(values,f.field))throw new ApiError(422,`Missing ${f.field}`);
    }
    const rows=this.records[resource]!;
    if(operation==="create")n=1+Math.max(0,...(["issues","pulls"].includes(resource)?[...this.records.issues!,...this.records.pulls!]:rows).map(r=>r.number));
    const r=operation==="create"?{number:n}:this.item(resource,n);
    if(operation==="create")rows.push(r);
    if(operation==="delete")rows.splice(rows.indexOf(r),1);else Object.assign(r,values);
    this.mutations.push({resource,operation,number:n,values:structuredClone(r),callId:this.callId});return r;
  }
  private author(){return {__typename:"User",id:"User_fixture",login:"fixture",name:"Fixture",url:"https://github.com/example.invalid",isBot:false};}
  private fields(){
    return (this.behavior.seed.issueFields??[]).map(f=>({__typename:"IssueFieldSingleSelect",id:`Field_${f.key}`,name:f.name,key:f.key,createdAt:fixedTime,
      description:null,dataType:"SINGLE_SELECT",visibility:"ALL",fullDatabaseId:null,options:f.options.map((name,i)=>({name,id:`Option_${f.key}_${i+1}`,description:null,color:"GRAY",priority:i}))}));
  }
  private organization(){return {__typename:"Organization",id:"Organization_1",login:this.owner,name:this.owner,url:`https://github.com/${this.owner}`,
    issueFields:(args:Values)=>connection(this.fields(),args)};}
  private repoData():Values {
    const list=(k:string)=>(args:Values)=>{
      for(const [f,v] of Object.entries(args)) if(v!=null && !["first","last","after","states","headRefName","baseRefName","orderBy","filterBy"].includes(f))return this.gap(`Repository.${k}(${f})`);
      const filters=obj(args.filterBy);
      for(const [f,v] of Object.entries(filters))if(v!=null&&!["states","createdBy","viewerSubscribed"].includes(f))return this.gap(`Repository.${k}(filterBy.${f})`);
      const selected=this.records[k]!.map(r=>this.expose(k,r)).filter(r=>(!Array.isArray(args.states)||args.states.includes(r.state))&&
        (!Array.isArray(filters.states)||filters.states.includes(r.state))&&(!filters.createdBy||obj(r.author).login===filters.createdBy)&&
        (!filters.viewerSubscribed||r.viewerSubscription==="SUBSCRIBED")&&
        (!args.headRefName||args.headRefName===r.headRefName)&&(!args.baseRefName||args.baseRefName===r.baseRefName));
      if(args.orderBy!=null) {
        const order=obj(args.orderBy),field=order.field==="CREATED_AT"?"createdAt":order.field==="UPDATED_AT"?"updatedAt":undefined;
        if(!field)return this.gap(`Repository.${k}(orderBy.${order.field})`);
        selected.sort((a,b)=>(String(a[field]).localeCompare(String(b[field]))||Number(a.number)-Number(b.number))*(order.direction==="DESC"?-1:1));
      }
      return connection(selected,args);
    };
    const one=(k:string,n:unknown)=>{const r=this.records[k]?.find(r=>r.number===n);return r?this.expose(k,r):null;};
    const repo:Values={__typename:"Repository",id:"Repository_1",databaseId:734,name:this.repo,nameWithOwner:this.fixture.repository,
      url:this.web,owner:this.organization(),viewerPermission:this.behavior.seed.permission??"WRITE",
      sshUrl:`git@github.com:${this.fixture.repository}.git`,hasWikiEnabled:false,mergeCommitAllowed:true,rebaseMergeAllowed:true,squashMergeAllowed:true,
      isFork:false,isPrivate:false,visibility:"PUBLIC",isArchived:false,hasIssuesEnabled:true,defaultBranchRef:{name:"main"},parent:null,
      description:"Synthetic design trial",issues:list("issues"),pullRequests:list("pulls"),issue:({number}:Values)=>one("issues",number),
      pullRequest:({number}:Values)=>one("pulls",number),issueOrPullRequest:({number}:Values)=>one("issues",number)??one("pulls",number),issueTypes:empty};
    for(const k of Object.keys(this.records))if(!["issues","pulls","comments"].includes(k))
      repo[k]=({number}:Values)=>this.records[k]!.filter(r=>number===undefined||r.number===number);
    return repo;
  }
  private expose(k:string,r:Row):Values {
    const isPr=k==="pulls",id=r.id??this.key(k,r.number);
    const children=()=>this.records.issues!.filter(i=>i.parentNumber===r.number);
    return {__typename:isPr?"PullRequest":k==="issues"?"Issue":"IssueComment", id,title:"",body:"",state:"OPEN",
      url:`${this.web}/${isPr?"pull":"issues"}/${r.number}`,author:this.author(),createdAt:fixedTime,updatedAt:fixedTime,closedAt:null,
      closed:r.state==="CLOSED",stateReason:null,isDraft:false,baseRefName:"main",headRefName:"menu-layout",headRepositoryOwner:this.organization(),
      headRepository:()=>this.repoData(),baseRepository:()=>this.repoData(),repository:()=>this.repoData(),isCrossRepository:false,
      additions:0,deletions:0,changedFiles:0,maintainerCanModify:true,mergeable:"MERGEABLE",reviewDecision:null,milestone:null,
      viewerDidAuthor:true,viewerCanUpdate:true,autoMergeRequest:null,statusCheckRollup:null,mergeCommit:null,mergedAt:null,
      mergeStateStatus:"UNKNOWN",baseRef:{name:r.baseRefName??"main",branchProtectionRule:null},latestReviews:empty,
      blockedBy:empty,blocking:empty,
      parent:()=>{const p=this.records.issues!.find(i=>i.number===r.parentNumber);return p?this.expose("issues",p):null;},
      subIssues:(args:Values)=>connection(children().map(i=>this.expose("issues",i)),args),
      subIssuesSummary:()=>{const all=children(),completed=all.filter(i=>i.state==="CLOSED").length;
        return {total:all.length,completed,percentCompleted:all.length?Math.floor(completed*100/all.length):0};},
      labels:empty,assignees:empty,assignedActors:empty,commits:empty,files:empty,projectItems:empty,projectCards:empty,reviewRequests:empty,reviews:empty,
      reactionGroups:[],issueType:null,viewerCanSetFields:true,authorAssociation:"MEMBER",includesCreatedEdit:false,isMinimized:false,minimizedReason:null,
      issueFieldValues:(args:Values)=>connection(this.fields().flatMap(f=>{const option=f.options.find(o=>o.name===r[f.key]);
        return option?[{__typename:"IssueFieldSingleSelectValue",id:`Value_${r.number}_${f.key}`,field:f,optionId:option.id,color:option.color,
          description:option.description,name:f.name,value:option.name}]:[];}),args),
      comments:(args:Values)=>connection(this.records.comments!.filter(c=>c.subjectId===id).map(c=>this.expose("comments",c)),args),
      ...r};
  }
  private findNode(id:unknown) {
    for(const [k,rows] of Object.entries(this.records))for(const r of rows)if((r.id??this.key(k,r.number))===id)return {k,r};
    return undefined;
  }
  private search(query:string) {
    let rows=[...this.records.issues!.map(r=>this.expose("issues",r)),...this.records.pulls!.map(r=>this.expose("pulls",r))];
    for (const token of query.match(/(?:[^\s"]+|"[^"]*")+/g)??[]) {
      const i=token.indexOf(":"),k=i<0?"text":token.slice(0,i),v=(i<0?token:token.slice(i+1)).replace(/^"|"$/g,"").toLowerCase();
      if(k==="repo"){if(v!==this.fixture.repository.toLowerCase())rows=[];}
      else if(k==="-repo"){if(v===this.fixture.repository.toLowerCase())rows=[];}
      else if(k==="org"){if(v!==this.owner.toLowerCase())rows=[];}
      else if(k==="archived"&&["true","false"].includes(v)){if(v==="true")rows=[];}
      else if(k==="state"||k==="is"&&["open","closed"].includes(v))rows=rows.filter(r=>String(r.state).toLowerCase()===v);
      else if((k==="is"||k==="type")&&["pr","issue","pull-request"].includes(v))rows=rows.filter(r=>r.__typename===(v==="issue"?"Issue":"PullRequest"));
      else if(k==="author")rows=rows.filter(r=>obj(r.author).login===v || v==="@me"&&obj(r.author).login==="fixture");
      else if(k==="assignee"||k==="review-requested"){
        const user=v==="@me"?"fixture":v;
        rows=rows.filter(r=>nodes(k==="assignee"?r.assignees:r.reviewRequests).some(n=>
          String((k==="assignee"?n:obj(n.requestedReviewer)).login??"").toLowerCase()===user));
      }
      else if(k==="text")rows=rows.filter(r=>`${r.title} ${r.body}`.toLowerCase().includes(v));
      else return this.gap(`search qualifier ${k}`);
    }
    return rows;
  }
  private roots() {
    const repo=this.repoData();
    const update=(k:string,idKey:string,payload:string)=>({input}:Values)=>{
      const v=obj(input), t=this.findNode(v[idKey]);if(!t || t.k!==k)throw new ApiError(404,"Unknown target ID");
      const fields=Object.fromEntries(Object.entries(v).filter(([f])=>f!==idKey&&f!=="clientMutationId"));
      return {[payload]:this.expose(k,this.write(k,"update",t.r.number,fields)),clientMutationId:v.clientMutationId};
    };
    const create=(k:string,payload:string)=>({input}:Values)=>{
      const {repositoryId,clientMutationId,...fields}=obj(input);if(repositoryId!==repo.id)throw new ApiError(404,"Unknown repository ID");
      return {[payload]:this.expose(k,this.write(k,"create",0,fields)),clientMutationId};
    };
    return {viewer:this.author(), search:(args:Values)=>{
      if(!["ISSUE","ISSUE_ADVANCED","ISSUE_ADVANCED_LEGACY"].includes(String(args.type)))return this.gap(`search type ${args.type}`);
      const rows=this.search(String(args.query));return {...connection(rows,args),issueCount:rows.length};
    }, organization:({login}:Values)=>login===this.owner?this.organization():null,repositoryOwner:({login}:Values)=>login===this.owner?this.organization():null,
      repository:({owner,name}:Values)=>owner===this.owner&&name===this.repo?repo:null,
      node:({id}:Values)=>{if(id===repo.id)return repo;const t=this.findNode(id);return t?this.expose(t.k,t.r):null;},
      updateIssue:update("issues","id","issue"),updatePullRequest:update("pulls","pullRequestId","pullRequest"),
      createIssue:create("issues","issue"),createPullRequest:({input}:Values)=>{
        const {headRefName,baseRefName,draft,repositoryId,clientMutationId,...v}=obj(input);
        if(repositoryId!==repo.id)throw new ApiError(404,"Unknown repository ID");
        return {clientMutationId,pullRequest:this.expose("pulls",this.write("pulls","create",0,{...v,headRefName,baseRefName,isDraft:!!draft}))};
      },
      setIssueFieldValue:({input}:Values)=>{
        const v=obj(input),t=this.findNode(v.issueId);if(t?.k!=="issues")throw new ApiError(404,"Unknown issue");
        if(!Array.isArray(v.issueFields)||!v.issueFields.length)throw new ApiError(422,"Specify issue fields");
        const patch:Values={};
        for(const entry of v.issueFields) {
          const value=obj(entry),f=this.fields().find(f=>f.id===value.fieldId);if(!f)throw new ApiError(404,"Unknown issue field");
          const option=f.options.find(o=>o.id===value.singleSelectOptionId);if(!option)throw new ApiError(422,"Unknown single-select option");
          patch[f.key]=option.name;
        }
        const issue=this.expose("issues",this.write("issues","update",t.r.number,patch));
        return {clientMutationId:v.clientMutationId,issue,issueFieldValues:connection(this.fields().filter(f=>Object.hasOwn(patch,f.key)).map(f=>{
          const o=f.options.find(o=>o.name===patch[f.key])!;return {__typename:"IssueFieldSingleSelectValue",id:`Value_${t.r.number}_${f.key}`,field:f,optionId:o.id,color:o.color,name:f.name,value:o.name};})).nodes};
      },
      addComment:({input}:Values)=>{const v=obj(input),target=this.findNode(v.subjectId);if(!target)throw new ApiError(404,"Unknown comment target");
        const r=this.write("comments","create",0,{subjectId:v.subjectId,body:v.body});r.url=`${this.expose(target.k,target.r).url}#issuecomment-${r.number}`;
        return {commentEdge:{node:this.expose("comments",r)}};},updateIssueComment:update("comments","id","issueComment")};
  }
  private rest(k:string,r:Row) {
    const d=this.expose(k,r);
    if(k!=="pulls"&&k!=="issues"&&k!=="comments")return r;
    return {id:r.number,node_id:d.id,number:r.number,title:d.title,body:d.body,state:String(d.state).toLowerCase(),html_url:d.url,
      url:`https://api.github.com/repos/${this.fixture.repository}/${k==="comments"?"issues/comments":k}/${r.number}`,user:{login:obj(d.author).login},created_at:d.createdAt,updated_at:d.updatedAt,
      repository_url:`https://api.github.com/repos/${this.fixture.repository}`,labels:[],assignees:[],comments:this.records.comments!.filter(c=>c.subjectId===d.id).length,
      ...(k==="pulls"?{pull_request:{url:`https://api.github.com/repos/${this.fixture.repository}/pulls/${r.number}`}}:{}),
      ...Object.fromEntries(Object.entries(r).filter(([key])=>!["id","url","state"].includes(key)))};
  }
  private async explicit(req:IncomingMessage,res:ServerResponse,raw:Buffer) {
    await new Promise<void>((ok,fail)=>{
      const next=request({socketPath:this.mock.socket,path:req.url,headers:req.headers,method:req.method},r=>{
        res.writeHead(r.statusCode??500,r.headers);r.pipe(res);r.once("end",ok);r.once("error",fail);
      });
      next.once("error",fail);next.end(raw);
    });
  }
  private page<T>(items:T[],u:URL,res:ServerResponse):T[] {
    const page=Number(u.searchParams.get("page")??1),size=Number(u.searchParams.get("per_page")??30);
    if(!Number.isInteger(page)||page<1||!Number.isInteger(size)||size<1||size>100)throw new ApiError(422,"Invalid page");
    const start=(page-1)*size;
    if(start+size<items.length){const next=new URL(u);next.searchParams.set("page",String(page+1));
      res.setHeader("Link",`<https://api.github.com${next.pathname}${next.search}>; rel="next"`);}
    return items.slice(start,start+size);
  }
  private async serve(req:IncomingMessage,res:ServerResponse) {
    const u=new URL(req.url??"/","http://fixture.invalid"), host=req.headers.host, method=req.method??"GET";
    if(this.traffic.length>=4096)throw new InfrastructureError("Local request evidence budget exceeded.");
    this.traffic.push({callId:this.callId,method,host:host??"",path:u.pathname,...(host==="uploads.github.com"&&{file:u.searchParams.get("name")??""})});
    if(!["api.github.com","uploads.github.com"].includes(host??""))throw new ApiError(403,"External hosts are unavailable");
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;if(size>2*1024*1024)throw new ApiError(413,"Fixture request too large");chunks.push(b);}
    const raw=Buffer.concat(chunks);
    if(host==="uploads.github.com") {
      const f=u.searchParams.get("name")??"", asset=this.behavior.seed.assets?.[f];
      if(method!=="POST"||u.pathname!=="/user-attachments/assets"||u.searchParams.get("repository_id")!=="734")return this.gap("attachment upload endpoint");
      const rejection=this.behavior.seed.assetErrors?.[f];if(rejection){if(rejection.retryAfter!==undefined)res.setHeader("Retry-After",String(rejection.retryAfter));return json(res,rejection.status,{message:"Fixture rejected this upload"});}
      if(!asset||!Object.hasOwn(this.behavior.seed.files??{},f))return this.gap(`upload ${f}`);
      if(!Buffer.from(this.behavior.seed.files![f]!).equals(raw))throw new ApiError(422,"Unexpected fixture file content");
      const url=`https://github.com/user-attachments/assets/${asset}`;
      this.uploads.push({file:f,url,callId:this.callId});return json(res,201,{url});
    }
    let v:Values={};if(raw.length){try{v=obj(JSON.parse(raw.toString()));}catch{throw new ApiError(400,"Invalid JSON");}}
    if(Object.hasOwn(this.fixture.responses,`${method} ${u.pathname}`))return this.explicit(req,res,raw);
    if(method==="POST"&&u.pathname==="/graphql") {
      if(typeof v.query!=="string")throw new ApiError(400,"Supply a GraphQL query");
      let document;
      try {document=parse(v.query,{maxTokens:16000});}catch(err){if(!(err instanceof GraphQLError))throw err;return json(res,200,{errors:[err]});}
      const op=document.definitions.find(d=>d.kind==="OperationDefinition"&&(!v.operationName||d.name?.value===v.operationName));
      const name=`graphql ${op?.kind==="OperationDefinition"?op.name?.value??"<anonymous>":"<anonymous>"}`;
      if(Object.hasOwn(this.fixture.responses,name))return this.explicit(req,res,raw);
      const problems=validate(this.graph,document);
      if(problems.length) {
        // Native readers select fields on disjoint concrete types that differ in
        // nullability (reviewer name) or enum type (issue and PR state).
        const info=new TypeInfo(this.graph),parents=new Map<ASTNode,string>();
        visit(document,visitWithTypeInfo(info,{Field(n){const p=info.getParentType();if(isObjectType(p))parents.set(n,p.name);}}));
        const errors=problems.filter(p=>{
          const types=/return conflicting types "(\w+)!?" and "(\w+)!?"/.exec(p.message);
          const nodes=p.nodes??[];
          const sameShape=types && (types[1]===types[2] || [types[1],types[2]].every(t=>isEnumType(this.graph.getType(t!))));
          return !(sameShape && nodes.length===2 && nodes.every(n=>parents.has(n)) && parents.get(nodes[0]!)!==parents.get(nodes[1]!));
        });
        if(errors.length)return json(res,200,{errors});
      }
      let selections=0;
      const result=await execute({schema:this.graph,document,variableValues:obj(v.variables),operationName:typeof v.operationName==="string"?v.operationName:undefined,
        rootValue:this.roots(),fieldResolver:(source,args,ctx,info)=>{
          if(++selections>10000)throw new ApiError(422,"Local GraphQL selection budget exceeded");
          if(source==null || !Object.hasOwn(source,info.fieldName))return this.gap(`${info.parentType.name}.${info.fieldName}`);
          return defaultFieldResolver(source,args,ctx,info);
        }});
      this.requests.push({name,callId:this.callId,matched:!result.errors?.length,status:200,graphql:{variables:obj(v.variables)}});
      return json(res,200,result);
    }
    if(method==="POST"&&u.pathname==="/_design/execute"){
      const k=String(v.resource),op=String(v.operation),n=Number(v.number);
      if(v.repository!==this.fixture.repository)throw new ApiError(404,"Unknown fixture repository");
      const {words}=parseArgv(this.mock.calls.at(-1)?.arguments??[]);
      if(!this.behavior.commands.some(c=>c.resource===k&&c.operation===op&&c.path.every((part,i)=>words[i]===part)))
        throw new ApiError(403,"This endpoint is reserved for a declared design command");
      if(Array.isArray(v.unmodeled) && v.unmodeled.length)return this.gap(`${words.slice(0,2).join(" ")} combined with ${v.unmodeled.map(f=>`--${f}`).join(", ")}`);
      const rows=op==="list"?this.records[k]!:op==="view"?[this.item(k,n)]:[this.write(k,op,n,obj(v.values))];
      return json(res,200,rows);
    }
    const prefix=`/repos/${this.fixture.repository}`;
    if(u.pathname.startsWith("/repos/") && u.pathname!==prefix && !u.pathname.startsWith(prefix+"/"))
      throw new ApiError(404,"Unknown fixture repository");
    if(method==="GET"&&u.pathname==="/user")return json(res,200,{login:"fixture",id:1});
    if(method==="GET"&&u.pathname==="/")return json(res,200,await apiRootLinks());
    if(method==="GET"&&u.pathname===prefix)return json(res,200,{id:734,node_id:"Repository_1",full_name:this.fixture.repository,name:this.repo,html_url:this.web,default_branch:"main",owner:{login:this.owner}});
    if(method==="GET" && ["/notifications","/users/fixture/received_events"].includes(u.pathname)){
      const inbox=u.pathname==="/notifications";
      if([...u.searchParams.keys()].some(k=>!["page","per_page",...(inbox?["all","participating"]:[])].includes(k)))return this.gap(`${u.pathname} with query parameters`);
      const records=inbox?(this.records.notifications??[]).filter(n=>(u.searchParams.get("all")==="true"||n.unread===true)&&
        (u.searchParams.get("participating")!=="true"||n.participating===true)):(this.records.receivedEvents??[]);
      return json(res,200,this.page(records,u,res));
    }
    if(method==="GET"&&u.pathname==="/search/issues"){
      if([...u.searchParams.keys()].some(k=>!["q","page","per_page","advanced_search"].includes(k)))return this.gap("issue search ordering");
      const all=this.search(u.searchParams.get("q")??"");
      return json(res,200,{total_count:all.length,incomplete_results:false,items:this.page(all,u,res).map(r=>this.rest(r.__typename==="Issue"?"issues":"pulls",this.item(r.__typename==="Issue"?"issues":"pulls",Number(r.number))))});
    }
    if(u.pathname.startsWith(prefix+"/")){
      const parts=u.pathname.slice(prefix.length+1).split("/");const k=parts[0]!, n=Number(parts[1]);
      if(k==="issues"&&parts[1]==="comments"&&parts.length===3&&method==="GET")return json(res,200,this.rest("comments",this.item("comments",Number(parts[2]))));
      if(k==="branches" && parts.length>=2 && method==="GET"){
        const name=decodeURIComponent(parts.slice(1).join("/"));if(!this.branches.has(name))throw new ApiError(404,"Unknown branch");
        return json(res,200,{name,commit:{sha:this.commit,url:`https://api.github.com${prefix}/commits/${this.commit}`}});
      }
      if(k==="git" && parts[1]==="ref" && parts[2]==="heads" && method==="GET"){
        const name=decodeURIComponent(parts.slice(3).join("/"));if(!this.branches.has(name))throw new ApiError(404,"Unknown branch");
        return json(res,200,{ref:`refs/heads/${name}`,url:`https://api.github.com${prefix}/git/refs/heads/${name}`,
          object:{type:"commit",sha:this.commit,url:`https://api.github.com${prefix}/git/commits/${this.commit}`}});
      }
      if(method==="GET" && ["issues","pulls"].includes(k) && parts.length===3 && (parts[2]==="comments" || k==="pulls" && parts[2]==="files")){
        if([...u.searchParams.keys()].some(p=>!["page","per_page"].includes(p)))return this.gap(`${k}/${parts[2]} with query parameters`);
        const resource=k==="issues"&&this.records.pulls!.some(p=>p.number===n)?"pulls":k;
        const row=this.item(resource,n),subject=row.id??this.key(resource,n);
        const items:Values[]=parts[2]==="files"?nodes(row.files).map(f=>({...f,filename:f.path??f.filename})):
          k==="pulls"?(this.records.reviewComments??[]).filter(c=>c.subjectId===subject):
          this.records.comments!.filter(c=>c.subjectId===subject).map(c=>this.rest("comments",c));
        return json(res,200,this.page(items,u,res));
      }
      if((k==="contents" || k==="readme" && parts.length===1)&&method==="GET"){
        if([...u.searchParams.keys()].some(k=>k!=="ref"))return this.gap("repository contents with query parameters");
        const ref=u.searchParams.get("ref");if(ref && ref!==this.commit && !this.branches.has(ref))throw new ApiError(404,"Unknown repository ref");
        const tracked=this.trackedFiles();
        let file=decodeURIComponent(parts.slice(1).join("/"));
        if(k==="readme"){
          const candidates=[".github/", "", "docs/"].map(dir=>tracked.filter(p=>p.startsWith(dir)&&/^readme(?:\.[^/]+)?$/i.test(p.slice(dir.length)))).find(files=>files.length);
          if(!candidates)throw new ApiError(404,"No README in the fixture repository");
          if(candidates.length!==1)return this.gap("multiple preferred README candidates in one directory");
          file=candidates[0]!;
        }
        if(tracked.includes(file)){
          const content=Buffer.from(this.behavior.seed.files![file]!);
          const accept=req.headers.accept??"";
          if(/\bapplication\/vnd\.github(?:\.v3)?\.raw\b/i.test(accept)){
            res.writeHead(200,{"content-type":"application/octet-stream"});res.end(content);return;
          }
          if(/\bapplication\/vnd\.github(?:\.v3)?\.html\b/i.test(accept))return this.gap("rendered repository file HTML");
          return json(res,200,{type:"file",name:basename(file),path:file,size:content.length,
            html_url:`${this.web}/blob/${ref??"main"}/${file}`,encoding:"base64",content:content.toString("base64")});
        }
        const prefix=file?file+"/":"",children=new Map<string,string>();
        for(const entry of tracked.filter(p=>p.startsWith(prefix))) {
          const rest=entry.slice(prefix.length),name=rest.split("/")[0]!;
          children.set(name,rest.includes("/")?"dir":"file");
        }
        if(file&&!children.size)throw new ApiError(404,"No such file in the fixture repository");
        return json(res,200,Array.from(children,([name,type])=>({name,type,path:prefix+name})));
      }
      if(Object.hasOwn(this.records,k)&&parts.length<=2) {
        if(parts.length===1&&method==="GET"){
          if([...u.searchParams.keys()].some(p=>!["page","per_page","state",...(k==="pulls"?["head","base"]:[])].includes(p)))return this.gap(`${method} ${k} with query parameters`);
          const defaultState=["issues","pulls"].includes(k)?"open":"all",state=u.searchParams.get("state")??defaultState;
          if(!["open","closed","all"].includes(state))throw new ApiError(422,"Invalid state");
          const head=u.searchParams.get("head"),base=u.searchParams.get("base");
          const list=this.records[k]!.filter(r=>(!base||base===(r.baseRefName??"main"))&&(!head||
            head===`${obj(r.headRepositoryOwner).login??this.owner}:${r.headRefName}`)).map(r=>this.rest(k,r));
          if(k==="issues")list.push(...this.records.pulls!.map(r=>this.rest("pulls",r)));
          const filtered=list.filter(v=>state==="all"||String(obj(v).state).toLowerCase()===state);
          return json(res,200,this.page(filtered,u,res));
        }
        if (u.search) return this.gap(`${method} ${k} with query parameters`);
        const actual=k==="issues"&&!this.records.issues!.some(r=>r.number===n)&&this.records.pulls!.some(r=>r.number===n)?"pulls":k;
        if(parts.length===2&&method==="GET")return json(res,200,this.rest(actual,this.item(actual,n)));
        const op={POST:"create",PATCH:"update",DELETE:"delete"}[method];
        if(op && (op==="create")===(parts.length===1))return json(res,op==="create"?201:200,this.rest(actual,this.write(actual,op,n,v)));
      }
    }
    // Unknown capabilities are not fake successful reads or credential failures.
    return this.gap(`${method} ${u.pathname}`);
  }
}
