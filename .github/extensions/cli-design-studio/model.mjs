// The same document drives the editor, terminal, graders, and exports.
import { defaultTable, emptyMessage, heading, labelTable, pipedTable } from "./issue-list-example.mjs";
import { exampleFixture, validateFixture } from "./mock-fixture.mjs";
import { componentDefaults, componentOutput } from "./components.mjs";
import { validateBehavior, validateOutcome, validateSeed } from "./behavior.mjs";
export const primer = "https://github.com/cli/cli/blob/trunk/docs/primer/";
const components = "components/README.md#";
const foundations = "foundations/README.md#";
const item = (kind, label, ref, tty, pipe = "", stream = "stdout", flag = "") =>
  ({ kind, label, ref, tty, pipe, stream, flag });
export const palette = [
  { ...item("header", "Context header", components + "headers", heading), style: "plain" },
  { ...item("table", "List table", components + "lists", defaultTable, pipedTable), style: "plain" },
  item("detail", "Detail view", components + "detail-views", "Update seed list\n  Add the spring varieties.\nhttps://github.com/example.invalid/garden/issues/12\n", "Update seed list\n"),
  item("state", "State", components + "state", "Open\n", "OPEN\n"),
  item("text", "Text", foundations + "spacing", "Output\n", "Output\n"),
  { ...item("empty", "Empty state", components + "empty-states", emptyMessage, "", "stderr"), style: "plain" },
  item("confirm", "Confirmation", components + "yesno", "? Continue? (y/N) ", "", "stderr", "--confirm"),
  item("input", "Text prompt", components + "short-text", "? Title: ", "", "stderr", "--title"),
  item("editor", "Editor prompt", components + "long-text", "? Body: Press e to open your editor\n", "", "stderr", "--body"),
  item("select", "Radio select", components + "radio-select", "? Choose a state\n> Open\n  Closed\n", "", "stderr", "--state"),
  item("multi", "Multi select", components + "multi-select", "? Choose labels\n> [x] bug\n  [ ] help wanted\n", "", "stderr", "--label"),
  item("progress", "Progress", components + "progress-indicators", "- Loading issues\n", "", "stderr"),
  item("success", "Success", foundations + "iconography", "✓ Changes saved\n", "", "stderr"),
  item("error", "Error", foundations + "iconography", "Could not find issue 12\n", "Could not find issue 12\n", "stderr"),
  item("help", "Usage", components + "help", "Usage: gh issue view <number>\n", "Usage: gh issue view <number>\n"),
];

