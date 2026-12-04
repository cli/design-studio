import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { breakage, check, contracts, grade, key, makeElement, makeScenario, makeStep, newDesign, output, palette, presetElement, terminalStyles, validate } from "./model.mjs";
import { componentDefaults, componentOutput, editableProps } from "./components.mjs";
import { feature, handoff, issueDocument, json, unpack } from "./exports.mjs";
import { renderMedia, sequenceFor } from "./integrations.mjs";
import { ansi, normalizeViewMode, terminalSVG } from "./terminal.mjs";
import { practiceSession } from "./practice.mjs";
import { trialAccess } from "./trial-access.mjs";
import { fixtureFor } from "./mock-fixture.mjs";
import { suitePlan } from "./eval-suites.mjs";
import { defaultPanes, paneFields, paneKeys, paneValues, validPanes } from "./panes.mjs";

const str = { type: "string" }, int = { type: "integer" }, obj = { type: "object" }, yes = { type: "boolean", enum: [true] };
const choice = (...values) => ({ type: "string", enum: values });
const bool = { type: "boolean" };
const optionalModel = { type: ["object", "null"] };
const layerValues = { type: "object", additionalProperties: false, properties: {
  title: str, brief: str, help: str, width: { type: "integer", minimum: 32, maximum: 160 },
  criteria: str, task: str, effects: str, mode: choice("both", "tty", "pipe"), evalOutput: choice("auto","tty","pipe"),
  behavior: choice("screens","issue-list","issue-count","world"), behaviorModel:optionalModel, seed:optionalModel, outcome:optionalModel, issues: { type: "array", items: { type: "object", properties: { number: int, title: str, state: choice("open","closed") }, required: ["number","title","state"], additionalProperties: false } },
  send: { type: ["string", "null"], description: "Null means unspecified; an empty string means Enter." },
  exit: { type: ["integer", "null"], minimum: 0, maximum: 255 },
  holdMs: { type: "integer", minimum: 250, maximum: 30000, multipleOf: 250 },
  routeFlags: { type: "array", items: str, description: "Flags whose use the route grader must observe. Join aliases with |, e.g. --state|-s." },
  noRequests: { type:"boolean", description:"Require zero HTTP attempts from this command, not from other commands in the trial." },
  kind: str, name: str, label: str, tty: str, pipe: str, stream: choice("stdout", "stderr"), flag: str,
  props: { type: "object", description: "Typed Primer inputs. See palette[].props. For selects: question, options (strings), selected (zero-based), and checked (indexes, multi only). Update only changed fields." },
  mockFixture: { type: "object", description: "Synthetic ghmock repository, colorLabels, and named arrays of JSON API responses." },
  style: choice(...terminalStyles), criterion: str, hidden: bool, locked: bool,
} };
const ver = { id: str, revision: int };
const evalTarget = choice("design","implementation");
const suiteFields = { scenario: str, target: evalTarget, referenceRevision: { type: "integer", minimum: 0 } };
const concurrency = { type: "integer", minimum: 1 };
const entry = (name, description, properties = {}, required = []) => ({ name, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false } });
const edit = (name, description, props, required = []) =>
  entry(name, description, { ...ver, ...props }, ["id", "revision", ...required]);
