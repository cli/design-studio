import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check } from "./model.mjs";
import { blindTask } from "./eval-suites.mjs";
import { operationFrames, routeFor } from "./scenario-surface.mjs";
import { redactCredentials } from "./trial-access.mjs";
import { validateOutcome } from "./behavior.mjs";

// Only read named artifacts inside this trial. Neither a saved path from a
// trajectory nor a file named in the agent's prompt identifies an artifact.
async function artifact(dir, name, limit) {
  const path = join(dir,name);
  let file;
  try {
    check(await realpath(path) === join(await realpath(dir),name), "Scenario artifact points outside its recorded location.");
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const info = await file.stat();
    check(info.isFile() && info.size <= limit, "Saved scenario artifact is not a regular file within the size limit.");
    const data = Buffer.alloc(info.size);
    for (let at=0; at<data.length;) {
      const {bytesRead} = await file.read(data,at,data.length-at,at);
      check(bytesRead>0,"Saved scenario artifact changed while reading it."); at+=bytesRead;
    }
    return data.toString("utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  } finally { await file?.close(); }
}
async function recordedStimulus(dir) {
  const folder = join("results","skill-off");
  let entries;
  try { entries=await readdir(join(dir,folder),{withFileTypes:true}); }
  catch (err) { if(err.code==="ENOENT")return; throw err; }
  const runs=entries.filter(d=>d.isDirectory());
  if (!runs.length) return;
  check(runs.length===1,"More than one result directory was saved for this trial.");
  const file=await artifact(dir,join(folder,runs[0].name,"results.jsonl"),16*1024*1024);
  if (!file) return;
  const records=file.trim().split("\n").filter(Boolean).map(l=>JSON.parse(l)).filter(r=>r.type==="trial-result");
  check(records.length<=1,"More than one trial was found in the saved result.");
  return records[0]?.trajectory?.stimulus;
}
async function authoredContext(run, revision, readRevision, fixture) {
  if (!readRevision || !revision || (!run.scenarioId && !fixture)) return {};
  let record;
  try { record = await readRevision(revision); }
  catch (err) { if (err.status === 404 || err.code === "ENOENT") return {}; throw err; }
  // Older runs did not record the scenario ID. Only enrich an unambiguous
  // match from the contract revision, never the active design or candidate surface.
  const matches = record.design.scenarios.filter(s => run.scenarioId ? s.id === run.scenarioId :
    s.title === run.scenario && blindTask(s) === fixture.prompt && isDeepStrictEqual([s.criteria, s.effects].filter(Boolean), fixture.rubric));
  if (matches.length === 1) return { scenario: matches[0], design: record.design };
  return {};
}
function summarizePreconditions(fixture, authored, authoredDesign) {
  const seed = fixture?.behaviorModel?.seed ?? authored?.seed ?? authoredDesign?.behaviorModel?.seed;
  const repo = fixture?.fixture?.repository;
  const colorLabels = Boolean(fixture?.fixture?.colorLabels);
  if (!seed && !repo) return null;
  const files = Object.entries(seed?.files ?? {}).map(([path, content]) => ({
    path,
    content,
    tracked: seed?.trackedFiles ? seed.trackedFiles.includes(path) : true,
  }));
  const records = {};
  for (const [resource, rows] of Object.entries(seed?.records ?? {})) {
    if (Array.isArray(rows) && rows.length) records[resource] = rows;
  }
  const hasRecords = Object.keys(records).length > 0;
  const branches = Array.isArray(seed?.branches) && seed.branches.length ? seed.branches : [];
  const permission = seed?.permission ?? null;
  const assets = seed?.assets && Object.keys(seed.assets).length ? seed.assets : null;
  const assetErrors = seed?.assetErrors && Object.keys(seed.assetErrors).length ? seed.assetErrors : null;
  const issueFields = Array.isArray(seed?.issueFields) && seed.issueFields.length ? seed.issueFields : null;
  return {
    ...(repo ? { repository: repo } : {}),
    ...(colorLabels ? { colorLabels: true } : {}),
    files,
    ...(hasRecords ? { records } : {}),
    ...(branches.length ? { branches } : {}),
    ...(permission ? { permission } : {}),
    ...(assets ? { assets } : {}),
    ...(assetErrors ? { assetErrors } : {}),
    ...(issueFields ? { issueFields } : {}),
  };
}
function goal(step, backend, group) {
  check(Array.isArray(step?.route) && step.route.length && step.route.every(w=>typeof w==="string") && Number.isInteger(step.exit),
    "Invalid step in saved eval expectations.");
  const interactive = Boolean(step.inputs?.length);
  const modeled = backend==="design" && !interactive && step.modeled;
  const {stdout,stderr} = modeled || step;
  return {route:step.route,flags:step.flags ?? [],exit:step.exit,stdout,stderr,
    ...(step.noRequests && {noRequests:true}),
    ...(!interactive && !modeled && step.request && {request:{name:step.request.name,variables:step.request.variables}}),
    ...(step.colorLabels?.length && {colors:step.colorLabels.map(({text,color})=>({text,color}))}),
    ...(step.inputs?.length && {interaction:step.inputs.map((answer,i)=>({
      answer,screen:step.prompts?.[i]?.screen,choices:step.prompts?.[i]?.choices,cursor:step.prompts?.[i]?.cursor,
    }))}),
    ...(group && {title:group.frames[0].title,example:group.frames[0].send})};
}

export async function savedScenario(dir, run, readRevision, secrets = []) {
  const raw=await artifact(dir,"fixture.json",3*1024*1024);
  const fixture=raw===undefined ? undefined : JSON.parse(raw);
  if (raw!==undefined) check(fixture?.version===1 && typeof fixture.prompt==="string" && Array.isArray(fixture.steps) &&
    (fixture.steps.length || fixture.outcome) && fixture.steps.length<=64 && Array.isArray(fixture.rubric), "Invalid saved feature definition.");
  const stimulus=fixture ?? (run.status==="running" ? undefined : await recordedStimulus(dir));
  const steps=run.evidence?.suite==="feature" ? run.evidence.snapshot?.steps ?? fixture?.steps : fixture?.steps;
  const outcome=run.evidence?.snapshot?.outcome ?? fixture?.outcome;
  if(outcome)validateOutcome(outcome);
  const revision=(fixture || run.evidence?.suite==="feature" || run.scenarioId) ? run.contractRevision ?? null : null;
  const { scenario: authored, design: authoredDesign } = await authoredContext(run,revision,readRevision,fixture);
  let groups;
  if(authored && steps?.length) {
    const ops=operationFrames(authored);
    if(ops.length===steps.length && ops.every((op,i)=>isDeepStrictEqual(routeFor(op.args),steps[i].route)))groups=ops;
  }
  const rubric=stimulus?.rubric ?? [];
  check(Array.isArray(rubric) && rubric.every(r=>typeof r==="string"),"Invalid saved grading criteria.");
  const labeled=authored && isDeepStrictEqual(rubric,[authored.criteria,authored.effects].filter(Boolean));
  const prompt=typeof stimulus?.prompt==="string" ? stimulus.prompt : null;
  const preconditions = summarizePreconditions(fixture, authored, authoredDesign);
  const result={revision, source:fixture?"fixture":stimulus?"trajectory":steps?.length?"evidence":null,
    pending:!stimulus && !steps?.length && run.status==="running", prompt,
    criteria:labeled ? [authored.criteria].filter(Boolean) : rubric,
    effects:labeled && authored.effects ? authored.effects : null,
    tty:typeof fixture?.tty==="boolean" ? fixture.tty : null,
    ...(preconditions && { preconditions }),
    ...(outcome && {outcome}),steps:(steps ?? []).map((s,i)=>goal(s,run.backend,groups?.[i]))};
  // The feature definition also contains API replies and the complete design
  // surface. Neither belongs in a view of one scenario's grading contract.
  return JSON.parse(JSON.stringify(result,(_key,v)=>typeof v==="string" ?
    redactCredentials(v,secrets).replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,"[redacted]") : v));
}
