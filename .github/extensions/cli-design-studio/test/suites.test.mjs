import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { harnessFeature, suitePlan, scenarioSuites } from "../eval-suites.mjs";
import { nodeBinary, prepareModelRunner, prepareTool } from "../eval-prep.mjs";
import { cliModelToken, trialAccess } from "../trial-access.mjs";
import { key, newDesign } from "../model.mjs";

async function library(t) {
  const dir = await mkdtemp(join(tmpdir(), "studio-suites-")); t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}
async function finished(suites, design, id) {
  for (let i = 0; i < 200; i++) {
    const r = (await suites.list(design)).find(r => r.id === id);
    if (r?.status !== "running") return r;
    await wait(10);
  }
  assert.fail("Suite did not finish");
}
test("the installed CLI credential is read privately after consent, never for a fixture or from the environment", async () => {
  const token = "synthetic-only-gh-login", calls = [];
  const resolve = async p => p;
  const readLogin = () => cliModelToken(async (exe, args, opts) => {
    calls.push({ exe, args }); assert.deepEqual(args, ["auth", "token", "--hostname", "github.com"]); assert.notEqual(exe, "gh");
    for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN", "GH_EVAL_TOKEN", "NODE_OPTIONS"]) assert.ok(!Object.hasOwn(opts.env, k));
    return { stdout: token + "\n", stderr: "" };
  }, resolve);
  const access = trialAccess(readLogin);
  assert.equal(access.status().modelSupplied, false); assert.deepEqual(calls, []);
  await assert.rejects(access.configure({ kind: "model", enabled: true, modelSource: "gh", modelToken: token })); assert.deepEqual(calls, []);
  await access.configure({ kind: "model", enabled: true, modelSource: "gh" });
  assert.equal(calls.length, 1); assert.equal(access.status().modelSource, "gh"); assert.ok(!JSON.stringify(access.status()).includes(token));
  assert.deepEqual(access.forRun("model"), { COPILOT_GITHUB_TOKEN: token });
  const roles = { kind: "live", enabled: true, modelSource: "keep", organization: "fixtures", subscriber: "sub", actor: "actor" };
  await assert.rejects(access.configure({ ...roles, subscriber: token }), /model access only/);
  await access.configure(roles);
  const env = access.forRun("live", { host: "github.com", organization: "fixtures" });
  assert.deepEqual(Object.keys(env).filter(k => env[k] === token), ["COPILOT_GITHUB_TOKEN"]);
  access.clear(); assert.throws(() => access.forRun("model")); assert.equal(calls.length, 1);
  await assert.rejects(cliModelToken(async () => { throw new Error("sensitive stderr " + token); }, resolve),
    e => !e.message.includes(token) && /separate model token/.test(e.message));
});
test("one native trial per scenario; incomplete operations stay ungraded", () => {
  const design = newDesign("Issues", true), record = { id: key(), revision: 6, design }, s = design.scenarios[0];
  const input = { scenario: s.id };
  s.steps.push({ ...s.steps[0], id: key(), send: "", exit: null });
  const { rows } = suitePlan(record, input);
  assert.deepEqual(rows[0].units.map(u => u.status), ["blocked"]); s.steps.pop();
  s.task = ""; s.title = "List issues for the garden";
  assert.equal(suitePlan(record, input).trialsPlanned, 1);
  s.title = s.steps[0].send; assert.equal(suitePlan(record, input).rows[0].units[0].status, "blocked");
  assert.throws(() => suitePlan(record, { ...input, scenario: "missing" }), /not found/);
});
test("a frozen suite keeps removed scenarios and adds new contracts without rebasing their expectations", () => {
  const design = newDesign("Before", "issue-count"), old = { id:key(),revision:2,design:structuredClone(design) };
  design.scenarios.shift(); const added = structuredClone(design.scenarios[0]); added.id="new-case"; design.scenarios.push(added);
  const plan = suitePlan({id:old.id,revision:6,design},{reference:old,target:"design"});
  assert.equal(plan.trialsPlanned,3); assert.equal(plan.target,"design");
  assert.deepEqual(plan.rows.map(r=>[r.scenario,r.contractRevision,r.units.length]),[[old.design.scenarios[0].id,2,1],[old.design.scenarios[1].id,2,1],["new-case",6,1]]);
  const current=newDesign("Shared","handoff"), frozen=structuredClone(current), s=frozen.scenarios[0];
  delete frozen.behaviorModel; delete s.outcome; s.behavior="screens";
  const candidate = () => harnessFeature(frozen,s,{target:"design",candidate:current});
  assert.deepEqual(candidate().behaviorModel.seed,current.behaviorModel.seed);
  assert.ok(candidate().steps.length);assert.equal(candidate().outcome,undefined);
  s.seed={records:{handoffs:[]}};assert.deepEqual(candidate().behaviorModel.seed,s.seed);
});
test("suites preserve independent scenario grades, stop on request and do not replay uncertain work", async t => {
  const root = await library(t), record = { id: key(), revision: 4, design: newDesign("Issues", true) };
  const [a, b, c] = record.design.scenarios; b.title = a.title; c.steps[0].send = null;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers(), calls = [], prep = [];
  const opts = { busy: () => false, prepare: async (...args) => { prep.push(args); },
    runTrial: async (_r, scenario, _m, { owner, wait, credentials }) => {
      calls.push(scenario); assert.ok(owner && wait); assert.deepEqual(credentials, { COPILOT_GITHUB_TOKEN: "synthetic" });
      entered.resolve(); await gate.promise;
      return { id: key(), status: scenario === a.id ? "passed" : "failed", verdict: { evidence: scenario === a.id ? "Match" : "stdout differs" } };
    } };
  const suites = scenarioSuites(root, opts), options = { model: "test-control" }, credentials = { COPILOT_GITHUB_TOKEN: "synthetic" };
  const first = await suites.start(record, options, credentials); await entered.promise;
  await assert.rejects(suites.start(record, options), /Another eval/);
  const [lost] = await scenarioSuites(root, opts).list(record.id); assert.equal(lost.status, "unconfirmed");
  assert.equal(lost.counts.unconfirmed, 2); assert.equal(lost.counts.blocked, 1);
  gate.resolve(); const complete = await finished(suites, record.id, first.id);
  assert.deepEqual(calls, [a.id, b.id]); assert.deepEqual(prep, [["ghmock", false]]); assert.equal(complete.status, "failed");
  assert.deepEqual(complete.rows.map(r => [r.scenario, r.status]), [[a.id, "passed"], [b.id, "failed"], [c.id, "blocked"]]);
  assert.equal((await scenarioSuites(root, opts).list(record.id))[0].rows[1].units[0].message, "stdout differs");
  const pause = Promise.withResolvers(), running = Promise.withResolvers(), executed = [];
  const other = scenarioSuites(root, { ...opts, runTrial: async (r, id) => {
    executed.push(id); running.resolve(); await pause.promise; return { id: key(), status: "passed", verdict: { evidence: "Match" } };
  } });
  await other.setConcurrency(1);
  const second = await other.start(record, options, credentials); await running.promise;
  await assert.rejects(other.stop("other-design", second.id)); await other.stop(record.id, second.id); pause.resolve();
  const stopped = await finished(other, record.id, second.id);
  assert.deepEqual(executed, [a.id]); assert.equal(stopped.counts.cancelled, 1); assert.equal(stopped.counts.passed, 1);
});
test("a model infrastructure error stops further spending and cannot become a design failure or a pass", async t => {
  const root = await library(t), record = { id: key(), revision: 1, design: newDesign("Issues", true) };
  const token = "synthetic-only-model", model = "test-control", prep = [], calls = [];
  const suites = scenarioSuites(root, { busy: () => false, prepare: async (...args) => { prep.push(args); },
    runTrial: async (_r, id, actualModel, opts) => {
      calls.push(id); assert.equal(actualModel, model); assert.deepEqual(opts.credentials, { COPILOT_GITHUB_TOKEN: token });
      return { id: key(), status: "error", accountError: true, error: "Copilot could not authorize this model" };
    } });
  await suites.setConcurrency(1);
  await assert.rejects(suites.start(record, { model }), /Approve/);
  await assert.rejects(suites.start(record, {}, { COPILOT_GITHUB_TOKEN: token }), /explicit model ID/);
  assert.deepEqual(prep, []); assert.deepEqual(calls, []);
  const started = await suites.start(record, { model, allowDownloads: true }, { COPILOT_GITHUB_TOKEN: token });
  const end = await finished(suites, record.id, started.id);
  assert.equal(end.counts.blocked, 3); assert.equal(end.counts.failed, 0); assert.equal(calls.length, 1);
  assert.deepEqual(prep, [["ghmock", true]]); assert.match(end.rows[1].units[0].message, /Not run/);
  const path = join(root, "eval-suites", record.id); assert.deepEqual(await readdir(path), [started.id + ".json"]);
  assert.ok(!(await readFile(join(path, started.id + ".json"), "utf8")).includes(token));
});

