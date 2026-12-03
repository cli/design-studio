// Public CLI behavior and initial facts are separate from private assertions.
const name = /^[a-z][a-zA-Z0-9_]{0,63}$/, word = /^[a-z][a-z0-9-]{0,63}$/;
const reserved = new Set(["__proto__", "prototype", "constructor"]);
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const expect = (ok, message) => { if (!ok) throw new Error(`Invalid behavior model: ${message}`); };
const keys = (v, allowed) => expect(object(v) && Object.keys(v).every(k=>allowed.includes(k)), `expected ${allowed.join(", ")}`);
const id = v => typeof v === "string" && name.test(v) && !reserved.has(v) && !Object.hasOwn(Object.prototype,v);
const path = p => Array.isArray(p) && p.length>=2 && p.length<=4 && p.every(v=>typeof v==="string" && word.test(v) && !reserved.has(v));
const text = v => typeof v==="string" && v.trim() && v.length<=2048;
const unique = a => new Set(a).size===a.length;
const scalar = v => typeof v==="string" || typeof v==="boolean" || Number.isSafeInteger(v) || v===null;
function bounded(v) {
  const raw=JSON.stringify(v);
  expect(raw && raw.length<=256*1024 && !/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [\w ]*PRIVATE KEY-----)/.test(raw),"use bounded synthetic data, not credentials");
}
export function validateSeed(seed) {
  bounded(seed); keys(seed,["records","files","trackedFiles","branches","assets","assetErrors","issueFields","permission"]);
  expect(object(seed.records) && Object.keys(seed.records).length<=32,"supply record collections");
  for (const [resource,rows] of Object.entries(seed.records)) {
    expect(id(resource) && Array.isArray(rows) && rows.length<=200,"invalid record collection");
    expect(rows.every(r=>object(r) && Number.isSafeInteger(r.number) && r.number>0 && Object.keys(r).every(id)) && unique(rows.map(r=>r.number)),"records need distinct positive numbers");
  }
  for(const name of ["files","assets","assetErrors"])expect(seed[name]===undefined||object(seed[name]),`${name} must be an object`);
  for (const [k,v] of Object.entries(seed.files??{})) {
    expect(/^[\w.-]+(?:\/[\w.-]+)*$/.test(k) && !k.split("/").some(c=>c.startsWith(".")) && typeof v==="string","supply relative, non-hidden synthetic files");
  }
  if(seed.trackedFiles!==undefined)expect(Array.isArray(seed.trackedFiles)&&unique(seed.trackedFiles)&&seed.trackedFiles.every(f=>typeof f==="string"&&Object.hasOwn(seed.files??{},f)),"trackedFiles must name distinct seeded files");
  if(seed.branches!==undefined)expect(Array.isArray(seed.branches)&&seed.branches.length<=64&&unique(seed.branches)&&seed.branches.every(b=>typeof b==="string"&&/^[a-zA-Z0-9][\w./-]{0,127}$/.test(b)),"invalid fixture branch names");
  for(const [k,v] of Object.entries(seed.assets??{})) expect(/^[\w.-]+$/.test(k) && typeof v==="string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v),"assets map filenames to synthetic UUIDs");
  for(const [k,v] of Object.entries(seed.assetErrors??{})){keys(v,["status","retryAfter"]);expect(Object.hasOwn(seed.files??{},k)&&[403,404,422,429].includes(v.status) && (v.retryAfter===undefined||Number.isSafeInteger(v.retryAfter)&&v.retryAfter>=0),"invalid synthetic upload rejection");}
  if(seed.issueFields!==undefined) {
    expect(Array.isArray(seed.issueFields)&&seed.issueFields.length<=32,"invalid issue field definitions");
    for(const f of seed.issueFields){keys(f,["key","name","options"]);expect(id(f.key)&&!["number","id","title","body","state"].includes(f.key)&&text(f.name)&&Array.isArray(f.options)&&f.options.length>0&&f.options.length<=64&&f.options.every(text)&&unique(f.options),"invalid single-select field");}
    expect(unique(seed.issueFields.map(f=>f.key))&&unique(seed.issueFields.map(f=>f.name)),"duplicate issue fields");
  }
  expect(seed.permission===undefined || ["READ","TRIAGE","WRITE","MAINTAIN","ADMIN"].includes(seed.permission),"unknown repository permission");
  return seed;
}
export function validateBehavior(model) {
  bounded(model);keys(model,["version","commands","seed"]);
  expect(model.version===1 && Array.isArray(model.commands) && model.commands.length<=64,"supply version 1 and at most 64 commands");
  validateSeed(model.seed);
  const paths=new Set();
  for(const c of model.commands) {
    keys(c,["path","description","resource","operation","trigger","flags","fields","output"]);
    expect(path(c.path) && text(c.description) && id(c.resource) && ["create","view","list","update","delete"].includes(c.operation),"supply a command path, description, collection, and operation");
    const key=c.path.join(" ");expect(!paths.has(key),"duplicate command path");paths.add(key);
    expect(Array.isArray(c.fields) && c.fields.length && c.fields.every(id) && unique(c.fields),"supply distinct output fields");
    expect(!c.output || c.fields.includes(c.output),"default output must name a declared field");
    const flags=c.flags??[];expect(Array.isArray(flags)&&flags.length<=24,"invalid flags");
    for (const f of flags) {
      keys(f,["name","short","help","field","required","type","choices","prompt"]);
      expect(typeof f.name==="string" && word.test(f.name) && text(f.help) && (!f.field||c.fields.includes(f.field)) && !["number","id"].includes(f.field),"invalid flag or field binding");
      expect(!f.short||/^[a-zA-Z]$/.test(f.short),"invalid flag shorthand");
      expect(!f.type||["string","integer","boolean"].includes(f.type),"invalid flag type");
      expect(f.required===undefined||typeof f.required==="boolean","invalid required flag");
      expect(f.prompt===undefined||text(f.prompt),"invalid prompt label");
      expect(!f.choices||Array.isArray(f.choices)&&f.choices.length&&f.choices.every(text)&&(!f.type||f.type==="string"),"choices require a string flag");
    }
    expect(unique(flags.map(f=>f.name))&&unique(flags.map(f=>f.short).filter(Boolean)),"duplicate flags");
    expect(!c.trigger || flags.some(f=>f.name===c.trigger),"trigger must name a declared flag");
  }
  return model;
}
export function validateOutcome(o) {
  bounded(o);keys(o,["resource","operation","number","fields","count","route","flags","printField","uploads","exit"]);
  expect(id(o.resource) && ["create","update","delete"].includes(o.operation) && path(o.route),"supply a mutation and its feature route");
  expect(o.number===undefined||Number.isSafeInteger(o.number)&&o.number>0,"invalid target number");
  expect(o.count===undefined||Number.isSafeInteger(o.count)&&o.count>0&&o.count<=64,"invalid mutation count");
  expect(o.exit===undefined||Number.isSafeInteger(o.exit)&&o.exit>=0&&o.exit<=255,"invalid feature exit code");
  expect(object(o.fields) && Object.entries(o.fields).every(([k,v])=>id(k)&&scalar(v)),"expected fields must contain scalar values");
  expect(o.printField===undefined||id(o.printField),"invalid output field");
  expect(o.flags===undefined||Array.isArray(o.flags)&&o.flags.every(f=>/^--?[\w-]+(?:\|--?[\w-]+)*$/.test(f)),"invalid adoption flags");
  expect(o.uploads===undefined||Array.isArray(o.uploads)&&o.uploads.every(v=>typeof v==="string"&&/^[\w.-]+$/.test(v)),"invalid expected uploads");
  return o;
}