const guideFiles = {
  overview: "SKILL.md", primer: "references/primer.md", authoring: "references/authoring.md",
  verification: "references/verification.md", teaching: "references/teaching.md", handoff: "references/handoff.md",
  criteriaExample: "examples/handoff.feature", behaviorExample: "examples/handoff-behavior.json",
  scenarioExample: "examples/handoff-scenario.json",
};
export const actions = [
  entry("get_operator_guide", "Read the bundled Studio instructions, a topic guide or a worked example. Defaults to the overview.",
    { topic: choice(...Object.keys(guideFiles)) }),
  entry("get_state", "Read the editable document, selection, Primer palette, and saved design library."),
  entry("tutorial", "Offer, start, skip, exit, or finish the interactive tutorial. In practice, perform the indicated ordinary editor action to advance.",
    { op: choice("offer", "start", "skip", "exit", "finish") }, ["op"]),
  entry("new_design", "Create a local design, blank by default or from a starter template such as GitHub issues.",
    { title: str, template: choice("blank", "issues", "issue-list", "pr-create", "issue-count", "handoff") }, ["title"]),
  entry("open_design", "Select an existing library design by ID.", { id: str }, ["id"]),
  entry("import_design", "Open a portable design.json. An identical version opens in place; use asCopy for a different version of an existing design.", { record: obj, asCopy: { type: "boolean" } }, ["record"]),
  entry("import_handoff", "Open the editable source from a studio ZIP (base64) or issue review HTML (text). Never executes artifact content.",
    { format: choice("zip", "html"), source: str, asCopy: { type: "boolean" } }, ["format", "source"]),
  edit("save_design", "Replace the complete local document, preserving its identity. Requires the revision read.", { design: obj }, ["design"]),
  edit("edit_layer", "Insert, update, duplicate, move, or remove a scenario, frame, output element, or custom template. Parent is the containing ID; destination is the new parent for moves. Use hidden/locked/name on elements, holdMs on frames, seed on scenarios for preconditions, and update for design properties.",
    { op: choice("insert", "update", "move", "duplicate", "remove"), layer: choice("design", "scenario", "step", "element", "custom"),
      target: str, parent: str, destination: str, index: int, values: layerValues }, ["op", "layer"]),
  edit("acknowledge_review", "Record or clear an acknowledgment on a Primer review finding (intentional deviation, false positive, or reviewed). Automatically clears if the underlying output changes.",
    { findingId: str, fingerprint: str, status: choice("deviation", "false-positive", "acknowledged"), note: str, clear: bool }, ["findingId"]),
  edit("set_baseline", "Record the current modeled pipe contracts, or supply observed frames in the get_report contracts shape.",
    { source: str, frames: { type: "array", items: obj } }, ["source"]),
  edit("restore_revision", "Restore an earlier revision as a new local revision.", { previous: int }, ["previous"]),
  edit("undo", "Undo one document edit without erasing any saved revision.", {}),
  edit("redo", "Redo one undone edit unless a new edit has branched history.", {}),
  entry("copy_layer", "Copy one output element and its custom template to this panel's clipboard.", { target: str }, ["target"]),
  edit("paste_layer", "Paste an independent copy into a frame, including any needed custom template.", { parent: str, index: int }, ["parent"]),
  entry("get_history", "Read the most recent 30 revisions. Supply before to page back.", { before: int }),
  entry("navigate", "Select editor state without changing the design. Use tab: 'scenarios' for the scenario spec workbench or 'editor' for the visual screen editor. Use interactive (true/false) and stream (all/stdout/stderr) to control output preview. *Open flags and timeline fold panes to a header; *Hidden flags remove them entirely. panelsHidden temporarily hides the layout without losing individual choices. Dimensions are preferred CSS pixels.",
    { tab: choice("scenarios", "editor", "review", "evals", "exports"), scenario: str, step: str, element: str,
      inspector: choice("design", "scenario", "step", "element"), mode: choice("tty", "stdout", "stderr"),
      interactive: bool, stream: choice("all", "stdout", "stderr"), playing: { type: "boolean" },
      tool: choice("move", "type", "hand", "zoom"), zoom: choice("25", "50", "75", "100", "125", "150", "200", "fit"),
      dock: choice("properties", "history"), rulers: { type: "boolean" }, ...paneFields,
      panX: int, panY: int, filter: str, evalTarget, evalBase: int }),
  entry("reset_pane_layout", "Restore default pane sizes and visibility. Does not change the document, selection, zoom, or history."),
  entry("get_preview", "Read the selected frame's SVG, exact output and exit status; no command is executed."),
  entry("get_report", "Grade the current document against Primer and compare its non-interactive contracts with the baseline."),
  edit("export_design", "Write a full-design handoff ZIP, editable JSON, Gherkin, HTML, a selected SVG/PNG frame, or one selected scenario as MP4.",
    { format: choice("zip", "json", "feature", "html", "svg", "png", "mp4"), scenario: str, step: str,
      mode: choice("tty", "stdout", "stderr"), interactive: bool, stream: choice("all", "stdout", "stderr") }, ["format"]),
  edit("prepare_issue", "Preview the full content and destination visibility. Does not publish.", { issue: str }, ["issue"]),
  edit("save_to_issue", "Publish a reviewed issue preview once. For a PUBLIC destination also set publicSourceReviewed after the user approves disclosure of the full editable source, including hidden layers and fixture files.",
    { token: str, approved: yes, publicSourceReviewed: yes }, ["token", "approved"]),
  edit("run_eval", "Run one scenario against the design CLI or the selected implementation. Requires model quota approval.",
    { scenario: str, target: evalTarget, model: str, approved: yes, allowDownloads: bool }, ["scenario", "model", "approved"]),
  edit("preview_eval_suite", "Preview one native trial per scenario. Select design or implementation and optionally freeze earlier expectations with referenceRevision. Reads no credentials.", suiteFields),
  edit("run_eval_suite", "Run the native gh-agent harness against the design CLI or the selected implementation. A reference revision freezes old cases while new cases use current expectations. Requires panel-granted model access and explicit quota approval.",
    { ...suiteFields, model: str, allowDownloads: bool, expectedMaxConcurrency: concurrency, approved: yes }, ["approved"]),
  entry("get_eval_suites", "Read recent run summaries with per-scenario and per-frame grades, progress and revision."),
  entry("get_eval_result", "Read the recorded evidence for one trial ID in the open design.", { run: str }, ["run"]),
  entry("get_eval_scenario", "Read the prompt, grading criteria, expected effects, and ordered step expectations saved for a trial in this design. Does not read the latest scenario as a substitute.", { run:str }, ["run"]),
  entry("get_eval_log", "Read a trial's redacted raw log. Set structured to include recorded commands, output streams, exit codes, key event IDs, and grader findings. Works during and after a run.", { run: str, structured: bool }, ["run"]),
  entry("open_eval_log", "Show Run details without starting an eval. Choose Summary, Scenario, Raw log or Evidence. On Scenario, expectedStep opens a one-based expected operation.", { run:str, tab:choice("summary","scenario","raw","evidence"), expectedStep:{type:"integer",minimum:1,maximum:64}, filter:choice("key","all","failed") }, ["run"]),
  entry("set_eval_concurrency", "Save the maximum number of concurrent isolated scenario trials for future studio runs. Defaults to 10. Does not launch trials or change a running suite.", { maxConcurrency: concurrency }, ["maxConcurrency"]),
  entry("stop_eval_suite", "Stop queued trials in this run. Already-started trials finish and retain their grades and logs.", { run: str }, ["run"]),
  entry("get_mock_fixture", "Read the effective synthetic GitHub fixture for a frame. Use edit_layer to save a custom scenario mockFixture.",
    { scenario: str, frame: str }, ["scenario", "frame"]),
  entry("prepare_mock_backend", "Build missing local CLI tools from cached Go dependencies. Download public API schemas only if explicitly approved.",
    { approved: yes, downloadSchemas: bool }, ["approved", "downloadSchemas"]),
  entry("event_cases", "List checked-in event evals available for an implemented candidate."),
  edit("run_event_eval", "Run a checked-in scenario through the same native harness. ghmock is the default. Live requires separate organization and resource authorization.",
    { scenario: str, event: str, model: str, backend: choice("ghmock", "live"), host: str, organization: str, approved: yes, allowDownloads: bool },
    ["scenario", "event", "model", "approved"]),
  entry("get_evals", "Read saved trial status, evidence, and grader results. Set standaloneOnly to exclude grouped checks.", { standaloneOnly: bool }),
  entry("get_eval_setup", "Read runner readiness, panel grants and the current session's suggested model ID. Set includeModel to false to skip model lookup. Never returns credentials.", {includeModel: bool}),
  edit("check_eval_fixture", "Probe one implementation scenario on local synthetic data before using model quota. Never calls live GitHub.", { scenario: str }, ["scenario"]),
];
export const studioDeclaration = {
  id: "cli-design-studio", displayName: "CLI design studio",
  description: "Design, grade, simulate, and export GitHub CLI interactions; get_operator_guide explains how to use the editor.",
  inputSchema: { type: "object", properties: { designId: { type: "string", pattern: "^[a-f0-9-]{36}$" } }, additionalProperties: false },
  actions,
};
function inputs(name, input) {
  const action = actions.find(a => a.name === name);
  check(action, "Unknown studio action.", 404);
  const schema = action.inputSchema;
  check(input && typeof input === "object" && !Array.isArray(input), "Expected an input object.");
  for (const k of schema.required) check(Object.hasOwn(input, k), `Missing ${k}.`);
  for (const [k, v] of Object.entries(input)) {
    check(Object.hasOwn(schema.properties, k), `Unexpected field: ${k}.`);
    const { type, enum: allowed } = schema.properties[k];
    check(type === "integer" ? Number.isSafeInteger(v) : type === "array" ? Array.isArray(v)
      : type === "object" ? v && typeof v === "object" && !Array.isArray(v) : typeof v === type, `Invalid ${k}.`);
    if (allowed) check(allowed.includes(v), `Invalid ${k}.`);
  }
}
function layerEdit(d, { layer, op, parent, destination = parent, target, values = {}, index }) {
  const update = (node, fields) => {
    for (const [k, v] of Object.entries(values)) { check(fields.includes(k), `Cannot edit ${layer}.${k}.`); if (["behaviorModel","seed","outcome"].includes(k)&&v===null)delete node[k];else if (k !== "props") node[k] = v; }
    if (layer === "element" && (node.props || Object.hasOwn(values, "props"))) {
      check(!["tty", "pipe", "stream"].some(k => k in values), "Edit the structured properties, or use a custom text layer.");
      if (Object.hasOwn(values, "props")) check(values.props && typeof values.props === "object" && !Array.isArray(values.props), "Supply a properties object.");
      node.props = { ...(editableProps(node) ?? componentDefaults(node.kind)), ...values.props };
      Object.assign(node, componentOutput(node.kind, node.props));
    }
    return node;
  };
  if (layer === "design") {
    check(op === "update", "Design properties support update only.");
    update(d, ["title", "brief", "help", "width","behaviorModel"]); return;
  }
  const siblings = id => layer === "scenario" ? d.scenarios : layer === "step" ? d.scenarios.find(s => s.id === id)?.steps
    : layer === "element" ? d.scenarios.flatMap(s => s.steps).find(f => f.id === id)?.elements : d.custom;
  const list = siblings(parent);
  check(list, "Parent layer not found.");
  const identity = layer === "custom" ? "kind" : "id";
  const fields = { scenario: ["title", "mode", "evalOutput", "criteria", "task", "effects", "mockFixture","behavior","issues","seed","outcome"], step: ["title", "send", "exit", "holdMs","routeFlags","noRequests"],
    element: ["kind", "props", "tty", "pipe", "stream", "flag", "style", "criterion", "name", "hidden", "locked"], custom: ["label", "tty", "pipe", "stream", "flag", "style"] }[layer];
  if (op === "insert") {
    check(index === undefined || (index >= 0 && index <= list.length), "Insertion index out of bounds.");
    let node;
    if (layer === "scenario") node = makeScenario();
    else if (layer === "step") node = makeStep();
    else if (layer === "custom") {
      node = { kind: `custom-${key()}`, label: "Custom element", tty: "", pipe: "", stream: "stdout", flag: "" };
      fields.push("kind");
    } else {
      const t = [...palette, ...d.custom].find(e => e.kind === values.kind);
      check(t, "Select a palette kind."); node = ["tty", "pipe", "stream"].some(k => k in values) ? makeElement(t) : presetElement(t);
    }
    list.splice(index ?? list.length, 0, update(node, fields)); return node[identity];
  }
  const from = list.findIndex(node => node[identity] === target);
  check(from >= 0, "Layer not found.", 404);
  const node = list[from];
  if (op === "duplicate") {
    const copy = structuredClone(node);
    if (layer === "custom") { copy.kind = `custom-${key()}`; copy.label = `${copy.label.slice(0, 75)} copy`; }
    else {
      copy.id = key();
      if (layer === "element") { copy.name = `${(copy.name || [...palette, ...d.custom].find(t => t.kind === copy.kind).label).slice(0, 115)} copy`; copy.locked = false; }
      else {
        copy.title = `${copy.title.slice(0, 155)} copy`;
        for (const f of layer === "scenario" ? copy.steps : [copy]) {
          if (layer === "scenario") f.id = key();
          for (const el of f.elements) el.id = key();
        }
      }
    }
    list.splice(from + 1, 0, copy); return copy[identity];
  }
  if (node.locked) check(op === "update" && values.locked === false && Object.keys(values).length === 1,
    "Unlock the layer before changing it.", 409);
  if (op === "remove" && ["scenario", "step"].includes(layer)) check(!(layer === "step" ? [node] : node.steps)
    .some(f => f.elements.some(el => el.locked)), "Unlock contained layers before removing their frame or scenario.", 409);
  if (op === "remove") list.splice(from, 1);
  else if (op === "move") {
    const dest = siblings(destination);
    check(dest, "Destination layer not found.");
    check(list === dest || layer !== "step" || list.length > 1, "Keep at least one frame in each scenario.");
    check(Number.isInteger(index) && index >= 0 && index <= dest.length - Number(dest === list), "Move index out of bounds.");
    dest.splice(index, 0, list.splice(from, 1)[0]);
  } else update(list[from], fields);
}
const defaultView = layout => ({ tab: "editor", mode: "tty", interactive: true, stream: "all", inspector: "step", playing: false,
  tool: "move", zoom: "100", dock: "properties", rulers: true, ...defaultPanes, ...layout, panX: 0, panY: 0, evalTarget: "design", evalBase: 0 });