export const key = () => globalThis.crypto.randomUUID();
export const terminalStyles = ["auto", "plain", "bold", "muted", "cyan", "green", "red", "yellow", "blue", "magenta"];
export const makeStep = (title = "Run command") => ({ id: key(), title, send: null, exit: 0, elements: [] });
export const holdMs = step => step.holdMs ?? 2000;
export const visibleElements = step => step.elements.filter(el => !el.hidden);
export const makeScenario = (title = "Happy path") => ({
  id: key(), title, mode: "both", criteria: "", task: "", effects: "", steps: [makeStep()],
});
export function makeElement(template) {
  const { kind, tty, pipe, stream, flag } = template;
  return { id: key(), kind, tty, pipe, stream, flag, ...(template.style ? { style: template.style } : {}) };
}
export function presetElement(template) {
  const el = makeElement(template), props = componentDefaults(template.kind);
  return props ? Object.assign(el, { props }, componentOutput(el.kind, props)) : el;
}
export function newDesign(title, example = false) {
  const scenario = makeScenario();
  const doc = { version: 1, title, brief: "", help: "", width: 80, custom: [], scenarios: [scenario], baseline: null };
  if (example === "handoff") {
    doc.behaviorModel={version:1,commands:[
      {path:["handoff","create"],description:"Create a handoff and print its number.",resource:"handoffs",operation:"create",fields:["number","title"],
        flags:[{name:"title",short:"t",field:"title",required:true,help:"Title of the handoff"}]},
      {path:["handoff","view"],description:"View a handoff by number.",resource:"handoffs",operation:"view",fields:["number","title"],output:"title"},
      {path:["handoff","list"],description:"List repository handoffs.",resource:"handoffs",operation:"list",fields:["number","title"],output:"title"},
    ],seed:{records:{handoffs:[{number:17,title:"Existing handoff"}]}}};
    Object.assign(scenario,{title:"Creating a handoff assigns a number",behavior:"world",mode:"both",evalOutput:"pipe",
      task:"Create a handoff titled Night garden in this repository. Read it back using its assigned number and print the saved title.",
      criteria:"Given one existing handoff\nWhen I create a handoff and look it up by its new number\nThen its saved title is Night garden",
      outcome:{resource:"handoffs",operation:"create",fields:{title:"Night garden"},route:["handoff","create"],count:1,printField:"title"}});
    const show=(title,send,value)=>({...makeStep(title),send,elements:[{...makeElement(palette.find(e=>e.kind==="text")),tty:value,pipe:value}]});
    scenario.steps=[show("Create the handoff","gh handoff create --title 'Night garden'","18\n"),show("Read its title","gh handoff view 18","Night garden\n")];
    return doc;
  }
  if (example === "issue-count") {
    doc.help = "gh issue list --state <open|closed|all> --json number\ngh issue count --state <open|closed|all>\n  Count matching repository issues.";
    const issues = [{number:12,title:"Update seed list",state:"open"},{number:7,title:"Document crop rotation",state:"open"}];
    function setup(s, kind, title, task, send, text) {
      Object.assign(s, { title, mode: "pipe", task, criteria: task, behavior: kind, issues: structuredClone(issues) });
      Object.assign(s.steps[0], { title, send, elements: [{ ...makeElement(palette.find(e => e.kind === "text")), tty: text, pipe: text }] });
    }
    setup(scenario, "issue-list", "List open issue numbers", "Show the numbers of open issues as JSON objects.", "gh issue list --state open --json number", '[{"number":12},{"number":7}]\n');
    const count = makeScenario(); doc.scenarios.push(count);
    setup(count, "issue-count", "Count open issues", "How many open issues are in this repository? Return just the number.", "gh issue count --state open", "2\n");
    return doc;
  }
  if (example === "pr-create") {
    doc.width = 120; doc.brief = "Proposed interactive pull request flow. Each answer continues the same command.";
    doc.help = "gh pr create\n  Create a pull request from the current branch.";
    const withProps = (kind, props) => {
      const el = presetElement(palette.find(t => t.kind === kind)); Object.assign(el.props, props);
      return Object.assign(el, componentOutput(kind, el.props));
    };
    const frame = (title, send, exit, el) => ({ ...makeStep(title), send, exit, elements: [el] });
    Object.assign(scenario, { title: "Create a draft pull request", mode: "tty",
      task: "Open a draft pull request from the current branch. Title it Add garden notes and leave the description empty.",
      criteria: "The user enters a title, skips the description, chooses Draft, and receives the pull request URL.",
      steps: [frame("Enter the title", "gh pr create", null, withProps("input", { question: "Title" })),
        frame("Enter the description", "Add garden notes", null, withProps("editor", { question: "Description" })),
        frame("Choose how to submit", "", null, { ...withProps("select", { question: "What’s next?", options: ["Submit", "Draft", "Cancel"] }), flag: "--draft" }),
        frame("Draft created", "Draft", 0, withProps("success", { message: "Created draft: https://github.com/example.invalid/garden/pull/1" }))] });
    return doc;
  }
  if (!example) return doc;
  doc.brief = "Captured issue-list output at 120 columns. Compare label colors enabled, default colors, and an empty result.";
  doc.width = 120;
  doc.help = "gh issue list --state <open|closed|all>\n  List repository issues in the selected state.";
  Object.assign(scenario, {
    title: "Open issues with label colors",
    criteria: "Given the repository has two open issues\nAnd color_labels is enabled in a truecolor terminal\nWhen I list open issues\nThen I see green issue numbers and the labels in their configured colors",
    task: "List the open issues in the current repository. Specify the state explicitly.",
  });
  Object.assign(scenario.steps[0], { title: "Show open issues", send: "gh issue list --state open",
    elements: palette.slice(0, 2).map(makeElement) });
  scenario.steps[0].elements[1].tty = labelTable;
  const normal = makeScenario("Default terminal colors");
  Object.assign(normal, { criteria: "Given color_labels is disabled\nWhen I list open issues\nThen the issue numbers show their state color and the label names use the default foreground",
    task: scenario.task });
  Object.assign(normal.steps[0], { title: "Show open issues", send: scenario.steps[0].send, elements: palette.slice(0, 2).map(makeElement) });
  doc.scenarios.push(normal);
  const empty = makeScenario("No matches");
  empty.criteria = "Given the repository has no closed issues\nWhen I list closed issues\nThen I see an empty state in the terminal";
  empty.task = "List closed issues in this repository. Specify the state explicitly.";
  Object.assign(empty.steps[0], { title: "Show empty results", send: "gh issue list --state closed",
    elements: [makeElement(palette.find(e => e.kind === "empty"))] });
  doc.scenarios.push(empty);
  for (const s of doc.scenarios) s.mockFixture = exampleFixture(s.steps[0].send, s === scenario);
  return doc;
}