test("the saved limit bounds actual concurrent trials, fills freed slots, and is frozen at approval", async t => {
  const root = await library(t), design = newDesign("Parallel", true), base = design.scenarios[0];
  design.scenarios = Array.from({ length: 14 }, (_, i) => ({ ...base, id: `s${i}`, title: `Scenario ${i}` }));
  const record = { id: key(), revision: 1, design }, opts = { model: "test-control" }, credentials = { COPILOT_GITHUB_TOKEN: "synthetic" };
  const gates = [], arrivals = Array.from({ length: 14 }, () => Promise.withResolvers());
  let running = 0, peak = 0;
  const runner = { busy: () => false, prepare: async () => {}, runTrial: async (_r, scenario, _m, { onStarted }) => {
    const index = Number(scenario.slice(1)), r = { id: key(), hasLog: true }, gate = Promise.withResolvers();
    gates[index] = gate; peak = Math.max(peak, ++running);
    await onStarted(r); arrivals[index].resolve(); await gate.promise; running--;
    return { ...r, status: "passed" };
  } };
  const suites = scenarioSuites(root, runner);
  const preview = await suites.preview(record, {}); assert.equal(preview.maxConcurrency, 10);
  const started = await suites.start(record, { ...opts, expectedMaxConcurrency: 10 }, credentials);
  await Promise.all(arrivals.slice(0, 10).map(a => a.promise));
  assert.equal(peak, 10); assert.equal(gates.length, 10);
  const [active] = await suites.list(record.id);
  assert.equal(active.counts.running, 10); assert.equal(active.counts.queued, 4);
  assert.ok(active.rows.slice(0, 10).every(r => r.units[0].hasLog && r.units[0].run));
  await suites.setConcurrency(2);
  for (const bad of [0, -1, 1.5, "4", null, Infinity]) await assert.rejects(suites.setConcurrency(bad), /positive whole/);
  assert.equal(await scenarioSuites(root, runner).concurrency(), 2);
  gates[6].resolve(); await arrivals[10].promise;
  assert.equal(running, 10, "a changed setting must not change an already approved run");
  await suites.stop(record.id, started.id);
  const [draining] = await suites.list(record.id);
  assert.equal(draining.counts.cancelled, 3); assert.equal(draining.counts.running, 10); assert.equal(draining.counts.passed, 1);
  for (const g of gates) g.resolve();
  const end = await finished(suites, record.id, started.id);
  assert.equal(end.counts.passed, 11); assert.equal(end.counts.cancelled, 3); assert.equal(end.maxConcurrency, 10);
  await assert.rejects(suites.start(record, { ...opts, expectedMaxConcurrency: 10 }, credentials), /concurrency changed/);
  const two = Promise.withResolvers(), release = Promise.withResolvers(); let launched = 0;
  const reopened = scenarioSuites(root, { ...runner, runTrial: async () => {
    peak = Math.max(peak, ++running); if (++launched === 2) two.resolve(); await release.promise; running--; return { id: key(), status: "passed" };
  } });
  peak = 0;
  const next = await reopened.start(record, opts, credentials); await two.promise;
  assert.equal(launched, 2); release.resolve();
  const done = await finished(reopened, record.id, next.id);
  assert.equal(peak, 2); assert.equal(done.counts.passed, 14); assert.equal(done.maxConcurrency, 2);
});
test("account errors block only work that has not started; concurrent successes keep their evidence", async t => {
  const root = await library(t), design = newDesign("Concurrent auth", true), record = { id: key(), revision: 1, design };
  const gates = [Promise.withResolvers(), Promise.withResolvers()], admitted = Promise.withResolvers(), calls = [];
  const suites = scenarioSuites(root, { busy: () => false, prepare: async () => {}, runTrial: async (_r, id) => {
    const i = calls.push(id) - 1; if (calls.length === 2) admitted.resolve(); await gates[i].promise;
    return i ? { id, status: "passed" } : { id, status: "error", accountError: true, error: "Account rejected" };
  } });
  await suites.setConcurrency(2); const s = await suites.start(record, { model: "control" }, { COPILOT_GITHUB_TOKEN: "synthetic" });
  await admitted.promise; gates[0].resolve();
  for (let i = 0; i < 200; i++) {
    const [p] = await suites.list(record.id); if (p.counts.blocked === 2) break; await wait(10);
  }
  const [p] = await suites.list(record.id); assert.equal(p.counts.running, 1); assert.equal(p.counts.blocked, 2);
  gates[1].resolve(); const end = await finished(suites, record.id, s.id);
  assert.deepEqual(end.rows.map(r => r.status), ["blocked", "passed", "blocked"]); assert.equal(calls.length, 2);
});
test("automatic preparation installs only missing dependencies with consent, builds once, and propagates outages", async t => {
  let installed = false, built = false; const calls = [];
  const opts = { has: async p => p.includes("/node_modules/") ? installed : built, registry: async () => "https://packages.example.invalid/npm/",
    run: async (program, argv, { env }) => {
      calls.push(program);
      if (program === "npm") { assert.ok(argv.includes("ci") && argv.includes("--ignore-scripts")); assert.equal(env.npm_config_registry, "https://packages.example.invalid/npm/"); assert.ok(!env.GH_TOKEN); installed = true; }
      if (program === "node") { assert.ok(installed); built = true; }
    } };
  await assert.rejects(prepareModelRunner(false, opts), /Approve/); assert.deepEqual(calls, []);
  await prepareModelRunner(true, opts); await prepareModelRunner(false, opts); assert.deepEqual(calls, ["npm", "node"]);
  installed = false; built = false;
  await assert.rejects(prepareModelRunner(true, { ...opts, run: () => { throw Error("registry unavailable"); } }), /registry unavailable/);
  await assert.rejects(prepareTool("npm", ["ci"], { cwd: tmpdir() }, async () => {
    throw Object.assign(new Error("download error"), { stderr: "npm error code E404 /npm/sample/-/sample-1.2.3.tgz" });
  }), /could not provide sample@1\.2\.3\. No package version was substituted/);
  const original = process.env.GIT_EXEC_PATH, helpers = join(tmpdir(), "fixture-git-helpers");
  t.after(() => {
    if (original === undefined) delete process.env.GIT_EXEC_PATH;
    else process.env.GIT_EXEC_PATH = original;
  });
  process.env.GIT_EXEC_PATH = helpers;
  await prepareTool("git", ["--exec-path"], { cwd: tmpdir() }, async (_program, _args, { env }) => {
    assert.equal(env.GIT_EXEC_PATH, helpers);
    assert.equal(env.GH_TOKEN, undefined);
  });
  assert.equal(nodeBinary("/Users/designer/Library/Caches/copilot-sdk/cli/1.0.0/copilot"), "node");
  assert.equal(nodeBinary("/opt/homebrew/bin/node"), "/opt/homebrew/bin/node");
  assert.equal(nodeBinary("C:\\Program Files\\nodejs\\node.exe"), "C:\\Program Files\\nodejs\\node.exe");
});