function selection(view, design, delta = {}) {
  const next = { ...view, ...delta };
  if (delta.interactive !== undefined || delta.stream !== undefined) {
    next.interactive = delta.interactive ?? view.interactive ?? true;
    next.stream = delta.stream ?? view.stream ?? "all";
    next.mode = next.interactive && next.stream === "all" ? "tty" : next.stream === "stderr" ? "stderr" : "stdout";
  } else if (delta.mode !== undefined) {
    const normalized = normalizeViewMode(delta.mode);
    next.interactive = normalized.interactive;
    next.stream = normalized.stream;
  } else {
    const normalized = normalizeViewMode({ interactive: next.interactive, stream: next.stream });
    next.interactive = normalized.interactive;
    next.stream = normalized.stream;
  }
  const s = design.scenarios.find(s => s.id === next.scenario);
  check(!delta.scenario || s, "Scenario not found.", 404);
  const scenario = s ?? design.scenarios[0];
  const step = scenario.steps.find(f => f.id === next.step);
  check(!delta.step || step, "Frame not found in this scenario.", 404);
  const f = step ?? scenario.steps[0];
  for (const k of ["panX", "panY"]) {
    if (delta[k] !== undefined) check(delta[k] >= 0 && delta[k] <= 10000000, "Pan position is out of range.");
    else if (view.step !== f.id || delta.zoom && delta.zoom !== view.zoom) next[k] = 0;
  }
  const element = f.elements.find(e => e.id === next.element);
  check(!delta.element || element, "Element not found in this frame.", 404);
  return { ...next, scenario: scenario.id, step: f.id, element: element?.id ?? null,
    inspector: next.inspector === "element" && !element ? "step" : next.inspector };
}
export async function makePanel({ store, publisher, evals, readModelLogin, skillDirectory }, id) {
  const first = id ? await store.read(id) : await store.initial();
  const tour = await practiceSession(store.root);
  const access = trialAccess(readModelLogin);
  let current = first.id, view = selection(defaultView(await store.readLayout()), first.design), stamp = 0, clipboard, logRequest;
  let origin, queue = Promise.resolve();
  const downloads = new Map();
  async function select(record) {
    current = record.id; view = selection(defaultView(await store.readLayout()), record.design); stamp++; logRequest = undefined;
    return { id: current, revision: record.revision };
  }
  async function importRecord(record, copy) {
    validate(record?.design);
    const id = copy ? key() : record.id;
    if ((await store.revisions(id)).length) {
      const current = await store.read(id);
      check(isDeepStrictEqual(current.design, record.design), "A different local revision already exists. Import as a copy to keep both.", 409);
      return select(current);
    }
    return select(await store.save(id, 0, record.design, "Import design"));
  }
  async function run(name, args) {
    inputs(name, args);
    if (name === "get_operator_guide") {
      check(skillDirectory, "The bundled Studio guides are unavailable.");
      const file = guideFiles[args.topic ?? "overview"];
      return { file, content: await readFile(join(skillDirectory, "cli-design-studio", file), "utf8") };
    }
    if (name === "tutorial") {
      if (args.op === "offer") tour.offer();
      else if (args.op === "start") {
        const practice = await tour.start();
        origin = { store, current, view: { ...view, playing: false }, clipboard };
        store = practice.store; clipboard = undefined;
        await select(practice.record); Object.assign(view, { toolboxOpen: true, boardOpen: true, timeline: true });
      } else {
        check(args.op !== "finish" || tour.status().step === "complete", "Complete the highlighted actions before finishing the tutorial.");
        await tour.remember(); await tour.cleanup();
        if (origin) {
          ({ store, current, view, clipboard } = origin); origin = null;
        }
      }
      stamp++; return tour.status();
    }
    if (origin) check(!["open_design", "new_design", "import_design", "import_handoff", "prepare_issue", "save_to_issue", "run_eval", "run_event_eval", "run_eval_suite", "stop_eval_suite", "set_eval_concurrency", "prepare_mock_backend","check_eval_fixture"].includes(name),
      "Exit practice before opening another design, publishing, or running an eval.");
    if (name === "new_design") {
      const starter = ["pr-create", "issue-count", "handoff", "issue-list"].includes(args.template) ? args.template : args.template === "issues";
      return select(await store.save(key(), 0, newDesign(args.title, starter)));
    }
    if (name === "open_design") return select(await store.read(args.id));
    if (name === "import_design") return importRecord(args.record, args.asCopy);
    if (name === "import_handoff") return importRecord(unpack(args.format, args.source), args.asCopy);
    const record = await store.read(current), d = record.design;
    if (Object.hasOwn(args, "revision")) check(args.id === record.id && args.revision === record.revision,
      "The open design or its revision changed. Reload before continuing.", 409);
    view = selection(view, d);
    if (name === "get_state") {
      const primerReport = grade(d), breakageReport = breakage(d);
      const reviewSummary = {
        failed: primerReport.findings.length,
        review: primerReport.manual,
        acknowledged: primerReport.acknowledged,
        unacknowledged: primerReport.unacknowledged + (breakageReport.status === "at risk" ? breakageReport.changes.length : 0),
      };
      return { ...record, view, stamp, reviewSummary, palette: palette.map(t => ({ ...t, props: componentDefaults(t.kind) })), library: await store.list(), history: await store.history(record.id, record.revision),
        clipboard: clipboard?.name ?? null, tutorial: tour.status(), logRequest };
    }
    if (name === "get_history") return store.log(record.id, args.before);
    if (name === "undo" || name === "redo") {
      const changed = await store.travel(record.id, args.revision, name);
      return { id: changed.id, revision: changed.revision };
    }
    if (name === "navigate") {
      const next = selection(view, d, args), panes = paneValues(args);
      check(validPanes(panes), "Pane sizes must be whole CSS pixels between 1 and 4096.");
      if (Object.keys(panes).some(k => panes[k] !== view[k])) await store.writeLayout(panes);
      if (Object.keys(args).some(k => !paneKeys.includes(k))) stamp++;
      view = next; return { ...view, stamp };
    }
    if (name === "reset_pane_layout") {
      await store.writeLayout(null); for (const k of paneKeys) delete view[k]; Object.assign(view, defaultPanes);
      return { ...view, stamp };
    }
    if (name === "copy_layer") {
      const el = d.scenarios.flatMap(s => s.steps).flatMap(f => f.elements).find(e => e.id === args.target);
      check(el, "Element not found.", 404);
      const template = d.custom.find(t => t.kind === el.kind);
      clipboard = { el, template, name: el.name || (template ?? palette.find(t => t.kind === el.kind)).label };
      stamp++; return { name: clipboard.name };
    }
    if (name === "get_preview") {
      const [{ s, f }] = sequenceFor(d, view.scenario, view.step);
      const viewMode = { interactive: view.interactive, stream: view.stream };
      return { revision: record.revision, mode: view.mode, interactive: view.interactive, stream: view.stream, input: f.send, exit: f.exit,
        output: view.interactive ? ansi(f, view.stream) : output(f, view.stream, false), svg: terminalSVG(d, s, f, viewMode) };
    }
    if (name === "get_report") return { revision: record.revision, primer: grade(d), breakage: breakage(d), contracts: contracts(d) };
    if (name === "get_evals") return evals.list(record.id, args.standaloneOnly);
    if (name === "get_eval_suites") return evals.suites.list(record.id);
    if (name === "get_eval_result") return evals.readResult(record.id, args.run);
    if (name === "get_eval_scenario") return evals.readScenario(record.id,args.run,revision=>store.read(record.id,revision));
    if (name === "get_eval_log") return evals.readLog(record.id, args.run, args.structured);
    if (name === "open_eval_log") {
      check(!origin,"Exit practice before opening run details.");
      const run = await evals.readResult(record.id,args.run);
      check(run.hasLog || run.status!=="running", "Run details are not yet available for this trial.",404);
      if(args.expectedStep!==undefined) {
        check(args.tab==="scenario" && args.expectedStep>=1 && args.expectedStep<=64,"Choose a positive expected step on the Scenario tab.");
        const saved=await evals.readScenario(record.id,args.run,revision=>store.read(record.id,revision));
        check(args.expectedStep<=saved.steps.length,"Expected step not found in this trial.",404);
      }
      view=selection(view,d,{tab:"evals",playing:false});
      logRequest={...args,stamp:++stamp}; return logRequest;
    }
    if (name === "set_eval_concurrency") return evals.suites.setConcurrency(args.maxConcurrency);
    if (name === "stop_eval_suite") return evals.suites.stop(record.id, args.run);
    if (name === "preview_eval_suite" || name === "run_eval_suite") {
      const base = args.referenceRevision ?? view.evalBase;
      check(base >= 0 && base <= record.revision, "Select a saved contract revision.");
      const input = { ...args, target: args.target ?? view.evalTarget, reference: base ? await store.read(record.id, base) : undefined };
      if (name === "preview_eval_suite") return evals.suites.preview(record, input);
      return evals.suites.start(record, input, suitePlan(record, input).trialsPlanned ? access.forRun("model") : {});
    }
    if (name === "check_eval_fixture") {
      const s = d.scenarios.find(s => s.id === args.scenario); check(s, "Scenario not found.", 404);
      return evals.checkFixture(d, s);
    }
    if (name === "get_eval_setup") return { ...await evals.setup(args), access: access.status() };
    if (name === "prepare_mock_backend") return evals.prepareMock(args.downloadSchemas, false);
    if (name === "get_mock_fixture") {
      const [{ s, f }] = sequenceFor(d, args.scenario, args.frame);
      return { fixture: fixtureFor(s, f), source: s.mockFixture ? "saved" : "starter" };
    }
    if (name === "event_cases") return evals.eventCases();
    if (name === "run_eval") return evals.start(record, args.scenario, args.model, { target: args.target ?? view.evalTarget, credentials: access.forRun("model"), autoPrepare: true, allowDownloads: args.allowDownloads });
    if (name === "run_event_eval") {
      const live = args.backend === "live";
      check(live || !args.host && !args.organization, "Live destinations require an explicitly selected live backend.");
      return evals.start(record, args.scenario, args.model, { credentials: access.forRun(live ? "live" : "model", args),
        autoPrepare: true, allowDownloads: args.allowDownloads, ...(live ? { live: { scenario: args.event, host: args.host, organization: args.organization } } : { event: args.event }) });
    }
    if (name === "prepare_issue") return publisher.prepare(record, args.issue);
    if (name === "save_to_issue") return publisher.publish(record, args.token, args.publicSourceReviewed);
    if (name === "export_design") {
      const { format } = args;
      const exportMode = args.interactive !== undefined || args.stream !== undefined
        ? { interactive: args.interactive ?? view.interactive, stream: args.stream ?? view.stream }
        : args.mode ? normalizeViewMode(args.mode) : { interactive: view.interactive, stream: view.stream };
      const modeSlug = exportMode.interactive && exportMode.stream === "all" ? "tty" : `${exportMode.interactive ? "interactive-" : ""}${exportMode.stream}`;
      const sequence = sequenceFor(d, args.scenario ?? view.scenario, args.step ?? view.step, format === "mp4");
      const { s, f } = sequence[0];
      let data, title = `design-r${record.revision}.${format}`;
      if (format === "zip") data = handoff(record);
      else if (format === "json") data = json(record);
      else if (format === "feature") data = feature(d);
      else if (format === "html") data = issueDocument(record);
      else if (format === "mp4") {
        title = `${s.id}-r${record.revision}.mp4`;
        data = await renderMedia(d, sequence.map(item => ({ ...item, mode: args.mode || args.interactive !== undefined || args.stream !== undefined ? exportMode : (s.mode === "pipe" ? "stdout" : "tty") })), format);
      }
      else {
        title = `${f.id}-${modeSlug}-r${record.revision}.${format}`;
        data = format === "svg" ? terminalSVG(d, s, f, exportMode) : await renderMedia(d, [{ s, f, mode: exportMode }], format);
      }
      const folder = join((origin?.store ?? store).root, "exports", record.id), token = key();
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const path = join(folder, title), tmp = join(folder, `${token}.tmp`);
      await writeFile(tmp, data, { mode: 0o600 }); await rename(tmp, path);
      downloads.set(token, { path, title }); return { path, download: `download/${token}`, bytes: Buffer.byteLength(data) };
    }
    let updated = d, added;
    if (name === "paste_layer") {
      check(clipboard, "Copy an element first.");
      const f = d.scenarios.flatMap(s => s.steps).find(f => f.id === args.parent); check(f, "Frame not found.", 404);
      const index = args.index ?? f.elements.length;
      check(index >= 0 && index <= f.elements.length, "Paste index out of bounds.");
      const el = { ...clipboard.el, id: key(), locked: false };
      if (clipboard.template && !d.custom.some(t => isDeepStrictEqual(t, clipboard.template))) {
        if (d.custom.some(t => t.kind === el.kind)) el.kind = `custom-${key()}`;
        d.custom.push({ ...clipboard.template, kind: el.kind });
      }
      f.elements.splice(index, 0, el); added = el.id;
    } else if (name === "edit_layer") added = layerEdit(d, args);
    else if (name === "acknowledge_review") {
      const existing = [...(d.reviewNotes ?? [])].filter(n => n.id !== args.findingId);
      if (!args.clear) {
        check(args.fingerprint && args.status, "Supply fingerprint and status to acknowledge a finding.");
        existing.push({ id: args.findingId, fingerprint: args.fingerprint, status: args.status, note: args.note ?? "" });
      }
      if (existing.length) d.reviewNotes = existing; else delete d.reviewNotes;
    }
    else if (name === "save_design") {
      updated = validate(args.design);
      const frames = updated.scenarios.flatMap(s => s.steps);
      for (const f of d.scenarios.flatMap(s => s.steps)) for (const el of f.elements.filter(el => el.locked)) {
        const next = frames.find(n => n.id === f.id);
        check(isDeepStrictEqual(next?.elements.find(n => n.id === el.id), el), "Unlock the element before replacing its content.", 409);
        const oldPositions = new Map(f.elements.map((n, i) => [n.id, i]));
        const at = next.elements.findIndex(n => n.id === el.id);
        check(next.elements.every((n, i) => !oldPositions.has(n.id) || (i < at) === (oldPositions.get(n.id) < oldPositions.get(el.id))),
          "Unlock the element before replacing its order.", 409);
      }
    }
    else if (name === "restore_revision") updated = (await store.read(current, args.previous)).design;
    else if (name === "set_baseline") d.baseline = { source: args.source, frames: args.frames ?? contracts(d) };
    else check(false, "Action not implemented.");
    const labels = { edit_layer: `${args.op} ${args.layer}`, paste_layer: "Paste element", save_design: "Save design", set_baseline: "Set script baseline",
      restore_revision: `Restore revision ${args.previous}`, acknowledge_review: args.clear ? "Reopen review finding" : "Acknowledge review finding" };
    const label = name === "edit_layer" && args.values?.hidden !== undefined ? (args.values.hidden ? "Hide element" : "Show element")
      : name === "edit_layer" && args.values?.locked !== undefined ? (args.values.locked ? "Lock element" : "Unlock element") : labels[name];
    const saved = await store.save(record.id, args.revision, updated, label.charAt(0).toUpperCase() + label.slice(1));
    return { id: saved.id, revision: saved.revision, ...(added ? { added } : {}) };
  }
  function enqueue(fn) {
    const task = queue.then(fn); queue = task.then(() => {}, () => {}); return task;
  }
  function dispatch(name, args = {}) {
    return enqueue(async () => {
      const result = await run(name, args);
      if (tour.observe(name, args, result)) stamp++;
      return result;
    });
  }
  return { dispatch, downloads, peek: async () => ({ id: current, revision: (await store.revisions(current))[0], stamp, panes: paneValues(view), logRequest,
    ...(view.tab === "evals" ? { evalStamp: evals?.getStamp?.() } : {}) }),
    configureAccess: input => enqueue(async () => {
      check(!origin, "Exit practice before configuring trial access.");
      const result = await access.configure(input); stamp++; return result;
    }),
    dispose: async () => { await queue; access.clear(); await tour.cleanup(); } };
}