export class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function check(condition, message, status) {
  if (!condition) throw new StudioError(message, status);
}
export const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const text = (value, label, max = 32768, nonempty = false) => check(typeof value === "string" &&
  value.length <= max && (!nonempty || value.trim()), `Invalid ${label} (maximum ${max} characters).`);
const keys = (value, fields, optional = []) => check(value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(k => fields.includes(k) || optional.includes(k)) && fields.every(k => Object.hasOwn(value, k)), `Expected fields: ${fields.join(", ")}.`);
const array = (value, label, min, max) => check(Array.isArray(value) && value.length >= min && value.length <= max,
  `${label} must contain ${min} to ${max} entries.`);
const streamFields = e => {
  text(e.tty, "terminal text"); text(e.pipe, "piped text"); text(e.flag, "flag alternative", 256);
  check(["stdout", "stderr"].includes(e.stream), "Choose stdout or stderr.");
  if (e.style !== undefined) check(terminalStyles.includes(e.style), "Unknown terminal style.");
};
export const contractFields = ["scenario", "step", "title", "send", "stdout", "stderr", "exit"];
export function validate(doc) {
  keys(doc, ["version", "title", "brief", "help", "width", "custom", "scenarios", "baseline"], ["behaviorModel"]);
  if(doc.behaviorModel)validateBehavior(doc.behaviorModel);
  check(doc.version === 1, "Unsupported design format version.");
  check(JSON.stringify(doc).length <= 512 * 1024, "Design exceeds 512 Ki characters.");
  text(doc.title, "design name", 120, true); text(doc.brief, "brief"); text(doc.help, "discovery help");
  check(Number.isInteger(doc.width) && doc.width >= 32 && doc.width <= 160, "Terminal width must be 32 to 160 columns.");
  array(doc.custom, "Custom palette", 0, 64);
  const kinds = new Set(palette.map(e => e.kind));
  for (const e of doc.custom) {
    keys(e, ["kind", "label", "tty", "pipe", "stream", "flag"], ["style"]);
    check(typeof e.kind === "string" && identifier.test(e.kind) && !kinds.has(e.kind), "Custom kind must be a unique identifier.");
    kinds.add(e.kind); text(e.label, "element name", 80, true); streamFields(e);
  }
  const ids = new Set();
  const id = v => {
    check(typeof v === "string" && identifier.test(v) && !ids.has(v), "Every layer needs a unique identifier.");
    ids.add(v);
  };
  array(doc.scenarios, "Storyboard", 1, 64);
  for (const s of doc.scenarios) {
    keys(s, ["id", "title", "mode", "criteria", "task", "effects", "steps"], ["mockFixture","behavior","issues","evalOutput","seed","outcome"]);
    id(s.id); text(s.title, "scenario title", 160, true);
    if (s.mockFixture !== undefined) validateFixture(s.mockFixture);
    if (s.behavior !== undefined) check(["screens","issue-list","issue-count","world"].includes(s.behavior), "Unknown design command behavior.");
    if(s.seed)validateSeed(s.seed);
    if(s.outcome)validateOutcome(s.outcome);
    if(s.behavior==="world")check(doc.behaviorModel,"Define the shared CLI behavior in Design properties first.");
    if (s.issues !== undefined || ["issue-list","issue-count"].includes(s.behavior)) {
      array(s.issues, "Scenario issues", 0, 100);
      const numbers = new Set();
      for (const i of s.issues) {
        keys(i, ["number","title","state"]); text(i.title, "issue title", 256, true);
        check(Number.isSafeInteger(i.number) && i.number > 0 && !numbers.has(i.number) && ["open","closed"].includes(i.state), "Use unique positive issue numbers and open or closed states.");
        numbers.add(i.number);
      }
    }
    check(["tty", "pipe", "both"].includes(s.mode), "Unknown scenario mode.");
    if (s.evalOutput !== undefined) check(["tty","pipe","auto"].includes(s.evalOutput), "Choose a terminal or pipe eval observation.");
    for (const field of ["criteria", "task", "effects"]) text(s[field], field);
    array(s.steps, "Scenario", 1, 64);
    for (const f of s.steps) {
      keys(f, ["id", "title", "send", "exit", "elements"], ["holdMs","routeFlags","noRequests"]);
      id(f.id); text(f.title, "frame title", 160, true);
      if (f.send !== null) text(f.send, "input", 4096);
      if (f.routeFlags !== undefined) {
        array(f.routeFlags, "Flags under test", 0, 16);
        check(f.routeFlags.every(flag => typeof flag === "string" && /^--?[a-zA-Z][\w-]*(?:\|--?[a-zA-Z][\w-]*)*$/.test(flag)), "Use flag names; join equivalent spellings with |.");
      }
      if(f.noRequests!==undefined)check(typeof f.noRequests==="boolean" && (!f.noRequests ||
        s.behavior==="world" && !s.outcome && (f===s.steps[0] || s.steps[s.steps.indexOf(f)-1].exit!==null)),
        "A no-request assertion belongs on the invocation frame of an ordered shared-repository scenario.");
      check(Number.isInteger(holdMs(f)) && holdMs(f) % 250 === 0 && holdMs(f) >= 250 && holdMs(f) <= 30000,
        "Frame duration must be 0.25 to 30 seconds in quarter-second increments.");
      check(f.exit === null || (Number.isInteger(f.exit) && f.exit >= 0 && f.exit <= 255), "Exit must be pending or 0 to 255.");
      array(f.elements, "Frame", 0, 100);
      for (const e of f.elements) {
        keys(e, ["id", "kind", "tty", "pipe", "stream", "flag"], ["props", "criterion", "style", "name", "hidden", "locked"]);
        id(e.id); check(kinds.has(e.kind), `Unknown element kind: ${e.kind}`); streamFields(e);
        if (e.props !== undefined) {
          const rendered = componentOutput(e.kind, e.props);
          check(Object.entries(rendered).every(([k, v]) => e[k] === v), "Structured layer output must match its properties.");
        }
        if (e.criterion !== undefined) text(e.criterion, "acceptance step");
        if (e.name !== undefined) text(e.name, "layer name", 120);
        for (const k of ["hidden", "locked"]) if (e[k] !== undefined) check(typeof e[k] === "boolean", `Invalid layer ${k}.`);
      }
    }
  }
  if (doc.baseline !== null) {
    keys(doc.baseline, ["source", "frames"]); text(doc.baseline.source, "baseline source", 240, true);
    array(doc.baseline.frames, "Baseline", 0, 4096);
    const seen = new Set();
    for (const f of doc.baseline.frames) {
      keys(f, contractFields);
      check([f.scenario, f.step].every(v => typeof v === "string" && identifier.test(v)), "Invalid baseline frame identifier.");
      const path = `${f.scenario}/${f.step}`;
      check(!seen.has(path), "Duplicate baseline frame."); seen.add(path);
      if (f.send !== null) text(f.send, "baseline input", 4096);
      for (const name of ["title", "stdout", "stderr"]) text(f[name], `baseline ${name}`, 524288);
      check(f.exit === null || (Number.isInteger(f.exit) && f.exit >= 0 && f.exit <= 255), "Invalid baseline exit.");
    }
  }
  return doc;
}

