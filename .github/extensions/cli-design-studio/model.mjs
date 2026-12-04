// The same document drives the editor, terminal, graders, and exports.
import { defaultTable, emptyMessage, heading, labelTable, legacyDefaultTable, legacyEmptyMessage, legacyHeading, legacyLabelTable, legacyPipedTable, pipedTable } from "./issue-list-example.mjs";
import { exampleFixture, validateFixture } from "./mock-fixture.mjs";
import { componentDefaults, componentOutput, matchesComponentOutput, stripAnsi } from "./components.mjs";
import { validateBehavior, validateOutcome, validateSeed } from "./behavior.mjs";
export const primer = "https://github.com/cli/cli/blob/trunk/docs/primer/";
const components = "components/README.md#";
const foundations = "foundations/README.md#";
const item = (kind, label, ref, tty, pipe = "", stream = "stdout", flag = "") =>
  ({ kind, label, ref, tty, pipe, stream, flag });
const presetSpec = (kind, label, ref, flag = "") => {
  const rendered = componentOutput(kind, componentDefaults(kind));
  return item(kind, label, ref, rendered.tty, rendered.pipe, rendered.stream, flag);
};
export const palette = [
  presetSpec("header", "Context header", components + "headers"),
  presetSpec("table", "List table", components + "lists"),
  presetSpec("detail", "Detail view", components + "detail-views"),
  presetSpec("state", "State", components + "state"),
  item("text", "Text", foundations + "spacing", "Output\n", "Output\n"),
  presetSpec("empty", "Empty state", components + "empty-states"),
  presetSpec("confirm", "Confirmation", components + "yesno", "--confirm"),
  presetSpec("input", "Text prompt", components + "short-text", "--title"),
  presetSpec("editor", "Editor prompt", components + "long-text", "--body"),
  presetSpec("select", "Radio select", components + "radio-select", "--state"),
  presetSpec("multi", "Multi select", components + "multi-select", "--label"),
  presetSpec("progress", "Progress", components + "progress-indicators"),
  presetSpec("success", "Success", foundations + "iconography"),
  presetSpec("error", "Error", foundations + "iconography"),
  presetSpec("help", "Usage", components + "help"),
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
  const withProps = (kind, props, extra = {}) => {
    const el = presetElement(palette.find(t => t.kind === kind));
    if (props) Object.assign(el.props, props);
    return Object.assign(el, componentOutput(kind, el.props), extra);
  };
  const frame = (title, send, exit, elements, extra = {}) => ({ ...makeStep(title), send, exit, elements, ...extra });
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
    Object.assign(scenario, { title: "Create a draft pull request", mode: "tty",
      task: "Open a draft pull request from the current branch. Title it Add garden notes and leave the description empty.",
      criteria: "Given I am on a feature branch\nWhen I run `gh pr create`\nAnd I enter a title, skip the description, and choose Draft\nThen a draft pull request URL is printed",
      steps: [frame("Enter the title", "gh pr create", null, [withProps("input", { question: "Title" })]),
        frame("Enter the description", "Add garden notes", null, [withProps("editor", { question: "Description" })]),
        frame("Choose how to submit", "", null, [withProps("select", { question: "What's next?", options: ["Submit", "Draft", "Cancel"] }, { flag: "--draft" })]),
        frame("Draft created", "Draft", 0, [withProps("success", { message: "Created draft: https://github.com/example.invalid/garden/pull/1" })])] });
    return doc;
  }
  if (example === "issue-list") {
    doc.brief = "Captured issue-list output at 120 columns. Compare label colors enabled, default colors, and an empty result.";
    doc.width = 120;
    doc.help = "gh issue list --state <open|closed|all>\n  List repository issues in the selected state.";
    const legacyHeader = () => ({ ...makeElement(palette.find(e => e.kind === "header")), tty: legacyHeading, pipe: "", stream: "stdout", style: "plain" });
    const legacyTable = (tty) => ({ ...makeElement(palette.find(e => e.kind === "table")), tty, pipe: legacyPipedTable, stream: "stdout", style: "plain" });
    const legacyEmpty = () => ({ ...makeElement(palette.find(e => e.kind === "empty")), tty: legacyEmptyMessage, pipe: "", stream: "stderr", style: "plain" });
    Object.assign(scenario, {
      title: "Open issues with label colors",
      criteria: "Given the repository has two open issues\nAnd color_labels is enabled in a truecolor terminal\nWhen I list open issues\nThen I see green issue numbers and the labels in their configured colors",
      task: "List the open issues in the current repository. Specify the state explicitly.",
    });
    Object.assign(scenario.steps[0], { title: "Show open issues", send: "gh issue list --state open",
      elements: [legacyHeader(), legacyTable(legacyLabelTable)] });
    const normal = makeScenario("Default terminal colors");
    Object.assign(normal, { criteria: "Given color_labels is disabled\nWhen I list open issues\nThen the issue numbers show their state color and the label names use the default foreground",
      task: scenario.task });
    Object.assign(normal.steps[0], { title: "Show open issues", send: scenario.steps[0].send, elements: [legacyHeader(), legacyTable(legacyDefaultTable)] });
    doc.scenarios.push(normal);
    const empty = makeScenario("No matches");
    empty.criteria = "Given the repository has no closed issues\nWhen I list closed issues\nThen I see an empty state in the terminal";
    empty.task = "List closed issues in this repository. Specify the state explicitly.";
    Object.assign(empty.steps[0], { title: "Show empty results", send: "gh issue list --state closed",
      elements: [legacyEmpty()] });
    doc.scenarios.push(empty);
    for (const s of doc.scenarios) s.mockFixture = exampleFixture(s.steps[0].send, s === scenario);
    return doc;
  }
  if (!example) return doc;
  // Default starter design: authentic GitHub CLI issue workflows.
  doc.width = 120;
  doc.brief = "Core GitHub CLI issue workflows: create with flags, interactive multi-step creation, and listing open issues.";
  doc.help = "gh issue create --title <title> --body <body>\n  Create a new issue in the current repository.\ngh issue list --state <open|closed|all>\n  List repository issues in the selected state.";
  doc.behaviorModel = {
    version: 1,
    commands: [],
    seed: {
      records: {
        issues: [
          { number: 142, title: "Fix panic when piping output to jq", state: "OPEN", labels: "bug" },
          { number: 139, title: "Support --json flag on release view", state: "OPEN", labels: "enhancement" },
          { number: 131, title: "Document color_labels config setting", state: "OPEN", labels: "documentation" },
        ],
      },
      branches: ["main"],
    },
  };
  const createContext = () => ({
    ...makeElement(palette.find(e => e.kind === "header")),
    name: "Repository context",
    tty: "\nCreating issue in \x1b[1mexample.invalid/cli\x1b[0m\n\n",
    pipe: "",
    stream: "stderr",
  });
  const issueUrl = () => ({
    ...makeElement(palette.find(e => e.kind === "text")),
    name: "Issue URL",
    tty: "https://github.com/example.invalid/cli/issues/143\n",
    pipe: "https://github.com/example.invalid/cli/issues/143\n",
    stream: "stdout",
  });
  Object.assign(scenario, {
    title: "Create an issue with flags",
    mode: "both",
    criteria: "Given the repository example.invalid/cli has existing issues\nWhen I run `gh issue create --title \"Fix pipe buffering in issue list\" --body \"Piped output drops the final newline on large lists.\"`\nThen stderr shows the repository context in the terminal\nAnd stdout prints the created issue URL\nAnd the exit code is 0",
    task: "Create an issue titled 'Fix pipe buffering in issue list' with body 'Piped output drops the final newline on large lists.' and return the created issue URL.",
    effects: "Creates issue #143 in example.invalid/cli with the supplied title and body.",
    steps: [frame(
      "Create issue",
      'gh issue create --title "Fix pipe buffering in issue list" --body "Piped output drops the final newline on large lists."',
      0,
      [createContext(), issueUrl()],
      { routeFlags: ["--title|-t", "--body|-b"] },
    )],
  });
  const interactive = makeScenario("Create an issue interactively");
  Object.assign(interactive, {
    mode: "tty",
    criteria: "Given I am in an interactive terminal for example.invalid/cli\nWhen I run `gh issue create`\nAnd I enter a title, skip the body, and choose Submit\nThen the issue is created and its URL is printed",
    task: "Interactively create an issue in this repository titled 'Add JSON schema validation', leave the body empty, and submit it.",
    effects: "Creates issue #143 in example.invalid/cli through interactive prompts.",
    steps: [
      frame("Enter title", "gh issue create", null, [
        createContext(),
        withProps("input", { question: "Title", initial: "" }, { flag: "--title" }),
      ], { holdMs: 2000 }),
      frame("Enter body", "Add JSON schema validation", null, [
        withProps("editor", { question: "Body" }, { flag: "--body" }),
      ], { holdMs: 2000 }),
      frame("Choose how to submit", "", null, [
        withProps("select", { question: "What's next?", options: ["Submit", "Continue in browser", "Add metadata", "Cancel"], selected: 0 }, { flag: "--web" }),
      ], { holdMs: 2000 }),
      frame("Issue created", "Submit", 0, [
        withProps("success", { message: "Created issue #143" }),
        issueUrl(),
      ], { holdMs: 2500 }),
    ],
  });
  doc.scenarios.push(interactive);
  const list = makeScenario("List open issues");
  Object.assign(list, {
    mode: "both",
    criteria: "Given example.invalid/cli has three open issues\nWhen I run `gh issue list --state open`\nThen the terminal shows green issue numbers, colored labels, and muted timestamps\nAnd piped stdout emits tab-separated rows with exact ISO timestamps",
    task: "List the open issues in the current repository. Specify the state explicitly.",
    effects: "Read-only query; does not modify repository state.",
    steps: [frame(
      "Show open issues",
      "gh issue list --state open",
      0,
      [withProps("header"), withProps("table")],
    )],
  });
  doc.scenarios.push(list);
  for (const s of doc.scenarios) s.mockFixture = { repository: "example.invalid/cli", colorLabels: s === list, responses: {} };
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
  keys(doc, ["version", "title", "brief", "help", "width", "custom", "scenarios", "baseline"], ["behaviorModel", "reviewNotes"]);
  if (doc.behaviorModel) validateBehavior(doc.behaviorModel);
  if (doc.reviewNotes !== undefined) {
    array(doc.reviewNotes, "Review notes", 0, 256);
    const noteIds = new Set();
    for (const n of doc.reviewNotes) {
      keys(n, ["id", "fingerprint", "status", "note"]);
      text(n.id, "review finding ID", 240, true);
      text(n.fingerprint, "review finding fingerprint", 240, true);
      check(["deviation", "false-positive", "acknowledged"].includes(n.status), "Unknown review note disposition.");
      text(n.note, "review rationale", 2048);
      check(!noteIds.has(n.id), "Duplicate review note ID.");
      noteIds.add(n.id);
    }
  }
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
          check(matchesComponentOutput(e.kind, e.props, e), "Structured element output must match its properties.");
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

