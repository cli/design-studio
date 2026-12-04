import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { captureEvalLog, readSavedLog } from "../eval-log.mjs";
import { evaluations } from "../evals.mjs";
import { commandJournal, protectEvidence, runTimeline } from "../eval-timeline.mjs";
import { key, newDesign } from "../model.mjs";

async function root(t) {
  const dir = await mkdtemp(join(tmpdir(), "studio-log-")); t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}
const pipes = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });

test("runner logs are readable before child exit, redact across chunks, and survive reopening after failure", async t => {
  const dir = await root(t), child = pipes(), secret = "synthetic/model+only", record = { id: key(), revision: 3, design: newDesign("Issues", true) };
  const engine = evaluations(dir, { launch(_bin, _args, opts) { assert.deepEqual(opts.stdio, ["ignore", "pipe", "pipe"]); return child; } });
  const r = await engine.start(record, record.design.scenarios[0].id, "fixture-control", { target: "design", credentials: { COPILOT_GITHUB_TOKEN: secret } });
  assert.equal(r.hasLog, true);
  await assert.rejects(engine.start(record, record.design.scenarios[0].id, "fixture-control", { live: {} }), /Another eval/);
  await assert.rejects(engine.suites.start(record, { model: "fixture-control" }, { COPILOT_GITHUB_TOKEN: secret }), /Another eval/);
  const text = Buffer.from("Opening café\n"), end = text.length - 2;
  child.stdout.write(text.subarray(0, end)); child.stdout.write(text.subarray(end));
  child.stderr.write("\x1b[31mAuth: " + secret.slice(0, 7));
  const log = () => engine.readLog(record.id, r.id);
  const early = await log(); assert.equal(early.status, "running"); assert.equal(early.lines.length, 1); assert.match(early.lines[0], /\[stdout\] Opening café$/);
  child.stderr.write(secret.slice(7) + "\x1b[0m\n");
  child.stdout.write(Buffer.from(secret).toString("base64") + "\n" + encodeURIComponent(secret) + "\n");
  let live = await log(); assert.equal(live.sequence, 4); assert.deepEqual(live.lines.slice(1).map(l => l.slice(l.indexOf("["))),
    ["[stderr] Auth: [redacted]", "[stdout] [redacted]", "[stdout] [redacted]"]);
  const file = join(dir, "evals", record.id, r.id);
  for (let i = 0; i < 80 && (await readSavedLog(file)).sequence < live.sequence; i++) await wait(10);
  assert.deepEqual((await readSavedLog(file)).lines, live.lines, "logs are durable during the run, not only after exit");
  const reopened = evaluations(dir);
  assert.equal((await reopened.readLog(record.id, r.id)).status, "unconfirmed");
  await assert.rejects(engine.readLog(key(), r.id)); await assert.rejects(engine.readLog(record.id, "../../other"), /Invalid trial ID/);
  child.stderr.end("Final partial line"); child.stdout.end(); child.emit("close", 1);
  for (let i = 0; i < 100; i++) { live = await log(); if (live.status !== "running") break; await wait(10); }
  assert.equal(live.status, "error"); assert.match(live.lines.at(-1), /Final partial line$/);
  assert.deepEqual((await reopened.readLog(record.id, r.id)).lines, live.lines);
  for (const f of ["runner-log.json", "status.json"]) {
    const raw = await readFile(join(file, f), "utf8");
    for (const form of [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")]) assert.ok(!raw.includes(form));
  }
  await rm(join(file, "runner-log.json"));
  await assert.rejects(reopened.readLog(record.id, r.id), e => e.status === 404 && /no longer available/.test(e.message));
});

test("runner logs keep a bounded tail, report lost lines, and never publish an oversized credential fragment", async t => {
  const dir = await root(t), child = pipes(), log = await captureEvalLog(dir, ["synthetic-only"]);
  log.attach(child);
  for (let i = 0; i < 900; i++) child.stdout.write(`${i} ${"x".repeat(240)}\n`);
  child.stderr.write("y".repeat(8190) + "synt"); child.stderr.write("hetic-only");
  child.stderr.end("\nlast");
  await log.finish();
  const saved = await readSavedLog(dir);
  assert.ok(saved.omitted > 500 && Buffer.byteLength(saved.lines.join("\n")) <= 64 * 1024);
  assert.equal(saved.omitted + saved.lines.length, 902); assert.equal(saved.sequence, 902);
  assert.match(saved.lines.at(-2), /\[Long line omitted\]$/); assert.match(saved.lines.at(-1), /last$/);
  assert.doesNotMatch(saved.lines.join("\n"), /synt|yyyy/);
});

test("a missed checkpoint keeps the live tail readable and retries on exit", async t => {
  const dir = await root(t), child = pipes(), log = await captureEvalLog(dir, []), file = join(dir, "runner-log.json");
  log.attach(child);
  await rm(file); await mkdir(file);
  child.stdout.write("First line\n");
  for (let i = 0; i < 100 && !log.snapshot().warning; i++) await wait(10);
  assert.match(log.snapshot().warning, /could not be saved/);
  assert.match(log.snapshot().lines[0], /First line$/);
  await rmdir(file); child.stderr.end("Final line");
  await log.finish();
  const saved = await readSavedLog(dir);
  assert.equal(saved.sequence, 2); assert.equal(log.snapshot().warning, undefined);
  assert.match(saved.lines[1], /\[stderr\] Final line$/);
});

test("the live timeline joins complete JSONL records by command ID, not raw lines or chunk order", async t => {
  const dir=await root(t), read=commandJournal(dir,["synthetic/model-only"]);
  assert.deepEqual((await read()).commands,[]);
  const folder=join(dir,"results","skill-off","run","executor-artifacts"), file=join(folder,"commands.jsonl");
  await mkdir(folder,{recursive:true});
  const start={type:"start",kind:"gh",id:"a",arguments:["issue","view","1"],startedAt:100,output:[]};
  const chunk=(text,stream="stdout")=>({type:"output",id:"a",chunk:{stream,text,at:101}});
  const lines=arr=>arr.map(x=>JSON.stringify(x)+"\n").join("");
  await writeFile(file,lines([start,chunk("café\nsynthetic/")])+JSON.stringify(chunk("model-only\n")).slice(0,-2));
  let c=(await read()).commands[0];assert.equal(c.stdout.text,"café\n");assert.equal(c.stdout.pending,true);assert.equal(c.exit,null);
  await appendFile(file,'}}\n'+lines([chunk("warning\n","stderr")])+"invalid json\n");
  const snapshot=await read();c=snapshot.commands[0];assert.equal(c.stdout.text,"café\n[redacted]\n");
  assert.equal(c.stderr.text,"warning\n");assert.match(snapshot.warning,/unreadable/);
  const end={...start,type:"end",endedAt:102,exitCode:1,output:[chunk("café\nsynthetic/").chunk,chunk("model-only\n").chunk,chunk("warning\n","stderr").chunk]};
  await appendFile(file,lines([end]));const last=(await read()).commands;assert.equal(last.length,1);assert.equal(last[0].exit,1);
  assert.equal(last[0].stdout.text,"café\n[redacted]\n");assert.equal(last[0].stderr.text,"warning\n");
  protectEvidence([end],["synthetic/model-only"]);
  assert.doesNotMatch(JSON.stringify(end),/synthetic\/|model-only/);
  assert.deepEqual(end.output.map(o=>o.text),["café\n[redacted]","\n","warning\n"]);
});

test("finished logs select evidence on either side of repeated operations and do not invent older evidence", () => {
  const args=[["--help"],["issue","view"],["issue","edit","--attach=a"],["issue","view"],["issue","edit","--attach","a"],["issue","view"],["issue","edit","--attach","b"]];
  const calls=args.map((argv,i)=>({kind:"gh",id:String(i),arguments:argv,exitCode:Number(i===6),startedAt:i,endedAt:i+1,output:[]}));
  calls[1].output.push({stream:"stdout",text:"body\n"+"x".repeat(9000)});
  const goals=[{route:["issue","edit"],flags:["--attach"],exit:0},{route:["issue","view"],exit:0}];
  const r=runTimeline({evidence:{calls,snapshot:{steps:goals}},graders:[{name:"semantic-review",passed:false,evidence:"Different result."}]});
  assert.deepEqual(r.keyIds,["1","2","4","5"]);assert.equal(r.graders[0].evidence,"Different result.");
  assert.equal(r.commands[1].stdout.bytes,9005);assert.equal(r.commands[1].stdout.truncated,true);assert.equal(r.commands[1].stdout.text,"body\n");
  assert.deepEqual(runTimeline({status:"unconfirmed"}).commands,[]);
});

test("details retain a historical trial diagnostic without claiming a raw log exists", async t => {
  const dir=await root(t), design=key(), id=key(), folder=join(dir,"evals",design,id);
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,"status.json"),JSON.stringify({id,revision:1,scenario:"Stopped during setup",status:"error",error:"No fixture response."}));
  const engine=evaluations(dir), details=await engine.readLog(design,id,true);
  assert.equal(details.rawAvailable,false);assert.equal(details.timeline.error,"No fixture response.");
  assert.deepEqual(details.timeline.graders,[]);assert.match(details.warning,/No raw log was captured/);
  await assert.rejects(engine.readLog(design,id),e=>e.status===404);
  assert.equal((await engine.readScenario(design,id)).source,null);
  await assert.rejects(engine.readScenario(key(),id),e=>e.status===404);
  await assert.rejects(engine.readScenario(design,"../other"),/Invalid trial ID/);
});