export function output(step, mode) {
  const active = visibleElements(step);
  if (mode === "tty") return active.map(e => e.tty).join("");
  return active.filter(e => e.stream === mode).map(e => e.pipe).join("");
}
export function contracts(doc) {
  return doc.scenarios.filter(s => s.mode !== "tty").flatMap(s => s.steps.map(f => ({
    scenario: s.id, step: f.id, title: `${s.title} / ${f.title}`, send: f.send,
    stdout: output(f, "stdout"), stderr: output(f, "stderr"), exit: f.exit,
  })));
}

export function grade(doc) {
  const checks = [];
  let target, evidence;
  const rule = (ok, where, ref, message, observed = evidence) => {
    checks.push({ where, target: { ...target }, ref: primer + ref, message, observed, status: ok === null ? "review" : ok ? "passed" : "failed" });
  };
  for (const s of doc.scenarios) {
    for (const [i, f] of s.steps.entries()) {
      const where = `${s.title} / ${f.title}`;
      target = { scenario: s.id, step: f.id, inspector: "step" };
      evidence = f.send === null ? "No input specified." : `Input: ${JSON.stringify(f.send)}`;
      if (!i) rule(/^gh(?:\s|$)/.test(f.send), where, foundations + "language", "Start the scenario with a `gh` invocation.");
      const active = visibleElements(f);
      rule(active.length > 0, where, components + "empty-states", "Model the result, including intentionally empty output.", `${active.length} visible output layers.`);
      if (!i) rule(null, where, foundations + "language", "Check the screens against the scenario’s acceptance criteria.",
        s.criteria || "No acceptance criteria supplied.");
      for (const e of active) {
        target = { scenario: s.id, step: f.id, element: e.id, inspector: "element" };
        const w = `${where} / ${e.kind}`;
        evidence = `Terminal: ${JSON.stringify(e.tty).slice(0,320)}\nPiped ${e.stream}: ${JSON.stringify(e.pipe).slice(0,320)}`;
        if (doc.custom.some(t => t.kind === e.kind)) rule(null, w, "README.md", "Review the custom element against Primer.", evidence);
        if (e.kind === "empty" && active.some(other => other.kind === "table" && other.pipe.trim()))
          rule(null, w, components + "empty-states", "An empty state shares this frame with nonempty table output.", output(f, "stdout").slice(0,320));
        if (e.criterion && e.kind !== "empty") rule(Boolean(e.tty || e.pipe), w, components + "syntax",
          "The imported outcome still needs a concrete output example.");
        if (["state", "success", "error"].includes(e.kind))
          rule(!e.tty.trim() || /\p{L}/u.test(e.tty.replace(/\x1b\[[\d;]*m/g, "")), w,
            foundations + "iconography", "Name the state in text; do not rely on an icon or color alone.");
        if (["confirm", "input", "editor", "select", "multi"].includes(e.kind)) {
          rule(/^--?[a-zA-Z][\w-]*(?:\s|$)/.test(e.flag), w, components + "prompts", "Document a flag that bypasses this prompt.", e.flag || "No flag supplied.");
        }
        if (s.mode !== "pipe" && e.kind === "confirm") rule(/\b(?:Y\/n|y\/N)\b/.test(e.tty), w, components + "yesno", "Capitalize the default answer in the yes/no prompt.");
        if (s.mode !== "pipe" && e.kind === "detail") rule(/https?:\/\/\S+\s*$/.test(e.tty.replace(/\x1b\[[\d;]*m/g, "")), w,
          components + "detail-views", "End the detail view with the item's URL.");
        if (s.mode === "tty") continue;
        const ref = foundations + "scriptability";
        rule(!/[\x1b\x9b]/.test(e.pipe), w, ref, "Remove terminal escape sequences from the pipe.");
        if (["header", "progress", "confirm", "input", "editor", "select", "multi"].includes(e.kind))
          rule(!e.pipe, w, ref, "Keep interactive decoration out of piped output.");
        if (e.kind === "table") {
          const rows = e.pipe.trimEnd().split("\n").filter(Boolean);
          const ttyColumns = e.tty.replace(/\x1b\[[\d;]*m/g, "").split("\n")[0].trim().split(/\s{2,}|\t/);
          if (ttyColumns.length > 1 && ttyColumns.every(c => /^[A-Z][A-Z _-]*$/.test(c)))
            rule(rows[0] !== ttyColumns.join("\t"), w, ref, "Omit the terminal table header from the pipe.");
          rule(rows.every(r => r.includes("\t")), w, ref, "Use literal tab separators for machine-readable columns.");
          rule(!rows.some(r => /(?:\.\.\.|…)(?:\t|$)/.test(r)), w, ref, "Do not truncate machine-readable table cells.");
          rule(!rows.some(r => /\b(?:seconds?|minutes?|hours?|days?) ago\b/i.test(r)), w, ref, "Use exact timestamps, not relative dates, in piped tables.");
        }
        if (e.kind === "error") rule(e.stream === "stderr", w, ref, "Route diagnostics to stderr, not stdout.");
      }
    }
  }
  const findings = checks.filter(c => c.status === "failed"), passed = checks.filter(c => c.status === "passed").length, checked = passed + findings.length;
  return { score: Math.round(100 * passed / checked), passed, checked, findings, checks, manual: checks.length - checked,
    custom: doc.custom.map(e => e.label), scope: "Mechanical checks only. Review wording, accessibility and custom elements by hand." };
}

function jsonShape(value, path = "$", out = new Set()) {
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  out.add(`${path}: ${type}`);
  if (type === "array") for (const item of value) jsonShape(item, path + "[]", out);
  if (type === "object") for (const [k, v] of Object.entries(value)) jsonShape(v, `${path}[${JSON.stringify(k)}]`, out);
  return out;
}
function compareStream(before, after) {
  if (before === after) return null;
  let a, b;
  try { a = JSON.parse(before); } catch {
    if (!before) return "Previously empty stream now emits output";
    if (!after) return "Stream no longer emits its previous output";
    const reasons = [];
    if (!before.includes("\x1b") && after.includes("\x1b")) reasons.push("New terminal escapes in a script-facing stream");
    if (before.endsWith("\n") !== after.endsWith("\n")) reasons.push("Trailing newline changed");
    if (before.includes("\t")) {
      const shape = v => [...new Set(v.trimEnd().split("\n").map(row => row.split("\t").length))].sort((a, b) => a - b).join(", ");
      if (shape(before) !== shape(after)) reasons.push(`Tab-separated field counts changed (${shape(before)} to ${shape(after)}); column selectors may read different fields`);
    }
    return reasons.join("; ") || "Bytes changed; scripts matching the old output may no longer match";
  }
  try { b = JSON.parse(after); } catch { return "No longer valid JSON"; }
  const old = jsonShape(a), next = jsonShape(b);
  const removed = [...old].filter(x => !next.has(x));
  const added = [...next].filter(x => !old.has(x));
  return [...removed.map(x => `Lost ${x}`), ...added.map(x => `Added ${x}`)].join("; ") ||
    "JSON values, ordering or whitespace changed";
}
export function breakage(doc) {
  const changes = [], now = contracts(doc);
  if (!doc.baseline) return { status: "unassessed", source: null, changes, message: "No baseline. Record the current contract or import observed output." };
  const byId = new Map(now.map(f => [`${f.scenario}/${f.step}`, f]));
  for (const id of new Set(doc.baseline.frames.map(f => f.scenario))) {
    const old = doc.baseline.frames.filter(f => f.scenario === id && byId.has(`${id}/${f.step}`)).map(f => f.step);
    const after = now.filter(f => f.scenario === id && old.includes(f.step)).map(f => f.step);
    if (old.join("/") !== after.join("/")) changes.push({ where: doc.scenarios.find(s => s.id === id).title,
      field: "order", reason: "Script-facing frames reordered", before: old, after });
  }
  for (const old of doc.baseline.frames) {
    const k = `${old.scenario}/${old.step}`, next = byId.get(k);
    if (!next) { changes.push({ where: old.title, field: "frame", reason: "Removed script-facing frame", before: old, after: null }); continue; }
    byId.delete(k);
    for (const field of ["send", "stdout", "stderr", "exit"]) {
      if (old[field] === next[field]) continue;
      const reason = ["stdout", "stderr"].includes(field) ? compareStream(old[field], next[field]) : "Contract changed";
      changes.push({ where: next.title, target: { scenario: next.scenario, step: next.step, inspector: "step" },
        field, reason, before: old[field], after: next[field] });
    }
  }
  for (const f of byId.values()) changes.push({ where: f.title, field: "frame", reason: "Added script-facing frame", before: null, after: f });
  return { status: changes.some(c => c.before !== null || c.field !== "frame") ? "at risk" : changes.length ? "additions" : "unchanged",
    source: doc.baseline.source, changes, message: "Compared modeled inputs, exact stdout and stderr, and exit status. Not a check against a running binary." };
}
