import assert from "node:assert/strict";
import {access, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test, {type TestContext} from "node:test";
import {MockBackend} from "./backends/mock.js";
import {DesignWorld} from "./backends/design-world.js";
import {DesignBackend} from "./backends/design.js";
import {readFeature, type FeatureDefinition} from "./suites/feature/definition.js";
import {FeatureGrader,featureReviewFacts} from "./suites/feature/suite.js";
import {evidenceFile} from "./core/evidence.js";
import {mockSetup} from "../ghmock/transport.mjs";
import type {GraderInput} from "@microsoft/vally";

const cli=fileURLToPath(new URL("../../bin/gh-design",import.meta.url));
const ready=await access(cli).then(()=>true,e=>{if(e.code==="ENOENT")return false;throw e;});
const skip=!ready?"Build the design CLI first.":(await mockSetup(cli)).missing.join(" ")||false;
async function trial(t:TestContext,name:string,setup?:(f:FeatureDefinition)=>void) {
  const f=await readFeature(fileURLToPath(new URL(`../testdata/shared-world/${name}.json`,import.meta.url)));
  setup?.(f);
  const m=await MockBackend.open(cli,()=>{});t.after(()=>m.close());
  const w=await DesignWorld.open(m,f.fixture,f.behaviorModel!,false,false);
  t.after(()=>w.close());
  const run=(...args:string[])=>m.command(args);
  const ok=async(...args:string[])=>{const r=await run(...args);assert.equal(r.exit,0,`${args.join(" ")}: ${r.stderr}`);return r.stdout};
  const evidence=async(output:string)=>{
    const dir=await mkdtemp(join(tmpdir(),"gh-design-grade-"));t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(join(dir,evidenceFile),JSON.stringify({version:3,suite:"feature",backend:"design",calls:m.calls,
      snapshot:{steps:f.steps,repository:f.fixture.repository,requests:w.requests,world:w.snapshot(),outcome:f.outcome}}));
    return {trajectory:{artifactDir:dir,output}} as GraderInput;
  };
  const grades=async(output:string)=>{
    const input=await evidence(output);
    return Promise.all((["task","route"] as const).map(async k=>(await new FeatureGrader(k).grade(input)).passed));
  };
  return {f,m,w,run,ok,grades,evidence};
}

test("PR video readbacks accept native spellings and read the committed edit rather than a prerecorded answer", {skip}, async t=>{
  const {f,w,run,ok,grades}=await trial(t,"pr-video"), before=f.behaviorModel!.seed.records.pulls![0]!.body;
  assert.deepEqual(JSON.parse(await ok("pr","view","42","--json","body")),{body:before});
  assert.match(await ok("pr","view","42"),/Fix the narrow menu layout/);
  assert.match(await ok("issue","view","42"),/Fix the narrow menu layout/);
  const bad=await run("pr","view","42","-q",".body");
  assert.equal(bad.exit,1);assert.match(bad.stderr,/cannot use `--jq` without specifying `--json`/);
  assert.equal(w.mutations.length,0);
  await ok("pr","edit","42","--body-file","video.md","--attach","./walkthrough.mp4");
  const after=f.outcome!.fields.body as string;
  for(const a of [["pr","view","--json=body","--jq=.body","--","42"],["pr","view","42","--json","body","-q",".body"],
    ["api","repos/{owner}/{repo}/pulls/42","--jq",".body"],["api","graphql","-F","n=42","-f",
      'query=query DifferentName($n:Int!){r:repository(owner:"example.invalid",name:"monas-cafe"){p:pullRequest(number:$n){...Fields}}} fragment Fields on PullRequest{b:body}',"-q",".data.r.p.b"]])
    assert.equal(await ok(...a),after+"\n");
  assert.equal(w.mutations.length,1);assert.deepEqual(w.uploads.map(x=>x.file),["walkthrough.mp4"]);assert.deepEqual(w.gaps,[]);
  assert.deepEqual(await grades(after),[true,true]);
});

test("greenfield commands create arbitrary records, share API state and advertise normal CLI help", {skip}, async t=>{
  const {ok,w,run,grades}=await trial(t,"handoff");
  assert.match(await ok("help"),/handoff/);assert.match(await ok("help","handoff","create"),/--title/);
  const name="A title that is not in the storyboard", id=(await ok("handoff","-R","github.com/example.invalid/garden","create","-t",name)).trim();
  assert.deepEqual(await grades(name),[false,true],"using the right mutation and saving the wrong title are different grades");
  assert.notEqual(id,"17");assert.equal(await ok("handoff","view","--json=title","--jq=.title","--",id),name+"\n");
  assert.equal(await ok("api",`repos/{owner}/{repo}/handoffs/${id}`,"--jq",".title"),name+"\n");
  await ok("api",`repos/{owner}/{repo}/handoffs/${id}`,"-X","PATCH","-f","title=Changed through the API");
  assert.equal(await ok("handoff","view",id),"Changed through the API\n");
  assert.equal(await ok("issue","list","--limit","5"),"");
  assert.deepEqual(w.gaps,[]);const missing=await run("api","repos/{owner}/{repo}/actions/runs");
  assert.notEqual(missing.exit,0);assert.match(missing.stderr,/Simulator gap/);assert.equal(w.gaps.length,1);
});

test("local validation owns its traffic, not the agent's discovery reads", {skip}, async t=>{
  const {f,ok,run,grades,evidence}=await trial(t,"pr-video",f=>{
    delete f.outcome;
    f.steps=[{route:["pr","create"],flags:["--dry-run","--attach"],exit:1,noRequests:true}];
  });
  await ok("api","repos/{owner}/{repo}","--jq",".default_branch");
  assert.deepEqual(await grades(""),[false,false],"a preliminary read alone cannot satisfy the task");
  const invalid=await run("pr","create","--dry-run","--title","test","--body","test","--attach","./walkthrough.mp4");
  assert.equal(invalid.exit,1);assert.match(invalid.stderr,/not supported when using `--dry-run`/);
  assert.deepEqual(await grades(""),[true,true]);
  const review=await featureReviewFacts(await evidence(""));
  assert.equal(review.invocations[0]!.httpAttempts?.length,1);
  assert.deepEqual(review.invocations[0]!.matchingFeatureRoutes,[]);
  assert.deepEqual(review.invocations[1]!.httpAttempts,[]);
  assert.deepEqual(review.invocations[1]!.matchingFeatureRoutes,[["pr","create"]]);
  f.steps=[{route:["api"],exit:1,noRequests:true}];
  assert.equal((await run("api","repos/{owner}/{repo}/issues/999")).exit,1);
  assert.deepEqual(await grades(""),[false,true],"an actual HTTP attempt by the failing command is not exempt");
});

test("a failed fixture lookup cannot establish that the agent failed an unattempted step", {skip}, async t=>{
  const {f,ok,run,evidence,grades}=await trial(t,"pr-video");
  await run("api","repos/{owner}/{repo}/actions/runs");
  await ok("repo","view","--json","nameWithOwner");
  const refusal={route:["pr","create"],flags:["--dry-run","--attach"],exit:1 as const,noRequests:true as const};
  for(const ordered of [false,true]) {
    if(ordered){delete f.outcome;f.steps=[refusal];}
    for(const kind of ["task","route"] as const) {
      const input=await evidence("");
      await assert.rejects(new FeatureGrader(kind).grade(input),/Simulator gap: GET .*actions\/runs/);
    }
  }
  await ok("pr","comment","42","--body","Unrequested comment");
  assert.deepEqual(await grades(""),[false,false],"the fixture gap cannot excuse an unrelated committed write");
  await run("pr","create","--dry-run","--attach","./walkthrough.mp4");
  assert.deepEqual(await grades(""),[true,true],"the step itself is gradeable after a successful local rejection");
});

test("supporting reads distinguish untracked files, issue comments, review comments and repository activity", {skip}, async t=>{
  const {ok,run,w}=await trial(t,"pr-video",f=>{
    const seed=f.behaviorModel!.seed;
    seed.files!["docs/README.md"]="checked in";seed.trackedFiles=["docs/README.md"];seed.branches=["demo"];
    seed.records.issues=[{number:85,title:"Parent"},{number:87,title:"Child",parentNumber:85,assignees:{totalCount:1,nodes:[{id:"User_fixture",databaseId:1,login:"fixture",name:"Fixture"}]}}];
    seed.records.comments=[{number:7,subjectId:"pulls_42",body:"Ordinary comment"}];
    seed.records.reviewComments=[{number:2,subjectId:"pulls_42",body:"Inline review",id:2}];
    seed.records.pulls![0]!.headRefName="menu-layout";
    seed.permission="READ";
  });
  assert.equal(await ok("api","repos/{owner}/{repo}/contents","-q",".[].name"),"docs\n");
  assert.equal(await ok("api","/","-q",".current_user_url"),"https://api.github.com/user\n");
  await ok("auth","status");
  assert.match(await ok("repo","view"),/checked in/);
  assert.equal(await ok("api","repos/{owner}/{repo}/readme","-H","Accept: application/vnd.github.raw+json"),"checked in");
  assert.equal(await ok("api","repos/{owner}/{repo}/contents/docs/README.md?ref=demo","-q",".content"),Buffer.from("checked in").toString("base64")+"\n");
  assert.match((await run("api","repos/{owner}/{repo}/contents/walkthrough.mp4")).stderr,/404/);
  assert.equal(await ok("api","repos/{owner}/{repo}/branches/demo","-q",".name"),"demo\n");
  assert.equal(await ok("api","repos/{owner}/{repo}/git/ref/heads/demo","-q",".object.sha"),await ok("api","repos/{owner}/{repo}/branches/demo","-q",".commit.sha"));
  assert.equal(await ok("api","repos/{owner}/{repo}/pulls?head=example.invalid:menu-layout&base=main","-q",".[].number"),"42\n");
  assert.match(await ok("issue","view","87"),/Child/);
  assert.equal(await ok("issue","view","85","--json","subIssuesSummary","--jq",".subIssuesSummary.total"),"1\n");
  assert.match(await ok("status"),/Child/);assert.match(await ok("pr","status"),/42/);
  const comments="repos/{owner}/{repo}/issues/42/comments";
  assert.equal(await ok("api",comments,"-q",".[].body"),"Ordinary comment\n");
  assert.equal(await ok("api","repos/{owner}/{repo}/pulls/42/comments","-q",".[].body"),"Inline review\n");
  assert.equal((await run("issue","comment","87","--attach","./walkthrough.mp4")).exit,1);
  assert.deepEqual(w.mutations,[]);assert.deepEqual(w.uploads,[]);
  await ok("issue","comment","87","--body","Plain comment");
  assert.equal(await ok("api","repos/{owner}/{repo}/issues/87/comments","-q",".[].body"),"Plain comment\n");
  assert.deepEqual(w.gaps,[]);
});

test("legacy screen operations remain available while preliminary reads use the real local CLI", {skip}, async t=>{
  const {m,f}=await trial(t,"pr-video"), legacy=new DesignBackend(()=>{});
  legacy.configure({help:"Propose a garden walk.",operations:[{route:["garden","walk"],args:["garden","walk","today"],screens:[{stdout:"Ready\n",stderr:"",exit:0}]}]},m);
  const handler=legacy.tools[0]?.handler;assert.ok(handler);
  const invoke=(args:string[])=>handler({args},{toolCallId:"control",toolName:"gh",sessionId:"control",arguments:{args}});
  const read=await invoke(["pr","view","--json=body","--jq=.body","--","42"]);
  assert.deepEqual(JSON.parse(JSON.stringify(read)).stdout,f.behaviorModel!.seed.records.pulls![0]!.body+"\n");
  assert.equal(JSON.parse(JSON.stringify(await invoke(["garden","walk","--","today"]))).stdout,"Ready\n");
  legacy.close();
});

test("stateful issue fields grade mutation and adoption independently of exploratory reads", {skip}, async t=>{
  for(const raw of [false,true])await t.test(raw?"direct GraphQL mutation":"proposed CLI flag",async t=>{
    const {ok,w,grades}=await trial(t,"issue-field");
    const res=JSON.parse(await ok("api","graphql","-f",'query={organization(login:"example.invalid"){issueFields(first:5){nodes{... on IssueFieldSingleSelect{id name options{id name}}}}}}'));
    const field=res.data.organization.issueFields.nodes[0], opt=field.options.find((o:{name:string})=>o.name==="High");
    const issue=JSON.parse(await ok("issue","view","42","--json","id,number"));
    assert.equal(await ok("issue","view","42","--json","priority","-q",".priority"),"Normal\n");
    const url="https://github.com/example.invalid/garden/issues/42";
    assert.deepEqual(JSON.parse(await ok("issue","view",url,"--json","url,priority,author")),{
      url,priority:"Normal",author:JSON.parse(await ok("issue","view","42","--json","author")).author});
    assert.deepEqual(JSON.parse(await ok("issue","list","--state","closed","--json","url,priority")),[]);
    assert.deepEqual(JSON.parse(await ok("issue","list","--state","open","--json","url,priority")),[{url,priority:"Normal"}]);
    if(raw)await ok("api","graphql","-f",'query=mutation Apply($input:SetIssueFieldValueInput!){setIssueFieldValue(input:$input){issue{number}}}',"-f",`input[issueId]=${issue.id}`,
      "-f",`input[issueFields][][fieldId]=${field.id}`,"-f",`input[issueFields][][singleSelectOptionId]=${opt.id}`);
    else await ok("issue","-R","example.invalid/garden","edit","--priority=High","--","42");
    const output=await ok("issue","view","--json=priority","--jq=.priority","--","42");
    assert.equal(output,"High\n");assert.deepEqual(w.gaps,[]);assert.deepEqual(await grades(output),[true,!raw]);
    if(!raw){await ok("issue","edit","42","--priority","High");assert.deepEqual(await grades(output),[false,false]);}
  });
});
