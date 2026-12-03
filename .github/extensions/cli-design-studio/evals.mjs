import { spawn } from "node:child_process";
import { access, mkdir, readFile, readdir, rmdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { check, key } from "./model.mjs";
import { redactCredentials } from "./trial-access.mjs";
import { available, candidate, checkout, designCandidate, directory, mockSetup, prepareCandidate, prepareDesignCandidate, prepareMock, prepareModelRunner, reviewer, vally } from "./eval-prep.mjs";
import { harnessFeature, scenarioSuites, validModelId } from "./eval-suites.mjs";
import { captureEvalLog, readSavedLog, safeLogText, writeEvalJson } from "./eval-log.mjs";
import { commandJournal, protectEvidence, runTimeline } from "./eval-timeline.mjs";
import { savedScenario } from "./eval-scenario.mjs";

const liveTokenNames = ["GH_EVAL_TOKEN", "GH_EVAL_ACTOR_TOKEN", "GH_EVAL_FIXTURE_TOKEN"];
class SimulatorGap extends Error {}
export const eventCases = async () => (await readdir(join(directory, "suites/events"), { withFileTypes: true }))
  .filter(e => e.isDirectory() && /^[a-z][a-z-]+$/.test(e.name)).map(e => e.name).sort();
export function liveOptions({ scenario, model, host, organization }, cases, env) {
  check(cases.includes(scenario), "Choose a checked-in event scenario.");
  check(host === "github.com" && host === env.GH_EVAL_HOST, "Select the authorized GitHub.com sandbox.");
  check(typeof organization === "string" && /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(organization) && organization === env.GH_EVAL_ORG,
    "The destination must match the sandbox authorized in this canvas.");
  for (const k of ["COPILOT_GITHUB_TOKEN", "GH_EVAL_TOKEN", "GH_EVAL_ACTOR_TOKEN"])
    check(env[k] && !/\s/.test(env[k]), "Provide the model, subscriber, and reviewer credentials in Evals.");
  check(env.GH_EVAL_TOKEN !== env.GH_EVAL_ACTOR_TOKEN, "Live trials require separate subscriber and actor identities.");
  return ["--live", "--gh", candidate, "--skill", "off", "--model", model, scenario];
}
export async function verifyLiveAccounts(env, request = fetch) {
  const viewer = async token => {
    const r = await request("https://api.github.com/graphql", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "user-agent": "gh-design-studio-eval" },
      body: JSON.stringify({ query: "query TrialIdentity($org:String!){viewer{id} organization(login:$org){id}}", variables: { org: env.GH_EVAL_ORG } }) });
    check(r.ok, "GitHub could not verify a sandbox credential. Update live access before running.");
    const scopes = r.headers?.get("x-oauth-scopes");
    if (token === env.GH_EVAL_TOKEN && scopes) {
      const granted = scopes.split(",").map(s => s.trim());
      check(granted.includes("repo") && ["read:org", "write:org", "admin:org"].some(s => granted.includes(s)),
        "The classic subscriber token needs repo and read:org scopes for this event trial.");
    }
    const body = await r.json();
    check(!body.errors?.length && typeof body.data?.viewer?.id === "string" && body.data?.organization?.id,
      "A sandbox identity or its access to the named organization could not be verified.");
    return body.data.viewer.id;
  };
  const tokens = [...new Set([env.GH_EVAL_TOKEN, env.GH_EVAL_ACTOR_TOKEN, env.GH_EVAL_FIXTURE_TOKEN].filter(Boolean))];
  const viewers = new Map(await Promise.all(tokens.map(async token => [token, await viewer(token)])));
  check(viewers.get(env.GH_EVAL_TOKEN) !== viewers.get(env.GH_EVAL_ACTOR_TOKEN),
    "Subscriber and reviewer must be different GitHub identities, not two tokens for the same account.");
}
async function suggestedModel(readSessionModel) {
  let snapshot, timer;
  try {
    // A slow or disconnected host must not prevent manual model selection.
    snapshot = await Promise.race([readSessionModel?.(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Session model lookup timed out.")), 2000);
    })]);
  } catch {
    return {defaultModel:"", modelHint:"Could not read the Copilot session model. Enter a model ID to run this eval."};
  } finally { clearTimeout(timer); }
  const id = snapshot?.modelId;
  if (!validModelId(id)) return {defaultModel:"", modelHint:"Copilot did not report a usable model ID. Enter one available to your account."};
  return {defaultModel:id, modelHint:id === "auto"
    ? "This session uses Auto routing. Choose a specific model if you want a fixed model for comparison."
    : "From this Copilot session. You can change it for this run."};
}