test("scenario details use recorded expectations, not observed commands or the candidate's mock responses", async t => {
  const dir=await root(t), design=key(), id=key(), folder=join(dir,"evals",design,id);
  await mkdir(folder,{recursive:true});
  const goal={route:["issue","view"],flags:["--json"],exit:0,request:{name:"graphql IssueByNumber",variables:{number:4}},
    modeled:{stdout:"intended output\n",stderr:""}};
  const fixture={version:1,prompt:"Read the saved issue.",rubric:["It has the original text."],steps:[goal],tty:false,
    behaviorModel:{version:1,commands:[],seed:{records:{issues:[{number:4,title:"Upload diagram",state:"OPEN"}]},files:{"diagram.png":"png-bytes"},trackedFiles:[],branches:["main"],permission:"WRITE"}},
    surface:{help:"Other scenarios should not be exposed"},fixture:{repository:"example.invalid/cli",responses:{secret:"Do not return mock responses"}}};
  const run={id,status:"failed",scenario:"Read issue",revision:9,contractRevision:3,evidence:{suite:"feature",snapshot:{steps:[goal]}},
    graders:[{name:"feature-task",passed:false,evidence:"Step 1: no observed result matching the fixture outcome with exit 0."},
      {name:"semantic-review",passed:false,evidence:"Step 18: no observed result."}]};
  await writeFile(join(folder,"fixture.json"),JSON.stringify(fixture));
  const engine=evaluations(dir);
  for(const backend of ["design","ghmock"]) {
    await writeFile(join(folder,"status.json"),JSON.stringify({...run,backend}));
    const saved=await engine.readScenario(design,id);
    assert.equal(saved.revision,3); assert.equal(saved.prompt,fixture.prompt);
    assert.deepEqual(saved.preconditions.files,[{path:"diagram.png",content:"png-bytes",tracked:false}]);
    assert.deepEqual(saved.preconditions.branches,["main"]);
    assert.equal(saved.preconditions.permission,"WRITE");
    assert.equal(saved.preconditions.records.issues[0].number,4);
    assert.equal(Object.hasOwn(saved.steps[0],"stdout"),backend==="design");
    if(backend==="design"){assert.equal(saved.steps[0].stdout,"intended output\n");assert.equal(saved.steps[0].stderr,"");}
    else assert.deepEqual(saved.steps[0].request,goal.request);
    assert.equal(Object.hasOwn(saved.steps[0],"request"),backend==="ghmock");
    assert.doesNotMatch(JSON.stringify(saved),/Do not return|Other scenarios/);
  }
  await rm(join(folder,"fixture.json"));
  const partial=await engine.readScenario(design,id);
  assert.equal(partial.source,"evidence");assert.equal(partial.prompt,null);
  assert.deepEqual(partial.steps[0].route,goal.route);
  assert.deepEqual(runTimeline(run).unmetSteps,[{number:1,route:goal.route,exit:0}]);
});

test("a repository eval shows its archived stimulus and rubric without inventing feature steps", async t => {
  const dir=await root(t),design=key(),id=key(),folder=join(dir,"evals",design,id),prefix=join(folder,"results","skill-off","run");
  await mkdir(prefix,{recursive:true});
  const stimulus={prompt:"Watch issue 7 in the fixture.",rubric:["Wait for the requested event."]};
  await writeFile(join(folder,"status.json"),JSON.stringify({id,revision:6,contractRevision:6,status:"passed",backend:"ghmock",evidence:{suite:"events"}}));
  await writeFile(join(prefix,"results.jsonl"),JSON.stringify({type:"trial-result",trajectory:{stimulus,output:"Not part of the task"}})+"\n"+JSON.stringify({type:"run-summary"})+"\n");
  const saved=await evaluations(dir).readScenario(design,id);
  assert.equal(saved.source,"trajectory");assert.equal(saved.prompt,stimulus.prompt);assert.deepEqual(saved.criteria,stimulus.rubric);
  assert.equal(saved.revision,null);assert.deepEqual(saved.steps,[]);
  assert.doesNotMatch(JSON.stringify(saved),/Not part of the task/);
});