export function output(step, mode, interactive = false) {
  const active = visibleElements(step);
  if (mode === "tty") return active.map(e => e.tty).join("");
  const filtered = mode === "all" ? active : active.filter(e => e.stream === mode);
  return filtered.map(e => interactive ? e.tty : e.pipe).join("");
}
export function contracts(doc) {
  return doc.scenarios.filter(s => s.mode !== "tty").flatMap(s => s.steps.map(f => ({
    scenario: s.id, step: f.id, title: `${s.title} / ${f.title}`, send: f.send,
    stdout: output(f, "stdout"), stderr: output(f, "stderr"), exit: f.exit,
  })));
}

function visibleControls(value) {
  return String(value).replace(/\x1b/g, "\\x1b").replace(/\x9b/g, "\\x9b");
}
function fingerprintFor(ruleId, actual, expected) {
  const raw = `${ruleId}|${actual}|${expected}`;
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
function suggestedFlag(kind) {
  return ({ confirm: "--confirm", input: "--title <value>", editor: "--body <value>", select: "--state <value>", multi: "--label <value>" })[kind] ?? "--flag";
}
function elementTitle(doc, el) {
  return el.name || [...palette, ...doc.custom].find(t => t.kind === el.kind)?.label || el.kind;
}

export function grade(doc) {
  const checks = [];
  const notes = new Map((doc.reviewNotes ?? []).map(n => [n.id, n]));
  let target;
  const rule = (ok, ruleId, where, ref, message, { subject, problem, actual, expected, observed } = {}) => {
    const id = `${ruleId}:${target.scenario}:${target.step}:${target.element ?? ""}`;
    const actualText = String(actual ?? observed ?? "");
    const expectedText = String(expected ?? "");
    const fingerprint = fingerprintFor(ruleId, actualText, expectedText);
    const savedNote = notes.get(id);
    const acknowledged = savedNote && savedNote.fingerprint === fingerprint ? { status: savedNote.status, note: savedNote.note } : undefined;
    const status = ok === null ? "review" : ok ? "passed" : "failed";
    checks.push({
      id, ruleId, fingerprint, where, target: { ...target }, ref: primer + ref,
      message, subject: subject || where, problem: problem || message,
      actual: actualText, expected: expectedText,
      observed: observed ?? actualText,
      status, ...(acknowledged ? { acknowledged } : {}),
    });
  };
  for (const s of doc.scenarios) {
    for (const [i, f] of s.steps.entries()) {
      const where = `${s.title} / ${f.title}`;
      target = { scenario: s.id, step: f.id, inspector: "step" };
      if (!i) {
        const actualCmd = f.send === null ? "(no command specified)" : f.send === "" ? "(empty Enter)" : f.send;
        rule(/^gh(?:\s|$)/.test(f.send), "gh-invocation", where, foundations + "language",
          "Start the scenario with a `gh` invocation.", {
            subject: "Command input (Frame 1)",
            problem: "The first frame does not start with a `gh` command invocation.",
            actual: actualCmd,
            expected: "gh <command> <subcommand> [flags]",
            observed: f.send === null ? "No input specified." : `Input: ${JSON.stringify(f.send)}`,
          });
      }
      const active = visibleElements(f);
      rule(active.length > 0, "nonempty-frame", where, components + "empty-states",
        "Model the result, including intentionally empty output.", {
          subject: `Visible elements in "${f.title}"`,
          problem: "This frame has no visible output elements.",
          actual: `${active.length} visible element${active.length === 1 ? "" : "s"}`,
          expected: "Add at least one output element (or an Empty state element if no rows match).",
          observed: `${active.length} visible output elements.`,
        });
      if (!i && !s.criteria.trim()) {
        target = { scenario: s.id, step: f.id, inspector: "scenario" };
        rule(null, "criteria-missing", where, foundations + "language",
          "Add acceptance criteria for this scenario.", {
            subject: `Acceptance criteria for "${s.title}"`,
            problem: "No acceptance criteria are declared, so humans and agents cannot verify intent against the modeled screens.",
            actual: "(no acceptance criteria)",
            expected: `Given <precondition>\nWhen I run \`${f.send || "gh <command>"}\`\nThen <expected output or side effect>`,
            observed: "No acceptance criteria supplied.",
          });
        target = { scenario: s.id, step: f.id, inspector: "step" };
      }
      if (i === s.steps.length - 1 && s.criteria.trim() && f.exit !== null) {
        const mentioned = /\bexit(?:s)?(?:\s+(?:code|status|with))*\s*(?:is|of|:)?\s*`?(\d+)\b/i.exec(s.criteria);
        if (mentioned && Number(mentioned[1]) !== f.exit) {
          rule(null, "criteria-exit-mismatch", where, foundations + "scriptability",
            "Final exit code does not match acceptance criteria.", {
              subject: `Exit status vs acceptance criteria in "${s.title}"`,
              problem: `Acceptance criteria specifies exit code ${mentioned[1]}, but the final frame exits with ${f.exit}.`,
              actual: `Exit ${f.exit}`,
              expected: `Exit ${mentioned[1]} (from criteria: "${mentioned[0]}")`,
            });
        }
      }
      for (const e of active) {
        target = { scenario: s.id, step: f.id, element: e.id, inspector: "element" };
        const label = elementTitle(doc, e);
        const w = `${where} / ${label}`;
        const plainTty = stripAnsi(e.tty);
        const rawSummary = `Terminal: ${JSON.stringify(e.tty).slice(0, 320)}\nNon-interactive (${e.stream}): ${JSON.stringify(e.pipe).slice(0, 320)}`;
        if (doc.custom.some(t => t.kind === e.kind)) {
          rule(null, "custom-element", w, "README.md",
            "Review custom element against Primer.", {
              subject: `Custom element "${label}"`,
              problem: `"${label}" is a custom element outside the standard Primer preset library. Confirm it follows Primer conventions or acknowledge as an intentional pattern.`,
              actual: `Interactive:\n${plainTty || "(empty)"}\n\nNon-interactive (${e.stream}):\n${e.pipe || "(empty)"}`,
              expected: "Use a standard Primer preset where applicable, or verify hierarchy, color-independence, and non-interactive scriptability.",
              observed: rawSummary,
            });
        }
        if (e.kind === "empty" && active.some(other => other.kind === "table" && other.pipe.trim())) {
          rule(null, "empty-with-table", w, components + "empty-states",
            "Empty state appears alongside nonempty table output.", {
              subject: `Empty state & table in "${f.title}"`,
              problem: "This frame renders both an empty state message and populated table rows at the same time.",
              actual: `Empty state: ${plainTty.trim()}\n\nTable output:\n${output(f, "stdout").trim()}`,
              expected: "Show either table rows or the empty state message on a given frame, not both.",
              observed: output(f, "stdout").slice(0, 320),
            });
        }
        if (e.criterion && e.kind !== "empty") {
          rule(Boolean(e.tty || e.pipe), "placeholder-output", w, components + "syntax",
            "Element still needs a concrete output example.", {
              subject: `Output of "${label}"`,
              problem: `Element carries acceptance note "${e.criterion}" but has no modeled terminal or non-interactive output.`,
              actual: "(empty)",
              expected: `Concrete terminal and/or non-interactive output for: ${e.criterion}`,
              observed: rawSummary,
            });
        }
        if (["state", "success", "error"].includes(e.kind)) {
          const suggested = e.kind === "success" ? "✓ Changes saved" : e.kind === "error" ? "✗ Operation failed" : "Open";
          rule(!e.tty.trim() || /\p{L}/u.test(plainTty), "text-state", w, foundations + "iconography",
            "Name the state in text; do not rely on an icon or color alone.", {
              subject: `Interactive output of "${label}"`,
              problem: "State or feedback text contains no letters, relying only on color or a symbol.",
              actual: plainTty.trim() || "(empty)",
              expected: suggested,
              observed: rawSummary,
            });
        }
        if (["confirm", "input", "editor", "select", "multi"].includes(e.kind)) {
          const suggestion = suggestedFlag(e.kind);
          rule(/^--?[a-zA-Z][\w-]*(?:\s|$)/.test(e.flag), "prompt-flag", w, components + "prompts",
            "Document a flag that bypasses this prompt.", {
              subject: `Non-interactive flag for "${label}"`,
              problem: "Every interactive prompt must offer a CLI flag so scripts and agents can run non-interactively.",
              actual: e.flag || "(no flag configured)",
              expected: suggestion,
              observed: e.flag || "No flag supplied.",
            });
        }
        if (s.mode !== "pipe" && e.kind === "confirm") {
          const suggestedConfirm = /\(y\/n\)/i.test(plainTty)
            ? plainTty.replace(/\(y\/n\)/i, "(y/N)")
            : `${plainTty.trimEnd()} (y/N) `;
          rule(/\b(?:Y\/n|y\/N)\b/.test(plainTty), "confirm-default", w, components + "yesno",
            "Capitalize the default answer in the yes/no prompt.", {
              subject: `Interactive confirmation "${label}"`,
              problem: "Yes/No prompt does not indicate its default answer with a capital letter (`Y/n` or `y/N`).",
              actual: plainTty,
              expected: suggestedConfirm,
              observed: rawSummary,
            });
        }
        if (s.mode !== "pipe" && e.kind === "detail") {
          rule(/https?:\/\/\S+\s*$/.test(plainTty), "detail-url", w, components + "detail-views",
            "End the detail view with the item's URL.", {
              subject: `Interactive detail view "${label}"`,
              problem: "Detail view does not end with a GitHub URL for the displayed item.",
              actual: plainTty,
              expected: `${plainTty.trimEnd()}\nhttps://github.com/example.invalid/cli/issues/142\n`,
              observed: rawSummary,
            });
        }
        if (s.mode === "tty") continue;
        const ref = foundations + "scriptability";
        rule(!/[\x1b\x9b]/.test(e.pipe), "pipe-ansi", w, ref,
          "Remove terminal escape sequences from non-interactive output.", {
            subject: `Non-interactive ${e.stream} of "${label}"`,
            problem: "Non-interactive output contains ANSI escape sequences, which break downstream scripts and parsers.",
            actual: visibleControls(e.pipe),
            expected: stripAnsi(e.pipe),
            observed: rawSummary,
          });
        if (["header", "progress", "confirm", "input", "editor", "select", "multi"].includes(e.kind)) {
          rule(!e.pipe, "pipe-decoration", w, ref,
            "Keep interactive decoration out of non-interactive output.", {
              subject: `Non-interactive ${e.stream} of "${label}"`,
              problem: `Interactive ${e.kind} element emits text in non-interactive mode. Prompts, spinners, and decorative headers should be empty when piped.`,
              actual: e.pipe || "(empty)",
              expected: "(empty, 0 bytes)",
              observed: rawSummary,
            });
        }
        if (e.kind === "table") {
          const rows = e.pipe.trimEnd().split("\n").filter(Boolean);
          const ttyColumns = plainTty.split("\n")[0].trim().split(/\s{2,}|\t/);
          if (ttyColumns.length > 1 && ttyColumns.every(c => /^[A-Z][A-Z _-]*$/.test(c))) {
            rule(rows[0] !== ttyColumns.join("\t"), "table-no-header", w, ref,
              "Omit the terminal table header from non-interactive output.", {
                subject: `Non-interactive ${e.stream} of "${label}"`,
                problem: "Non-interactive table includes the uppercase column header row. Machine output should contain data rows only.",
                actual: e.pipe,
                expected: rows.slice(1).join("\n") + (rows.length > 1 ? "\n" : ""),
                observed: rawSummary,
              });
          }
          rule(rows.every(r => r.includes("\t")), "table-tabs", w, ref,
            "Use literal tab separators for machine-readable columns.", {
              subject: `Non-interactive ${e.stream} of "${label}"`,
              problem: "One or more non-interactive table rows do not use tab (`\\t`) separators, breaking tools like `cut` and `awk`.",
              actual: e.pipe,
              expected: rows.map(r => r.includes("\t") ? r : r.trim().split(/\s{2,}/).join("\t")).join("\n") + (rows.length ? "\n" : ""),
              observed: rawSummary,
            });
          rule(!rows.some(r => /(?:\.\.\.|…)(?:\t|$)/.test(r)), "table-no-truncation", w, ref,
            "Do not truncate machine-readable table cells.", {
              subject: `Non-interactive ${e.stream} of "${label}"`,
              problem: "Non-interactive table contains truncated cells ending in `...` or `…`. Scripts require full untruncated values.",
              actual: rows.filter(r => /(?:\.\.\.|…)(?:\t|$)/.test(r)).join("\n") || e.pipe,
              expected: "Emit full untruncated cell values in non-interactive output.",
              observed: rawSummary,
            });
          rule(!rows.some(r => /\b(?:seconds?|minutes?|hours?|days?) ago\b/i.test(r)), "table-exact-dates", w, ref,
            "Use exact timestamps, not relative dates, in non-interactive tables.", {
              subject: `Non-interactive ${e.stream} of "${label}"`,
              problem: "Non-interactive table contains human relative dates (e.g. 'about 1 day ago') instead of exact ISO-8601 timestamps.",
              actual: rows.filter(r => /\b(?:seconds?|minutes?|hours?|days?) ago\b/i.test(r)).join("\n") || e.pipe,
              expected: rows.map(r => r.replace(/\b(?:about\s+)?\d+\s+(?:seconds?|minutes?|hours?|days?) ago\b/gi, "2026-12-01T12:00:00Z")).join("\n") + (rows.length ? "\n" : ""),
              observed: rawSummary,
            });
        }
        if (e.kind === "error") {
          rule(e.stream === "stderr", "error-stderr", w, ref,
            "Route diagnostics to stderr, not stdout.", {
              subject: `Output stream of "${label}"`,
              problem: "Error diagnostic is configured on stdout, which pollutes structured/piped output.",
              actual: `stream: ${e.stream}\n${e.pipe || plainTty}`,
              expected: `stream: stderr\n${e.pipe || plainTty}`,
              observed: rawSummary,
            });
        }
      }
    }
  }
  const findings = checks.filter(c => c.status === "failed");
  const passed = checks.filter(c => c.status === "passed").length;
  const checked = passed + findings.length;
  const acknowledged = checks.filter(c => Boolean(c.acknowledged)).length;
  const unacknowledged = checks.filter(c => (c.status === "failed" || c.status === "review") && !c.acknowledged).length;
  return {
    score: checked ? Math.round(100 * passed / checked) : 100,
    passed, checked, findings, checks, manual: checks.length - checked,
    acknowledged, unacknowledged,
    custom: doc.custom.map(e => e.label),
    scope: "Checks Primer structure, streams, flags, and scriptability. Acknowledge intentional deviations or false positives to keep review clear.",
  };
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
