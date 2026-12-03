import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { check, key } from "./model.mjs";
import { designSurface, operationFrames, promptControls, routeFor, transcript } from "./scenario-surface.mjs";
import { fixtureFor } from "./mock-fixture.mjs";
import { writeEvalJson } from "./eval-log.mjs";

const defaultConcurrency = 10;
export const validModelId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value);
function checkedConcurrency(value) {
  check(Number.isSafeInteger(value) && value >= 1, "Max eval concurrency must be a positive whole number.");
  return value;
}
export function blindTask(s) {
  if (s.task.trim()) return s.task.trim();
  const title = s.title.trim();
  return title && !/^(?:Happy path|New scenario|Scenario)(?: \d+)?$/i.test(title) &&
    !/\bgh\s+\S/i.test(title) && !s.steps.some(f => f.send?.trim() && title.includes(f.send.trim())) ? title : "";
}
export function harnessFeature(design, s, { target = "implementation", candidate = design, preparedFixture, supportingCLI=false } = {}) {
  const prompt = blindTask(s);
  check(prompt, "Give the scenario a blind task or a descriptive title in the editor.");
  const proposed = candidate.scenarios.find(c => c.id === s.id);
  const shared = s.behavior === "world" || target === "design" && proposed?.behavior === "world";
  const { expectRequests = [], ...fixture } = structuredClone(preparedFixture ?? (shared&&!s.mockFixture?{repository:"example.invalid/garden",colorLabels:false,responses:{}}:fixtureFor(s, s.steps[0])));
  const tty = s.mode === "tty" || s.mode === "both" && (s.evalOutput === "tty" || s.evalOutput !== "pipe" && expectRequests.some(Boolean));
  // Keep frozen starting facts ahead of candidate defaults. A screen-only reference
  // can predate the first shared repository, but its assertions still apply.
  const seed = s.seed ?? design.behaviorModel?.seed ??
    (s.issues ? {records:{issues:s.issues.map(i=>({...i,state:i.state.toUpperCase()}))}} : undefined) ??
    proposed?.seed ?? candidate.behaviorModel?.seed ?? {records:{}};
  const behaviorModel = { version: 1, commands: candidate.behaviorModel?.commands ?? [], seed };
  if(shared && s.outcome)return {version:1,prompt,rubric:[s.criteria,s.effects].filter(Boolean),fixture,tty,steps:[],behaviorModel,outcome:s.outcome};
  const groups = operationFrames(s);
  check(target === "design" || s.mode !== "tty" || design.width === 120, "Use a 120-column capture for a terminal-only implementation trial.");
  if (!shared && !preparedFixture && !s.mockFixture) for (const [i, f] of s.steps.slice(1).entries()) {
    const additional = fixtureFor(s, f);
    for (const [k, v] of Object.entries(additional.responses)) (fixture.responses[k] ??= []).push(...v);
    expectRequests[i + 1] = additional.expectRequests?.[0] ?? null;
  }
  check(expectRequests.length <= s.steps.length, "The fixture has more request assertions than command frames.");
  const steps = groups.map(({ args, frames }) => {
    const f = frames.at(-1), interactive = frames.length > 1, streams = transcript(f, tty, interactive);
    const route = routeFor(args), request = expectRequests[s.steps.indexOf(f)];
    check(route.length, "Give the invocation a named command.");
    const colorLabels = tty && (() => {
      const expected = new Set([...streams.stdout.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m([^\x1b\n]+)/g)].map(m => `${m[1]},${m[2]},${m[3]}:${m[4]}`));
      const nodes = fixture.responses["graphql IssueList"]?.[0]?.body?.data?.repository?.issues?.nodes;
      if (!Array.isArray(nodes)) return [];
      return nodes.flatMap(n => n?.labels?.nodes ?? []).filter(l => typeof l?.name === "string" && /^[a-f\d]{6}$/i.test(l.color)).flatMap(l => {
        const rgb = l.color.match(/../g).map(v => parseInt(v,16)).join(",");
        return expected.has(`${rgb}:${l.name}`) ? [{text:l.name,color:l.color}] : [];
      });
    })();
    check(!frames[0].noRequests || !request, "A no-request assertion cannot also require an API request.");
    return { route, ...(frames[0].noRequests && {noRequests:true}), ...(colorLabels?.length ? { colorLabels } : {}), ...(frames[0].routeFlags?.length ? { flags: frames[0].routeFlags } : {}), exit: f.exit, ...(interactive ? { inputs: frames.slice(1).map(f => f.send),
      prompts: frames.slice(0,-1).map(f => ({ screen: transcript(f, true, true).stdout, ...promptControls(f) })) } : {}),
      ...(request ? { request, modeled: streams } : {}), ...(!request || s.mode !== "both" || interactive ? streams : {}) };
  });
  return { version: 1, prompt, rubric: [s.criteria, s.effects].filter(Boolean), fixture, steps, tty,
    ...(shared ? {behaviorModel} : target === "design" ? { surface: designSurface(candidate, s.id, tty),...(supportingCLI&&{behaviorModel}) } : {}) };
}
function contractFor(record, reference, id) {
  const frozen = reference?.design.scenarios.find(s => s.id === id);
  return frozen ? { design: reference.design, s: frozen, revision: reference.revision } :
    { design: record.design, s: record.design.scenarios.find(s => s.id === id), revision: record.revision };
}
export function suitePlan(record, { scenario, target = "implementation", reference }) {
  const ids = [...new Set([...(reference?.design.scenarios ?? []), ...record.design.scenarios].map(s => s.id))];
  const selected = ids.filter(id => scenario === undefined || id === scenario);
  check(selected.length, "Scenario not found.", 404);
  let trialsPlanned = 0;
  const rows = selected.map(id => {
    const { design, s, revision } = contractFor(record, reference, id);
    const unit = { title: "Prompt-driven CLI trial", status: "queued" };
    try { harnessFeature(design, s, { target, candidate: record.design }); trialsPlanned++; }
    catch (e) { unit.status = "blocked"; unit.message = e.message; }
    return { scenario: s.id, title: s.title, frames: s.steps.length, contractRevision: revision, units: [unit] };
  });
  return { design: record.id, revision: record.revision, method: "harness", target, backend: target === "design" ? "design" : "ghmock",
    referenceRevision: reference?.revision ?? 0,
    scope: scenario === undefined ? "all" : "single", trialsPlanned, rows };
}
const rowStatus = units => {
  const states = units.map(u => u.status);
  if (states.includes("running") || states.includes("queued") && states.some(s => s !== "queued" && s !== "blocked")) return "running";
  for (const status of ["queued", "failed", "unconfirmed", "blocked", "cancelled"]) if (states.includes(status)) return status;
  return "passed";
};
function summarize(suite) {
  const counts = { passed: 0, failed: 0, blocked: 0, cancelled: 0, unconfirmed: 0, running: 0, queued: 0 };
  for (const row of suite.rows) { row.status = rowStatus(row.units); counts[row.status]++; }
  suite.counts = counts;
  return suite;
}
export function scenarioSuites(root, { runTrial, prepare, busy, changed = () => {} }) {
  let current;
  const folder = design => join(root, "eval-suites", design);
  const settings = join(root, "eval-settings.json");
  async function concurrency() {
    let raw;
    try { raw = await readFile(settings, "utf8"); } catch (e) { if (e.code === "ENOENT") return defaultConcurrency; throw e; }
    return checkedConcurrency(JSON.parse(raw)?.maxConcurrency);
  }
  async function setConcurrency(value) {
    const maxConcurrency = checkedConcurrency(value);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeEvalJson(settings, { maxConcurrency }); changed();
    return { maxConcurrency };
  }
  const preview = async (record, options) => ({ ...suitePlan(record, options), maxConcurrency: await concurrency() });
  async function list(design) {
    let files;
    try { files = await readdir(folder(design)); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
    const runs = await Promise.all(files.filter(f => /^[a-f0-9-]{36}\.json$/.test(f)).map(async f => {
      const ownerAtRead = current?.id;
      const s = JSON.parse(await readFile(join(folder(design), f), "utf8"));
      if (s.status === "running" && s.id !== current?.id && s.id === ownerAtRead) return summarize(JSON.parse(await readFile(join(folder(design), f), "utf8")));
      if (s.status === "running" && s.id !== ownerAtRead && s.id !== current?.id) {
        s.status = "unconfirmed"; s.phase = "This studio cannot confirm completion. Nothing was retried.";
        for (const row of s.rows) for (const u of row.units) if (["queued", "running"].includes(u.status)) u.status = "unconfirmed";
      }
      return summarize(s);
    }));
    return runs.sort((a, b) => b.started.localeCompare(a.started));
  }
  async function start(record, options, credentials = {}) {
    const plan = await preview(record, options);
    check(!current && !busy(), "Another eval is running. Wait for it to finish.", 409);
    check(options.expectedMaxConcurrency === undefined || plan.maxConcurrency === options.expectedMaxConcurrency,
      "Max eval concurrency changed. Open the run confirmation again.", 409);
    check(!plan.trialsPlanned || validModelId(options.model),
      "Choose an explicit model ID available to your Copilot account.");
    check(!plan.trialsPlanned || credentials.COPILOT_GITHUB_TOKEN, "Approve model access before running.");
    const suite = { ...plan, id: key(), model: options.model ?? null, status: "running",
      phase: "Preparing runner", started: new Date().toISOString() };
    const dir = folder(suite.design), path = join(dir, suite.id + ".json");
    const jobs = suite.rows.flatMap(row => row.units.filter(unit => unit.status === "queued").map(unit => ({ row, unit })));
    let cursor = 0, halt, writes = Promise.resolve();
    // Independent workers can finish out of order. Publish immutable snapshots
    // in the order they were observed, never allowing a late write to rewind progress.
    function checkpoint() {
      const snapshot = structuredClone(summarize(suite));
      writes = writes.then(async () => { await writeEvalJson(path, snapshot); changed(); });
      return writes;
    }
    function stopPending(status, message) {
      if (halt) return;
      halt = { status, message };
      for (const { unit } of jobs) if (unit.status === "queued") Object.assign(unit, halt);
      suite.phase = "Finishing active trials";
    }
    current = { id: suite.id, design: record.id, maxConcurrency: plan.maxConcurrency, stop() {
      check(suite.status === "running", "This run has already finished.", 409);
      stopPending("cancelled", "Stopped before this check ran."); return checkpoint();
    } };
    try { await mkdir(dir, { recursive: true, mode: 0o700 }); await checkpoint(); }
    catch (e) { current = undefined; throw e; }
    const first = structuredClone(suite);
    async function worker() {
      while (!halt && cursor < jobs.length) {
        const { row, unit } = jobs[cursor++];
        unit.status = "running"; await checkpoint();
        if (halt) { Object.assign(unit, halt); await checkpoint(); return; }
        try {
          const result = await runTrial(record, row.scenario, options.model, { owner: suite.id, wait: true, credentials, target: plan.target,
            contract: contractFor(record, options.reference, row.scenario),
            onStarted(run) { unit.run = run.id; unit.hasLog = run.hasLog; return checkpoint(); } });
          check(["passed", "failed", "error"].includes(result.status), "The runner did not return a confirmed grade.");
          unit.run = result.id;
          unit.status = result.status === "error" ? "blocked" : result.status;
          unit.message = (result.error || result.verdict?.evidence || "").slice(0, 2048);
          if (result.graders) unit.graders = result.graders.map(({ name, passed }) => ({ name, passed }));
          if (result.accountError) stopPending("blocked", "Not run after a model account error.");
        } catch (e) { unit.status = "blocked"; unit.message = e.message; }
        await checkpoint();
      }
    }
    async function execute() {
      try {
        if (plan.trialsPlanned) await prepare(plan.backend, options.allowDownloads === true);
        if (!halt) suite.phase = "Evaluating scenarios";
        const workers = Array.from({ length: Math.min(plan.maxConcurrency, jobs.length) }, worker);
        const failed = (await Promise.allSettled(workers)).find(r => r.status === "rejected");
        if (failed) throw failed.reason;
      } catch (e) {
        suite.error = e.message;
        for (const { unit } of jobs) if (["queued", "running"].includes(unit.status)) Object.assign(unit, { status: "blocked", message: e.message });
      }
      finally {
        const units = suite.rows.flatMap(r => r.units);
        suite.status = units.some(u => u.status === "cancelled") ? "cancelled" : rowStatus(units);
        suite.phase = "Finished"; suite.finished = new Date().toISOString();
        try { await checkpoint(); } finally { current = undefined; changed(); }
      }
    }
    execute().catch(e => process.stderr.write(`Could not save scenario run ${suite.id}: ${e.message}\n`));
    return first;
  }
  async function stop(design, id) {
    check(current?.design === design && current.id === id, "This run is no longer active in this studio.", 409);
    await current.stop(); return { stopping: true };
  }
  return { list, preview, start, stop, concurrency, setConcurrency, owner: () => current?.id, capacity: () => current?.maxConcurrency ?? 1 };
}