export function evaluations(root, { launch = spawn, verifyLive = verifyLiveAccounts, readyModel = prepareModelRunner, readSessionModel,
  inspectMock = mockSetup, readyMock = prepareMock, readyDesign = prepareDesignCandidate } = {}) {
  const active = new Map(); let stamp = 0;
  const checkFixture = async (design, s) => (await import("./fixture-check.mjs")).checkScenarioFixture(design, s);
  const suites = scenarioSuites(root, { runTrial: start, prepare, busy: () => active.size > 0, changed: () => stamp++ });
  async function prepare(method, downloads) {
    await readyModel(downloads);
    if (method === "live") await prepareCandidate(downloads);
    if (method === "ghmock" || method === "design") {
      let info = await inspectMock();
      if (info.missing.length && info.canPrepare) info = await readyMock(downloads);
      check(!info.missing.length, info.missing.join(" "));
      if(method==="design")await readyDesign(downloads);
    }
  }
  async function setup({includeModel = true} = {}) {
    const common = [];
    if (!(await available(vally)) || !(await available(reviewer)) || !(await available(join(directory, "dist/backends/design-world.js"))))
      common.push("The studio will prepare the repository's eval packages before the first run.");
    const live = [...common];
    if (!(await available(candidate))) live.push("Select a built GitHub CLI or prepare the pinned implementation before the first live run.");
    return { harness: common, live, mock: await inspectMock(), designCandidateMissing:!await available(designCandidate),
      ...(includeModel && await suggestedModel(readSessionModel)), maxConcurrency: await suites.concurrency(),
      busy: Boolean(suites.owner() || active.size), stamp };
  }
  async function readResult(design, id) {
    check(typeof id === "string" && /^(?:s-)?[a-f0-9-]{36}$/.test(id), "Invalid trial ID.");
    const wasActive = active.has(id), file = join(root, "evals", design, id, "status.json");
    let run = JSON.parse(await readFile(file, "utf8"));
    if (run.status === "running" && wasActive && !active.has(id)) run = JSON.parse(await readFile(file, "utf8"));
    if (run.status === "running" && !wasActive && !active.has(id)) run.status = "unconfirmed";
    return run;
  }
  async function readScenario(design,id,readRevision) {
    let run;
    try { run=await readResult(design,id); }
    catch (err) { if(err.code!=="ENOENT") throw err; check(false,"Trial not found in the open design.",404); }
    const running=active.get(id);
    return savedScenario(join(root,"evals",design,id),run,readRevision,running?.design===design ? running.secrets : []);
  }
  async function readLog(design, id, structured = false) {
    const running = active.get(id);
    if (running?.design === design) return { ...running.log.snapshot(), id, scenario: running.run.scenario,
      revision: running.run.revision, status: "running", ...(structured && {rawAvailable:true,timeline:runTimeline(running.run,await running.commands())}) };
    let run;
    try { run = await readResult(design, id); }
    catch (e) { if (e.code !== "ENOENT") throw e; check(false, "Trial not found in the open design.", 404); }
    check(run.hasLog || structured, "No runner log was captured for this trial.", 404);
    let saved, rawAvailable=true;
    try { saved = await readSavedLog(join(root, "evals", design, id)); }
    catch (e) {
      if (e.code !== "ENOENT") throw e;
      const message = run.logWarning || (run.hasLog ? "The saved log is no longer available for this trial." : "No raw log was captured for this trial.");
      check(structured, message, 404); rawAvailable=false; saved = { sequence:0, omitted:0, lines:[], warning:message };
    }
    const timeline = structured && runTimeline(run,run.commandSnapshot ?? (run.evidence?.calls ? undefined :
      await commandJournal(join(root,"evals",design,id),[])(true)));
    return { ...saved, id, scenario: run.scenario, revision: run.revision, status: run.status,
      ...(structured && {timeline,rawAvailable}),
      ...(run.logWarning ? { warning: run.logWarning } : {}) };
  }
  async function list(id, standaloneOnly = false) {
    const dir = join(root, "evals", id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const records = [];
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if (!d.isDirectory() || standaloneOnly && d.name.startsWith("s-")) continue;
      try { records.push(await readResult(id, d.name)); }
      catch (e) { if (e.code === "ENOENT") continue; throw e; }
    }
    return records.sort((a, b) => b.started.localeCompare(a.started));
  }
  async function start(record, scenarioId, model, options = {}) {
    check(suites.owner() === options.owner && active.size < suites.capacity() && (!options.owner || !options.live),
      "Another eval is running. Wait for an available trial slot.", 409);
    const id = (options.owner ? "s-" : "") + key();
    active.set(id, null); stamp++;
    try { return await runTrial(id, record, scenarioId, model, options); }
    catch (e) { active.delete(id); stamp++; throw e; }
  }
  async function runTrial(id, record, scenarioId, model, { credentials = {}, live, event, wait = false, autoPrepare, allowDownloads, onStarted, target = "implementation", contract }) {
    check(validModelId(model), "Choose an explicit model ID.");
    check(credentials.COPILOT_GITHUB_TOKEN, "Approve model access before running.");
    const s = contract?.s ?? record.design.scenarios.find(s => s.id === scenarioId);
    check(s, "Design scenario not found.");
    if (event) check((await eventCases()).includes(event), "Choose a checked-in event scenario.");
    const liveArgs = live && liveOptions({ ...live, model }, await eventCases(), credentials);
    const backend = live ? "live" : !event && target === "design" ? "design" : "ghmock";
    const shared=!event && !live && s.behavior==="world";
    if (autoPrepare) await prepare(backend, allowDownloads === true);
    else if(backend==="design")await readyDesign(allowDownloads===true);
    const dir = join(root, "evals", record.id, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const run = { id, revision: record.revision, contractRevision: contract?.revision ?? record.revision, target, scenario: live?.scenario ?? event ?? s.title, ...(!live && !event && { scenarioId:s.id }), model, backend, status: "running", hasLog: true,
      started: new Date().toISOString(), kind: `gh-agent · ${backend}`, ...(live ? { organization: live.organization } : {}) };
    const trial = join(dir, "fixture.json");
    const status = async r => {
      await writeEvalJson(join(dir, "status.json"), r); stamp++;
    };
    const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "SystemRoot", "LANG", "XDG_CACHE_HOME"]
      .filter(k => process.env[k]).map(k => [k, process.env[k]]));
    const results = join(dir, "results");
    const args = [...(liveArgs || ["--backend", backend, "--gh",backend==="design"?designCandidate:candidate, "--skill", "off", "--model", model,
      ...(event ? [event] : ["--fixture", trial])]), "--output", results];
    env.COPILOT_GITHUB_TOKEN = credentials.COPILOT_GITHUB_TOKEN;
    if (live) Object.assign(env, { GH_EVAL_HOST: live.host, GH_EVAL_ORG: live.organization },
      Object.fromEntries(liveTokenNames.filter(k => credentials[k]).map(k => [k, credentials[k]])));
    const secrets = [...liveTokenNames, "COPILOT_GITHUB_TOKEN"].map(k => credentials[k]);
    const log = await captureEvalLog(dir, secrets);
    const commands = commandJournal(dir,secrets);
    async function finishLog() {
      try { await log.finish(); }
      catch (e) { run.logWarning = `Could not save the final runner log: ${redactCredentials(e.message, secrets)}`; }
    }
    const lock = join(root, "live-event.lock"); let locked = false;
    async function release() { try { if (locked) await rmdir(lock); } finally { active.delete(id); stamp++; } }
    let child;
    try {
      active.set(id, { design: record.id, run, log, commands, secrets });
      await status(run); await onStarted?.(run);
      if (!live && !event) {
        const design = contract?.design ?? record.design;
        const preflight = backend === "ghmock" && !shared ? await checkFixture(design, s) : undefined;
        if (preflight && preflight.status !== "ready") throw new Error(`Needs fixture: ${preflight.message}`);
        const definition = harnessFeature(design, s, { target, candidate: record.design, preparedFixture: preflight?.fixture, supportingCLI:true });
        const serialized=JSON.stringify(definition);
        check(redactCredentials(serialized,secrets) === serialized, "The eval definition must not contain a trial credential.");
        await writeEvalJson(trial, definition);
      }
      if (live) {
        await access(candidate).catch(e => { if (e.code !== "ENOENT") throw e; check(false, "Select an implementation with node script/build-cli.mjs --candidate /path/to/gh."); });
        try { await mkdir(lock, { mode: 0o700 }); locked = true; }
        catch (e) { if (e.code !== "EEXIST") throw e; check(false, "An event trial owns the library lock. Check its cleanup journal before running another.", 409); }
        await verifyLive(credentials);
      }
      child = launch(join(checkout, "run-evals"), args, { cwd: checkout, stdio: ["ignore", "pipe", "pipe"],
        env: { ...env, VALLY_TELEMETRY_OPTOUT: "1" } });
      log.attach(child);
    } catch (e) {
      const error = redactCredentials(e.message, secrets);
      try { await finishLog(); await status({ ...run, status: "error", error, finished:new Date().toISOString(), path: dir }); }
      finally { await release(); }
      throw Object.assign(new Error(error), { status: e.status });
    }
    const finish = async (code, error) => {
      try {
        await finishLog();
        if (error) throw error;
        const report = await harnessReport(results, backend, live?.scenario ?? event ?? "authored");
        check(code === 0 || (code === 1 && report.verdict.passed === false), `Runner exited ${code ?? "by signal"}.`);
        protectEvidence(report.evidence.calls,secrets);
        for (const g of report.graders) if (typeof g.evidence === "string") g.evidence = safeLogText(g.evidence,secrets);
        report.verdict.evidence = safeLogText(report.verdict.evidence,secrets);
        await status({ ...run, status: report.verdict.passed ? "passed" : "failed", ...report, finished:new Date().toISOString(), path: dir });
      } catch (e) {
        const diagnostic = log.diagnostic();
        let detail = redactCredentials(e.message + (diagnostic ? "\n" + diagnostic : ""), secrets);
        const accountError = !(e instanceof SimulatorGap) && !live && /\b(?:401|403|unauthorized|forbidden|authentication failed)\b/i.test(detail);
        if (accountError)
          detail = "Copilot did not accept the selected account or model. Choose another model or a token with Copilot Requests permission under Run options.\n" + detail;
        await status({ ...run, status: "error", accountError, error: detail, commandSnapshot:await commands(true), finished:new Date().toISOString(), path: dir });
      } finally { await release(); }
    };
    let launchError;
    child.on("error", err => { launchError = err; });
    const done = new Promise((resolve, reject) => child.once("close", code => finish(code, launchError).then(resolve, reject)));
    if (wait) return done.then(() => readResult(record.id, id));
    done.catch(err => process.stderr.write(`Could not persist design eval ${id}: ${err.message}\n`));
    return run;
  }
  return { list, start, eventCases, setup, readResult, readLog, readScenario, suites, prepareMock, checkFixture, getStamp: () => stamp };
}

async function harnessReport(results, backend, scenario) {
  const files = await readdir(results, { recursive: true });
  const records = [], journals = [], observed = [];
  for (const path of files) {
    if (path.endsWith("/results.jsonl")) {
      const lines = (await readFile(join(results, path), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      records.push(...lines.filter(r => r.type === "trial-result"));
      const bad = lines.find(r => r.type === "trial-result" && r.status !== "success");
      check(lines.some(r => r.type === "run-summary" && !r.hadExecutionErrors), bad?.error || "Vally did not confirm a completed trial.");
    }
    if (path.endsWith("/" + (backend === "live" ? "resources.json" : "mock-cleanup.json"))) {
      const journal = JSON.parse(await readFile(join(results, path), "utf8"));
      journals.push({ path: relative(dirname(results), join(results, path)), cleaned: journal.cleaned === true });
    }
    if (path.endsWith("/gh-event-evidence.json")) observed.push(JSON.parse(await readFile(join(results, path), "utf8")));
  }
  check(records.length === 1 && records[0].status === "success" && records[0].gradeResult, "No single graded event trial was found.");
  check(journals.length === 1 && journals[0].cleaned, "Fixture cleanup was not confirmed.");
  check(observed.length === 1 && observed[0].backend === backend && observed[0].scenario === scenario, "Missing or mismatched native executor evidence.");
  const grade = records[0].gradeResult;
  const graders = grade.details;
  for (const g of graders ?? []) {
    if (g.status !== "error" || !["feature-task","feature-route"].includes(g.graderType ?? g.name)) continue;
    const detail = [g.error?.message,g.error,g.evidence].find(v=>typeof v==="string" && /^(?:Grader error: )?Simulator gap: /.test(v));
    if (detail) throw new SimulatorGap(detail.replace(/^Grader error: /,"").slice(0,800));
  }
  const required = scenario === "authored" ? ["feature-task", "feature-route", "semantic-review"] : ["event-task", "event-route", "no-polling", "semantic-review"];
  check(typeof grade.passed === "boolean" && Array.isArray(graders) && required.every(n => graders.some(g => (g.graderType ?? g.name) === n &&
    typeof g.passed === "boolean" && (!g.status || g.status === "success"))), "Missing or errored native harness grader.");
  return { verdict: { passed: grade.passed, evidence: graders.map(g => `${g.graderType ?? g.name}: ${g.passed ? "passed" : "failed"}${g.passed ? "" : ` · ${g.evidence}`}`).join("\n") },
    graders, evidence: observed[0], journals };
}
