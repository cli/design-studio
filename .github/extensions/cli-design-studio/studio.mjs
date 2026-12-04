import { breakage, grade, holdMs, output, palette, presetElement, primer, terminalStyles } from "./model.mjs";
import { columnRuler, escape as e, spinner, terminalSVG } from "./terminal.mjs";
import { installDrag } from "./pointer-drag.mjs";
import { installMenus, instruments, zooms } from "./workbench.mjs";
import { installSpotlight } from "./spotlight.mjs";
import { evalHistoryBody, evalScreen, evalSettingsBody } from "./eval-view.mjs";
import { runLogViewer } from "./run-log-view.mjs";
import { installGraderHelp } from "./eval-help.mjs";
import { componentFields, draftOutput, editChoices, editPreconditions, editTable, preconditionSummary, preconditionsFields, readComponent, readPreconditions } from "./component-form.mjs";
import { updateCriteriaEditor } from "./criteria-editor.mjs";
import { editableProps } from "./components.mjs";
import { defaultPanes, panelGroup, panels, paneKeys, revealPane, togglePane } from "./panes.mjs";
import { installPaneControls } from "./pane-controls.mjs";

const $ = s => document.querySelector(s);
let state, report, trials, suites, evalSetup, historyRows = [], busy = false, dirty = false, editCount = 0, onDialogSubmit, playback;
let savedFields = "", typeEditing = false, temporaryHand = false, panning, panTimer, rendering = false;
let suspendedDraft, handledLog;
const guide = installSpotlight(op => guarded(() => tutorial(op)));
const retainGraderHelp = installGraderHelp();
const compactRail = matchMedia("(max-width:860px)");
const stackedInspector = matchMedia("(max-width:899px)");
const panes = installPaneControls({
  view: () => state?.view, compact: compactRail, stacked: stackedInspector,
  commit: patch => changePanes(patch), blocked: () => busy || !state || guide.active() || gestures.pending() || panning,
});
const bytes = new TextEncoder();
const doc = () => state.design, view = () => state.view;
const viewMode = () => ({ interactive: view().interactive !== false, stream: view().stream ?? "all" });
const scenario = () => doc().scenarios.find(s => s.id === view().scenario);
const step = () => scenario().steps.find(f => f.id === view().step);
const element = () => step().elements.find(el => el.id === view().element);
const version = () => ({ id: state.id, revision: state.revision });
const catalog = () => [...palette, ...doc().custom];
const template = k => catalog().find(t => t.kind === k);
const layerName = el => el.name || template(el.kind).label;
function updateReviewIndicator(targetDoc = doc()) {
  const dot = $("#review-dot");
  if (!dot || !targetDoc) return;
  const g = grade(targetDoc), b = breakage(targetDoc);
  const count = g.unacknowledged + (b.status === "at risk" ? b.changes.length : 0);
  dot.hidden = count === 0;
  dot.title = count ? `${count} unacknowledged review issue${count === 1 ? "" : "s"}` : "";
  dot.setAttribute("aria-label", dot.title || "No unacknowledged review issues");
}
const glyphs = new Map(Object.entries({
  header: "M3 4v8m6-8v8M3 8h6m3-3h2m-2 3h2m-2 3h2", table: "M2 3h12v10H2zM2 6.5h12M6 3v10",
  detail: "M2 3h4v10H2zM9 4h5M9 8h5M9 12h3", state: "M8 2l6 6-6 6-6-6zM7 8h2",
  text: "M2 3h12M2 7h9M2 11h11", empty: "M2 9l2-5h8l2 5v3H2zM2 9h4l1 1h2l1-1h4",
  confirm: "M2 2.5h12v9H8l-3.5 2v-2H2zM5 6.5l2 2 3-3", input: "M2 4l4 4-4 4m6-1h6",
  editor: "M2 4v9h9m-6-3 1-3 6-6 2 2-6 6z", select: "M2 4l3 3-3 3m6-6h6M8 8h4m-4 4h5",
  multi: "M2 3h4v4H2zM2 10h4v4H2zM9 5h5m-5 7h5", progress: "M2 8h3m2 0h3m2 0h2",
  success: "M2 8l4 4 8-8", error: "M8 2l6 11H2zM8 6v3m0 1.5v.3", help: "M6 3H4v3l-2 2 2 2v3h2m4-10h2v3l2 2-2 2v3h-2",
  play: "M4 2.5l9 5.5-9 5.5z", stop: "M3.5 3.5h9v9h-9z", history: "M2 7a6 6 0 1 1 1.5 5M1.5 3.5v4h4M8 4.5V8l2.5 1.5",
  layers: "M2 5l6-3 6 3-6 3zM2 8l6 3 6-3M2 11l6 3 6-3", package: "M2 5l6-3 6 3v7l-6 3-6-3zM2 5l6 3 6-3M8 8v7",
  move: "M3 2l9 6-4 1-2 4z", type: "M2 3h12M8 3v10m-3 0h6M2 3v2m12-2v2",
  hand: "M3 8l2 2V4a1 1 0 0 1 2 0v4-5a1 1 0 0 1 2 0v5-4a1 1 0 0 1 2 0v5-3a1 1 0 0 1 2 0v4c0 3-1 5-4 5H8c-2 0-3-2-4-3L2 9a1 1 0 0 1 1-1z",
  zoom: "M10 10l4 4M11 6.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0", fit: "M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4",
  eye: "M1 8s2.7-4.5 7-4.5S15 8 15 8s-2.7 4.5-7 4.5S1 8 1 8zM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  hidden: "M2 2l12 12M2 7l-1 1s2.7 4.5 7 4.5l2-.3M6 3.8l2-.3c4.3 0 7 4.5 7 4.5l-2 2",
  lock: "M4 7h8v7H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2", unlocked: "M4 7h8v7H4zM5.5 7V5a2.5 2.5 0 0 1 4.8-1",
  undo: "M6 2L2 6l4 4M2 6h7a4 4 0 0 1 0 8", redo: "M10 2l4 4-4 4m4-4H7a4 4 0 0 0 0 8",
  copy: "M3 3h7v8H3zM6 13h7V6", trash: "M2 4h12M6 4V2h4v2M4 6l1 8h6l1-8",
  plus: "M8 3v10M3 8h10", prev: "M11 3L5 8l6 5", next: "M5 3l6 5-6 5",
}));
const glyph = k => `<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${glyphs.get(k) ?? "M8 2l6 6-6 6-6-6z"}"/></svg>`;
const grip = '<span class="grip" aria-hidden="true"><svg viewBox="0 0 12 16" focusable="false"><path d="M4 3v10m4-10v10"/></svg></span>';
const summaryLine = text => text.replace(/\x1b\[[\d;]*m/g, "").split("\n").find(l => l.trim()) ?? "";
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const button = (act, label, attrs = "") => `<button type="button" data-act="${act}" ${attrs}>${label}</button>`;
const closePane = id => `<button type="button" class="pane-close" data-pane-close="${id}" aria-label="Hide ${panels[id].label}" title="Hide ${panels[id].label} (reopen from Window)">×</button>`;
const iconButton = (act, icon, title, attrs = "") => button(act, glyph(icon), `class="icon-button" title="${e(title)}" aria-label="${e(title)}" ${attrs}`);
const field = (name, label, value = "", opts = {}) => `<label>${label}${opts.choices
  ? `<select name="${name}">${opts.choices.map(([v, t]) => `<option value="${e(v)}"${v === value ? " selected" : ""}>${e(t)}</option>`).join("")}</select>`
  : opts.rows ? `<textarea name="${name}" rows="${opts.rows}" class="${opts.code ? "code" : ""}" spellcheck="${!opts.code}">\n${e(value)}</textarea>`
    : `<input name="${name}" value="${e(value)}" ${opts.type ? `type="${opts.type}"` : ""} ${opts.attrs ?? ""} class="${opts.code ? "code" : ""}">`}</label>`;
const opts = (...vals) => vals.map(v => [v, v]);
async function post(path, args) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-studio-request": "1" },
    body: JSON.stringify(args) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || `Studio returned HTTP ${res.status}.`), { status: res.status });
  return data;
}
const rpc = (name, args = {}) => post(`actions/${name}`, args);
function notice(text, reload = false) {
  $("#notice").hidden = !text;
  const action = reload ? button("reload", dirty ? "Discard edits and reload" : "Reload saved version") : "";
  const body = e(text) + action;
  if ($("#notice").innerHTML !== body) $("#notice").innerHTML = body;
}
async function guarded(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } catch (error) {
    if (!state) {
      $("#content").setAttribute("aria-busy", "false");
      $("#content").innerHTML = `<section class="empty"><h2>Could not open the library</h2><p>${e(error.message)}</p>${button("reload", "Try again")}</section>`;
    } else if (guide.active()) guide.error(error.message);
    else notice(error.message, !dirty || error.status === 409);
  } finally { busy = false; }
}
function ensureSaved() {
  if (dirty) throw new Error("Save or discard your property edits first.");
}
async function refresh(before = editCount) {
  const latest = await rpc("get_state");
  const tab = latest.view.tab;
  if (tab === "review") report = await rpc("get_report");
  if (tab === "scenarios") suites = await rpc("get_eval_suites").catch(() => []);
  if (tab === "evals") [suites, trials, evalSetup, latest.evalHistory] = await Promise.all([rpc("get_eval_suites"), rpc("get_evals", { standaloneOnly: true }), rpc("get_eval_setup", { includeModel:false }), rpc("get_history")]);
  if (tab === "editor" && latest.view.dock === "history") historyRows = await rpc("get_history");
  if (editCount !== before) { notice("Your new property edits have not been saved."); return; }
  if (state?.id !== latest.id || state?.view.element !== latest.view.element || latest.view.tool !== "type") typeEditing = false;
  state = latest; dirty = false; render();
  if (tab==="evals" && latest.logRequest && latest.logRequest.stamp!==handledLog) {
    handledLog=latest.logRequest.stamp; await openRunDetails(latest.logRequest.run,latest.logRequest);
  }
}
async function go(delta) { ensureSaved(); const before = editCount; await rpc("navigate", delta); await refresh(before); }
function focusInspector() { if (stackedInspector.matches && !guide.active()) $("#properties-title")?.focus(); }
async function inspectElement(id) {
  await go({ inspector: "element", element: id, dock: "properties", playing: false }); focusInspector();
}
async function change(action, args = {}, select) {
  const before = editCount;
  const result = await rpc(action, { ...version(), ...args });
  if (editCount !== before) {
    notice("A revision was saved while you were editing. Copy your latest edits before reloading.", true);
    return result;
  }
  dirty = false;
  if (select) await rpc("navigate", select(result));
  await refresh();
  return result;
}
const layer = (op, type, body, select) => change("edit_layer", { op, layer: type, ...body }, select);
function outline() {
  return doc().scenarios.map((s, i) => {
    const active = s.id === view().scenario;
    return `<button class="nav-item" data-grab data-scenario="${e(s.id)}" data-index="${i}" aria-current="${active}" title="${e(s.title)} · ${count(s.steps.length, "frame")}">
      ${glyph("layers")}<span class="name">${e(s.title)}</span>${grip}</button>`;
  }).join("");
}
function drawPalette() {
  const query = $("#filter").value.trim().toLowerCase();
  const group = (title, items) => {
    const filtered = items.filter(t => t.label.toLowerCase().includes(query));
    return filtered.length ? `<h3 class="tool-group">${title}</h3>` + filtered.map(t => `<button class="tool" data-kind="${e(t.kind)}"
      data-grab title="Drag or click to add ${e(t.label)}">${glyph(t.kind)}<span class="name">${e(t.label)}</span>${grip}</button>`).join("") : "";
  };
  const prompts = new Set(["confirm", "input", "editor", "select", "multi"]);
  const feedback = new Set(["progress", "success", "error", "help"]);
  $("#palette").innerHTML = group("Primer output", palette.filter(t => !prompts.has(t.kind) && !feedback.has(t.kind))) +
    group("Prompts", palette.filter(t => prompts.has(t.kind))) + group("Feedback and help", palette.filter(t => feedback.has(t.kind))) +
    group("Custom", doc().custom) || '<p class="empty-search">No matching elements. Try another name.</p>';
}
function stage() {
  const s = scenario(), f = step(), index = s.steps.indexOf(f);
  const vm = viewMode();
  const byteCount = stream => count(bytes.encode(output(f, stream, vm.interactive)).length, "byte");
  const preText = preconditionSummary(doc(), s);
  return `<section class="stage" aria-labelledby="frame-title"><div class="section-head viewbar"><div><p class="context">${e(s.title)} <span aria-hidden="true">/</span> Frame ${index + 1}</p><h2 id="frame-title" tabindex="-1">${e(f.title)}</h2></div>
    <div class="output-controls">
      <div class="switch stream-tabs" role="group" aria-label="Output stream">${[["all", "All"], ["stdout", "stdout"], ["stderr", "stderr"]].map(([m, label]) =>
        `<button type="button" data-stream="${m}" aria-pressed="${m === vm.stream}">${label}</button>`).join("")}</div>
      <div class="switch mode-radio" role="radiogroup" aria-label="Output mode">${[[true, "Interactive"], [false, "Non-interactive"]].map(([val, label]) =>
        `<button type="button" role="radio" data-interactive="${val}" aria-checked="${val === vm.interactive}">${label}</button>`).join("")}</div>
    </div></div>
    <figure class="proof" data-tool="${view().tool}"><div class="proof-scroll" data-drop="end" role="region" tabindex="0" aria-label="Terminal artboard, ${doc().width} columns">
      <div class="proof-sheet"><div class="artboard-name">${e(f.title)}</div>${view().rulers ? columnRuler(doc().width) : ""}<div class="terminal">${terminalSVG(doc(), s, f, vm, true)}</div></div></div>
      <div id="type-surface" hidden><label for="artboard-text">Edit <span id="type-channel"></span></label>
      <textarea id="artboard-text" class="code" rows="3" spellcheck="false"></textarea><div>${button("type-apply", "Apply text")}${button("type-cancel", "Cancel")}</div></div>
      <figcaption class="metadata"><span>${doc().width} columns</span><span>${vm.interactive ? "Interactive" : "Non-interactive"}</span><span><code>stdout</code> <span data-bytes="stdout">${byteCount("stdout")}</span></span><span><code>stderr</code> <span data-bytes="stderr">${byteCount("stderr")}</span></span>
      <button type="button" class="meta-preconditions" data-act="open-scenario-spec" title="Open full Scenario editor for criteria, side effects, and preconditions">${preText ? `Scenario spec: ${e(preText)}` : "Scenario spec"}</button>
      <span class="exit">${f.exit === null ? "Process running" : `Exit ${f.exit}`}</span></figcaption></figure>
    <div data-divider="timeline"></div><div class="sequence" id="timeline-pane"><div class="section-head"><div><h3><button type="button" class="pane-toggle" data-pane-toggle="timeline" aria-controls="timeline-frames">Scenario timeline</button></h3><small>${e(s.title)} · ${count(s.steps.length, "frame")}</small></div><div class="frame-buttons">
    ${iconButton("prev-frame", "prev", "Previous frame", index === 0 ? "disabled" : "")}${button("play", glyph(view().playing ? "stop" : "play") + (view().playing ? "Stop" : "Play"), `aria-label="${view().playing ? "Stop playback" : "Play scenario"}" aria-pressed="${view().playing}"`)}${iconButton("next-frame", "next", "Next frame", index === s.steps.length - 1 ? "disabled" : "")}
    ${button("frame-add", "+ Frame")}${closePane("timeline")}</div></div>
    <div class="strip" id="timeline-frames" role="group" aria-label="Frames in ${e(s.title)}">${s.steps.map((x, i) => {
      const sample = summaryLine(vm.interactive && vm.stream === "all" && x.send ? `$ ${x.send}` : output(x, vm.stream, vm.interactive));
      return `<button data-grab data-frame="${e(x.id)}" data-owner="${e(s.id)}" aria-current="${x.id === f.id}" title="${e(`${x.title} · ${sample.slice(0, 120)}`)}">
        <span class="frame-number">${i + 1}</span><span class="ticket-title">${e(x.title)}</span>${grip}
        <span class="mini-screen" aria-hidden="true">${terminalSVG(doc(), s, x, vm)}</span><span class="hold">${holdMs(x) / 1000}s</span></button>`;
    }).join("")}</div></div></section>`;
}
function layerStack() {
  const f = step();
  return `<section class="layer-stack" id="layers-pane" aria-labelledby="layers-title"><div class="section-head"><h2 id="layers-title"><button type="button" class="pane-toggle" data-pane-toggle="layersOpen" aria-controls="layers-body">Elements</button></h2><div class="pane-head-end"><span class="hint">${count(f.elements.length, "element")}</span>${closePane("layers")}</div></div>
    <div id="layers-body"><div class="layers" data-drop="end">${f.elements.map((x, i) => `<div class="layer-entry${x.hidden ? " off" : ""}">
      <button class="icon-button" data-eye="${e(x.id)}" aria-label="${x.hidden ? "Show" : "Hide"} ${e(layerName(x))}" title="${x.hidden ? "Show" : "Hide"} element" ${x.locked ? "disabled" : ""}>${glyph(x.hidden ? "hidden" : "eye")}</button>
      <button class="layer" data-element="${e(x.id)}" data-grab
      data-index="${i}" aria-current="${view().inspector === "element" && x.id === view().element}">
      ${glyph(x.kind)}<span class="name">${e(layerName(x))}</span>${grip}</button>
      <button class="icon-button lock" data-lock="${e(x.id)}" aria-label="${x.locked ? "Unlock" : "Lock"} ${e(layerName(x))}" title="${x.locked ? "Unlock" : "Lock"} element">${glyph(x.locked ? "lock" : "unlocked")}</button></div>`).join("") ||
      `<div class="empty">${glyph("layers")}<h3>This frame has no elements</h3><p>Add the first element of terminal output.</p>${button("browse-elements", "Choose an element")}</div>`}</div>
    ${f.elements.length ? '<div class="append-slot" data-drop="end">Drop to append</div>' : ""}
    <div class="layer-tools">${iconButton("add-text", "plus", "New text element")}${iconButton("duplicate", "copy", "Duplicate selection", can("duplicate") ? "" : "disabled")}
      ${iconButton("remove", "trash", "Remove selection", can("remove") ? "" : "disabled")}</div></div></section>`;
}
function properties() {
  const s = scenario(), f = step(), el = element(), type = view().inspector;
  let fields = "", context = "", actions = "";
  if (type === "design") {
    fields = field("title", "Design name", doc().title, { attrs: 'required maxlength="120"' }) + field("brief", "Feature brief", doc().brief, { rows: 3 }) +
      field("width", "Terminal columns", doc().width, { type: "number", attrs: 'min="32" max="160" required' }) +
      field("help", "Help available to the eval agent", doc().help, { rows: 4, code: true }) +
      `<details><summary>Shared CLI behavior</summary><p>Declare new commands or flag-triggered changes once. Existing commands share the same local repository. No API replies are required for supported resources.</p>${field("behaviorModel","Commands and starting state (JSON)",JSON.stringify(doc().behaviorModel??{version:1,commands:[],seed:{records:{}}},null,2),{rows:8,code:true})}</details>`;
  } else if (type === "scenario") {
    const preText = preconditionSummary(doc(), s);
    const criteriaLines = s.criteria.trim() ? s.criteria.trim().split("\n").length : 0;
    fields = `<div class="spec-link-card"><strong>Scenario expectations</strong>
      <p>Acceptance criteria (${criteriaLines ? count(criteriaLines, "line") : "none"}), blind agent task, side effects, and preconditions live in the dedicated <strong>Scenarios</strong> tab.</p>
      ${preText ? `<p class="small">Preconditions: ${e(preText)}</p>` : ""}
      <button type="button" class="accent" data-act="open-scenario-spec">Edit scenario spec →</button></div>` +
      field("title", "Scenario name", s.title, { attrs: 'required maxlength="160"' }) +
      field("mode", "Supported output", s.mode,
        { choices: [["both", "Interactive and non-interactive"], ["tty", "Interactive only"], ["pipe", "Non-interactive only"]] });
  } else if (type === "step") {
    fields = field("title", "Frame name", f.title, { attrs: 'required maxlength="160"' }) + field("send", "Command or input", f.send ?? "", { code: true, rows: 2 }) +
      `<label class="check"><input type="checkbox" name="enter"${f.send === "" ? " checked" : ""}> An empty input means press Enter</label>` +
      field("exit", "Exit code (blank while running)", f.exit ?? "", { type: "number", attrs: 'min="0" max="255"' }) +
      field("hold", "Timeline hold (seconds)", holdMs(f) / 1000, { type: "number", attrs: 'required min=".25" max="30" step=".25"' }) +
      (s.steps.indexOf(f) === 0 || s.steps[s.steps.indexOf(f)-1].exit !== null ? field("routeFlags", "Flags under test (optional)", (f.routeFlags ?? []).join(" "), { code: true, attrs: 'placeholder="--state|-s"' }) +
        (s.behavior==="world" && !s.outcome ? `<label class="check"><input type="checkbox" name="noRequests"${f.noRequests?" checked":""}> This command must not make any API requests</label>`:"") : "");
  } else {
    const t = template(el.kind), props = editableProps(el);
    context = t.ref ? `<a target="_blank" rel="noreferrer" href="${primer + t.ref}">Primer: ${e(t.label)}</a>` : "Custom element · not covered by Primer";
    fields = field("name", "Element name", el.name || "", { attrs: `maxlength="120" placeholder="${e(t.label)}"` }) +
      (el.criterion ? `<p>${e(el.criterion)}</p>` : "") + (props ? componentFields(el.kind, props) :
        field("tty", "Interactive terminal text", el.tty, { code: true, rows: 4 }) +
        field("pipe", "Non-interactive output text", el.pipe, { code: true, rows: 4 }) + field("stream", "Output stream", el.stream, { choices: opts("stdout", "stderr") })) +
      field("style", "Terminal style", el.style || "auto", { choices: opts(...terminalStyles) }) +
      (el.flag || !props || ["input","confirm","editor","select","multi"].includes(el.kind) ? field("flag", "Non-interactive flag alternative", el.flag, { code: true }) : "");
  }
  if (type !== "design") {
    const list = type === "scenario" ? doc().scenarios : type === "step" ? s.steps : f.elements;
    const i = list.indexOf(type === "scenario" ? s : type === "step" ? f : el);
    actions = `<div class="frame-buttons">${button("up", "Move up", !i || !can("up") ? "disabled" : "")}
      ${button("down", "Move down", i + 1 === list.length || !can("down") ? "disabled" : "")}</div>`;
  }
  return `<section class="inspector" aria-labelledby="properties-title"><div class="section-head"><h2 id="properties-title" tabindex="-1">Properties</h2>
    <a class="back-preview" href="#frame-title">Back to preview</a></div>
    <label class="sr" for="inspect">Inspect target</label><select id="inspect">${[["design", "Design"], ["scenario", "Scenario"], ["step", "Frame"],
      ...(el ? [["element", template(el.kind).label]] : [])].map(([v, label]) => `<option value="${v}" ${v === type ? "selected" : ""}>${e(label)}</option>`).join("")}</select>
    <form class="fields" id="property-form">${context ? `<p class="small">${context}</p>` : ""}
      ${type === "element" && el.locked ? `<p>Locked element. ${button("lock", "Unlock to edit")}</p>` : ""}
      <fieldset ${type === "element" && el.locked ? "disabled" : ""}>${fields}</fieldset>
      <p class="small save-state" id="save-state" role="status">No unsaved changes</p>
      <div class="actions"><button type="submit" class="primary" disabled>Save changes</button>${button("discard", "Discard", "disabled")}</div></form>
    ${actions ? `<hr>${actions}` : ""}</section>`;
}
function latestScenarioEval(scenarioId) {
  const matching = (suites ?? []).filter(su => su.revision === state.revision && su.method === "harness");
  for (const su of matching) {
    const row = su.rows?.find(r => r.scenario === scenarioId);
    if (row) return row;
  }
}
const evalStatusText = { passed: "Pass", failed: "Fail", running: "Running", queued: "Queued", blocked: "Blocked", cancelled: "Stopped", unconfirmed: "Unconfirmed" };
function scenariosTab() {
  const s = scenario(), all = doc().scenarios, idx = all.indexOf(s);
  const modeLabels = { both: "Interactive and non-interactive", tty: "Interactive only", pipe: "Non-interactive only" };
  const row = latestScenarioEval(s.id);
  const unit = row?.units?.[0];
  const graders = unit?.graders ?? [];
  const graderSummary = graders.length ? ` (${graders.filter(g => g.passed).length}/${graders.length} graders)` : "";
  const vm = viewMode();
  return `<div class="spec-workspace">
    <aside class="spec-sidebar" aria-label="Scenarios">
      <div class="spec-sidebar-head"><h2>Scenarios (${all.length})</h2>${button("scenario-add", "+ Add")}</div>
      <div class="spec-scenario-list">${all.map(item => {
        const pre = preconditionSummary(doc(), item);
        const evalRow = latestScenarioEval(item.id);
        return `<button type="button" class="spec-sc-card" data-spec-scenario="${e(item.id)}" aria-current="${item.id === s.id}">
          <span class="spec-sc-title"><strong>${e(item.title)}</strong>${evalRow ? `<span class="spec-pill" data-grade="${e(evalRow.status)}">${e(evalStatusText[evalRow.status] ?? evalRow.status)}</span>` : ""}</span>
          <span class="spec-sc-meta">${count(item.steps.length, "frame")}${pre ? ` · ${e(pre)}` : ""}</span>
        </button>`;
      }).join("")}<button type="button" class="spec-sc-add" data-act="scenario-add">+ New scenario</button></div>
    </aside>
    <form class="spec-main fields" id="property-form" data-scenario-workbench>
      <div class="spec-topbar">
        <div class="spec-topbar-row1">
          <div class="spec-title-wrap">
            <p class="spec-eyebrow">Scenario ${idx + 1} of ${all.length} · ${e(modeLabels[s.mode] ?? s.mode)}</p>
            <input class="spec-title-input" name="title" value="${e(s.title)}" required maxlength="160" aria-label="Scenario name">
          </div>
          <div class="spec-topbar-right">
            <div class="spec-topbar-actions">
              <button type="button" class="accent" data-act="open-visual">Open in Visual editor →</button>
              <button type="button" data-eval-one="${e(s.id)}">Run eval</button>
              ${button("discard", "Discard", "disabled")}
              <button type="submit" class="primary" disabled>Save changes</button>
            </div>
            <p class="small save-state" id="save-state" role="status">No unsaved changes</p>
          </div>
        </div>
        <div class="spec-meta-row">
          <label>Output support <select name="mode">${[["both", "Interactive and non-interactive"], ["tty", "Interactive only"], ["pipe", "Non-interactive only"]].map(([v, t]) => `<option value="${v}"${v === s.mode ? " selected" : ""}>${t}</option>`).join("")}</select></label>
          ${s.mode === "both" ? `<label>Eval output <select name="evalOutput">${[["auto", "Default"], ["tty", "Interactive"], ["pipe", "Non-interactive"]].map(([v, t]) => `<option value="${v}"${v === (s.evalOutput ?? "auto") ? " selected" : ""}>${t}</option>`).join("")}</select></label>` : ""}
          <label>Eval behavior <select name="behavior">${[["screens", "Recorded screens"], ["world", "Shared local repository"], ["issue-list", "List fixture issues"], ["issue-count", "Count fixture issues"]].map(([v, t]) => `<option value="${v}"${v === (s.behavior ?? "screens") ? " selected" : ""}>${t}</option>`).join("")}</select></label>
          ${row ? `<span class="spec-pill" data-grade="${e(row.status)}">Latest eval: ${e(row.status === "passed" ? "Passed" : row.status === "failed" ? "Failed" : row.status)}${e(graderSummary)}</span>` : ""}
        </div>
      </div>
      <div class="spec-body">
        <div class="spec-grid-2">
          <section class="spec-card">
            <div class="spec-card-head"><h3>Acceptance criteria <span class="spec-pill">Gherkin</span></h3><span class="hint">Human &amp; grader contract</span></div>
            <label class="spec-field"><span class="sr">Acceptance criteria</span><textarea name="criteria" rows="9" class="code" spellcheck="false" placeholder="Given ...\nWhen I run \`gh ...\`\nThen ...">\n${e(s.criteria)}</textarea></label>
          </section>
          <div class="spec-stack">
            <section class="spec-card">
              <div class="spec-card-head"><h3>Blind agent task</h3><span class="spec-pill signal">Shown to eval agent</span></div>
              <label class="spec-field"><span class="sr">Blind agent task</span><textarea name="task" rows="3" placeholder="Describe the user goal without naming the exact command or flags.">\n${e(s.task)}</textarea></label>
            </section>
            <section class="spec-card">
              <div class="spec-card-head"><h3>Expected side effects</h3><span class="spec-pill">Grader rubric only</span></div>
              <label class="spec-field"><span class="sr">Expected side effects</span><textarea name="effects" rows="3" placeholder="Describe repository mutations or confirm read-only behavior.">\n${e(s.effects)}</textarea></label>
            </section>
          </div>
        </div>
        ${preconditionsFields(doc(), s, true)}
        <details class="spec-card spec-grading-card"${s.behavior && s.behavior !== "screens" ? " open" : ""}>
          <summary><strong>Eval grading contract</strong> <span class="hint">Optional mutation assertions or legacy issue fixture rows</span></summary>
          ${s.behavior === "world"
            ? field("outcome", "Mutation to grade (optional JSON)", s.outcome ? JSON.stringify(s.outcome, null, 2) : "", { rows: 5, code: true })
            : field("issues", "Legacy fixture issues: number, title and state (JSON)", JSON.stringify(s.issues ?? [], null, 2), { rows: 5, code: true })}
        </details>
        <section class="spec-card">
          <div class="spec-card-head"><h3>Modeled screens &amp; timeline (${count(s.steps.length, "frame")})</h3><button type="button" class="accent" data-act="open-visual">Edit screens in Visual editor →</button></div>
          <div class="spec-frames-strip">${s.steps.map((x, i) => `<button type="button" class="spec-frame-card" data-open-frame="${e(x.id)}" title="Open ${e(x.title)} in Visual editor">
            <span class="spec-frame-head"><span class="frame-number">${i + 1}</span><span class="ticket-title">${e(x.title)}</span></span>
            <span class="mini-screen" aria-hidden="true">${terminalSVG(doc(), s, x, vm)}</span>
            <span class="spec-frame-foot"><code>${e(x.send === null ? "(no input)" : x.send === "" ? "Enter" : x.send.slice(0, 40))}</code><span>${x.exit === null ? "Running" : `Exit ${x.exit}`}</span></span>
          </button>`).join("")}</div>
        </section>
        <div class="spec-foot-actions">
          ${button("up", "Move scenario up", idx === 0 ? "disabled" : "")}
          ${button("down", "Move scenario down", idx + 1 === all.length ? "disabled" : "")}
          ${button("duplicate", "Duplicate scenario")}
          ${button("remove", "Remove scenario", all.length <= 1 ? "disabled" : "")}
        </div>
      </div>
    </form>
  </div>`;
}
function dock() {
  const h = view().dock === "history";
  return `<aside class="right-dock" id="right-dock" aria-label="Elements and document panels">${layerStack()}<div data-divider="layers"></div><div class="document-pane" id="inspector-pane"><div class="dock-tabs">
    <button type="button" class="pane-toggle" data-pane-toggle="inspectorOpen" aria-controls="dock-body"><span class="folded-tab">${h ? "History" : "Properties"}</span></button>
    ${button("show-properties", "Properties", `aria-pressed="${!h}"`)}${button("show-history", "History", `aria-pressed="${h}"`)}${closePane("inspector")}</div>
    <div id="dock-body">${h ? `<section class="history-panel"><h2>History</h2><p class="hint">Restore any state as a new revision.</p>
      ${historyRows.map(r => `<button data-restore="${r.revision}" ${r.revision === state.revision ? "disabled" : ""}>
      ${glyph("history")}<span>${e(r.label)}</span><small>r${r.revision}</small></button>`).join("")}
      ${historyRows.at(-1)?.revision > 1 ? button("older-history", "Earlier revisions") : ""}</section>` : properties()}</div></div></aside>`;
}
const dispositionLabels = {
  deviation: "Intentional Primer deviation",
  "false-positive": "Grading false positive",
  acknowledged: "Reviewed and accepted",
};
const inlineCode = text => String(text).split(/(`[^`\n]+`)/).map(s =>
  s.length > 2 && s.startsWith("`") && s.endsWith("`") ? `<code>${e(s.slice(1, -1))}</code>` : e(s)).join("");
function reviewCard(x) {
  const ack = x.acknowledged;
  const badge = ack ? "Acknowledged" : x.status === "failed" ? "Failed" : x.status === "review" ? "Needs review" : "Passed";
  const badgeKind = ack ? "acknowledged" : x.status;
  const showDiff = x.status !== "passed" && (x.actual || x.expected);
  return `<article class="review-card" data-review-status="${badgeKind}">
    <div class="review-card-head">
      <span class="review-badge" data-check-status="${badgeKind}">${badge}</span>
      <div class="review-card-title"><strong>${inlineCode(x.message)}</strong><span class="review-where">${e(x.where)}</span></div>
    </div>
    <p class="review-subject"><strong>Graded:</strong> ${e(x.subject)}</p>
    <p class="review-problem">${inlineCode(x.problem)}</p>
    ${showDiff ? `<div class="review-diff">
      <div class="diff-actual"><h4>Actual output</h4><pre>${e(x.actual || "(empty)")}</pre></div>
      <div class="diff-expected"><h4>Expected (Primer)</h4><pre>${e(x.expected || "(see Primer rule)")}</pre></div>
    </div>` : `<pre class="review-observed">${e(x.actual || x.observed)}</pre>`}
    ${ack ? `<p class="review-ack-note"><strong>${e(dispositionLabels[ack.status] ?? ack.status)}</strong>${ack.note ? `: ${e(ack.note)}` : ""}</p>` : ""}
    <div class="review-actions">
      <button type="button" data-rule="${x.i}">Locate in editor</button>
      ${x.status !== "passed" ? (ack
        ? `<button type="button" class="plain" data-unack="${x.i}">Reopen</button>`
        : `<button type="button" data-ack="${x.i}">Acknowledge…</button>`) : ""}
      <a target="_blank" rel="noreferrer" href="${e(x.ref)}">Primer rule</a>
    </div>
  </article>`;
}
function reviewTab() {
  const p = report?.primer ?? grade(doc()), b = report?.breakage ?? breakage(doc());
  const status = { unassessed: "No baseline", "at risk": "Changes to review", unchanged: "No changes", additions: "New frames" }[b.status] ?? b.status;
  const indexed = p.checks.map((x, i) => ({ ...x, i }));
  const openFailed = indexed.filter(x => x.status === "failed" && !x.acknowledged);
  const openReview = indexed.filter(x => x.status === "review" && !x.acknowledged);
  const acked = indexed.filter(x => Boolean(x.acknowledged));
  const passed = indexed.filter(x => x.status === "passed");
  return `<div class="stack"><section class="group">
    <header><h2>Primer review</h2><strong class="review-state">${p.unacknowledged ? `${p.unacknowledged} need attention` : "All clear"}</strong></header>
    <p>${p.findings.length} failed · ${p.manual} need review · ${p.acknowledged} acknowledged · ${p.passed} passed</p>
    ${openFailed.length ? `<details class="check-group" open><summary><span data-check-status="failed">× Failed</span> (${openFailed.length})</summary><div class="review-list">${openFailed.map(reviewCard).join("")}</div></details>` : ""}
    ${openReview.length ? `<details class="check-group" open><summary><span data-check-status="review">! Needs review</span> (${openReview.length})</summary><div class="review-list">${openReview.map(reviewCard).join("")}</div></details>` : ""}
    ${!openFailed.length && !openReview.length ? '<p class="review-clear">No unacknowledged Primer issues on this revision.</p>' : ""}
    ${acked.length ? `<details class="check-group"><summary><span data-check-status="acknowledged">Acknowledged</span> (${acked.length})</summary><div class="review-list">${acked.map(reviewCard).join("")}</div></details>` : ""}
    ${passed.length ? `<details class="check-group"><summary><span data-check-status="passed">✓ Passed</span> (${passed.length})</summary>${passed.map(x => `<details class="rule-detail"><summary>${e(x.message)} <span class="hint">· ${e(x.where)}</span></summary><p class="hint">Graded: ${e(x.subject)}</p><pre>${e(x.actual || x.observed)}</pre>
      <a target="_blank" rel="noreferrer" href="${e(x.ref)}">Primer rule</a> <button type="button" data-rule="${x.i}">Locate in editor</button></details>`).join("")}</details>` : ""}
  </section>
    ${!b.source ? `<section class="group"><h2>Compatibility with existing scripts</h2><p>No baseline to compare. Save known-good output to check future changes to stdout, stderr, or exit codes.</p>${button("baseline", "Set baseline…")}</section>` :
    `<section class="group"><header><h2>Compatibility with existing scripts</h2><strong class="review-state">${e(status)}</strong></header>
    ${b.source ? `<p>Compared with <strong>${e(b.source)}</strong>.</p>` : ""}<p>${e(b.message)}</p>
    ${b.changes.map((c, i) => `<details class="finding"><summary>${e(c.where)} · ${e(c.field)}</summary><p>${e(c.reason)}</p>
      <div class="contract-diff"><div><h3>Before</h3><pre>${e(JSON.stringify(c.before, null, 2))}</pre></div><div><h3>After</h3><pre>${e(JSON.stringify(c.after, null, 2))}</pre></div></div>
      ${c.target ? `<button data-change="${i}">Locate in editor</button>` : ""}</details>`).join("")}
    <div class="actions">${button("baseline", "Replace baseline…")}</div></section>`}</div>`;
}
const formats = [["json", "Editable design", "Reopen this revision in another studio."], ["feature", "Gherkin criteria", "Feature and scenarios as a .feature file."],
  ["svg", "Frame snapshot", "Scalable terminal artwork for the selected frame and stream."], ["png", "PNG snapshot", "Raster artwork using local Chrome or Chromium."],
  ["mp4", "Scenario video", "Only the selected scenario, using each frame’s hold time."], ["html", "Standalone review", "Includes the entire editable source, not just the rendered frames."]];
function exportTab() {
  const vm = viewMode();
  return `<div class="stack"><section class="handoff"><div>${glyph("package")}<h2>Implementation handoff</h2>
    <p>The ZIP, JSON and HTML include hidden elements, baselines and fixture file contents. For a visual-only handoff, export a frame snapshot or scenario video.</p>
    <button class="primary" data-export="zip">Export ZIP</button></div><div><h2>Issue artifact</h2>
    <p>Preview a copy on an issue. Later saves update the same artifact.</p>${button("issue", "Save to issue…")}</div></section>
    <section class="group"><h2>Individual files</h2><label>Scenario <select id="export-scenario">${doc().scenarios.map(s => `<option value="${e(s.id)}"${s === scenario() ? " selected" : ""}>${e(s.title)}</option>`).join("")}</select></label><p class="hint">${e(step().title)} · ${vm.interactive ? "Interactive" : "Non-interactive"} · ${vm.stream === "all" ? "All streams" : vm.stream} · revision ${state.revision}</p>
    ${formats.map(([k, title, detail]) => `<div class="export-row"><div><h3>${title}</h3><p class="hint">${detail}</p></div>
      <button data-export="${k}">Export ${k.toUpperCase()}</button></div>`).join("")}</section></div>`;
}
function fieldValues(form) {
  const values = [...new FormData(form)].filter(([k]) => !k.startsWith("choice-") && !k.startsWith("prop-") && !k.startsWith("pre-"));
  const structured = form.querySelector("[data-component]");
  if (structured) values.push(["props", JSON.stringify(readComponent(structured))]);
  const pre = form.querySelector("[data-preconditions]");
  if (pre && pre.dataset.override === "true") {
    try {
      const parsed = readPreconditions(pre);
      values.push(["seed", parsed === null ? "" : JSON.stringify(parsed)]);
    } catch {
      values.push(["seed", "__invalid__"]);
    }
  }
  return values;
}
function fieldsStamp(form) { return JSON.stringify(fieldValues(form)); }
function propertyState(form) {
  updateCriteriaEditor(form.elements.namedItem("criteria"));
  dirty = fieldsStamp(form) !== savedFields;
  form.querySelector("[type=submit]").disabled = !dirty;
  form.querySelector("[data-act=discard]").disabled = !dirty;
  const status = dirty ? "Unsaved edits" : "No unsaved changes";
  if ($("#save-state").textContent !== status) $("#save-state").textContent = status;
  form.classList.toggle("modified", dirty);
  $("#title").classList.toggle("unsaved", dirty);
}
function restorePoint() {
  const active = document.activeElement, area = active.closest("#content,#outline,#palette");
  if (!area || active === area) return;
  if (active.matches("details[data-disclosure] > summary")) return `[data-disclosure="${CSS.escape(active.parentElement.dataset.disclosure)}"] > summary`;
  const key = ["data-divider", "data-pane-toggle", "data-frame", "data-scenario", "data-spec-scenario", "data-open-frame", "data-kind", "data-element", "data-mode", "data-stream", "data-interactive", "data-ack", "data-unack", "data-act", "data-export", "data-eval-one", "data-eval-edit", "data-eval-details", "name", "id"]
    .find(k => active.hasAttribute(k));
  if (key) return `#${area.id} [${key}="${CSS.escape(active.getAttribute(key))}"]`;
  if (active.matches("#property-form [type=submit]")) return view().tab === "scenarios" ? "#property-form [name=title]" : "#properties-title";
}
function railOpen(id) { return view()[id + "Open"] ?? !compactRail.matches; }
function can(action) {
  if (!state) return false;
  if (action === "toggle-panels") return !["evals", "scenarios"].includes(view().tab);
  if (action.startsWith("panel-")) return true;
  if (action === "tutorial" || action === "reset-panes" || action === "timeline") return true;
  if (action === "save") return dirty;
  if (dirty) return false;
  if (action === "undo" || action === "redo") return Boolean(state.history[action]);
  const type = view().tab === "scenarios" ? "scenario" : view().inspector, el = element(), editing = view().tab === "editor";
  if (["visibility", "rename-layer", "lock"].includes(action)) return editing && type === "element" && el && (action === "lock" || !el.locked);
  if (action === "copy-layer") return editing && type === "element" && Boolean(el);
  if (action === "paste-layer") return editing && Boolean(state.clipboard);
  if (["duplicate", "up", "down", "remove"].includes(action)) {
    if (!editing && view().tab !== "scenarios" || type === "design") return false;
    const { node, list } = layerContext();
    if (action === "duplicate") return true;
    if (node.locked) return false;
    if (action === "up") return list.indexOf(node) > 0;
    if (action === "down") return list.indexOf(node) < list.length - 1;
    return type === "element" || list.length > 1;
  }
  return true;
}
function toolChrome() {
  const v = view();
  $("#instruments").innerHTML = instruments.map(([id, name, key, tip]) =>
    `<button type="button" data-instrument="${id}" aria-pressed="${v.tab === "editor" && v.tool === id}" aria-label="${name} tool (${key})" title="${name} (${key}): ${tip}">${glyph(id)}</button>`).join("") +
    `<div class="rail-divider"></div>${iconButton("browse-elements", "layers", "Browse elements")}${iconButton("show-history", "history", "Show edit history")}`;
  const [, name, , tip] = instruments.find(([id]) => id === v.tool);
  $("#options").innerHTML = `<span class="tool-identity">${glyph(v.tool)}<strong>${name}</strong></span><span class="tool-hint">${tip}</span>
    <div class="option-group zoom-group">${iconButton("zoom-out", "zoom", "Zoom out", 'data-sign="minus"')}
    <label class="sr" for="scale">Artboard zoom</label><select id="scale">${[...zooms, "fit"].map(z => `<option value="${z}" ${v.zoom === z ? "selected" : ""}>${z === "fit" ? "Fit artboard" : z + "%"}</option>`).join("")}</select>
    ${iconButton("zoom-in", "plus", "Zoom in")}${iconButton("fit", "fit", "Fit artboard")}</div>
    <div class="option-group edit-options">${iconButton("undo", "undo", "Undo last edit", can("undo") ? "" : "disabled")}${iconButton("redo", "redo", "Redo last edit", can("redo") ? "" : "disabled")}</div>${closePane("options")}`;
}
function applyZoom() {
  const scroll = $(".proof-scroll"), sheet = $(".proof-sheet"); if (!scroll || !sheet) return;
  const svg = sheet.querySelector(".terminal svg"), css = getComputedStyle(scroll);
  const available = Math.max(50, scroll.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
  const height = Math.max(50, scroll.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom));
  const fit = Math.min(available / svg.viewBox.baseVal.width, height / (svg.viewBox.baseVal.height + (view().rulers ? 48 : 24)), 1.5);
  sheet.style.zoom = view().zoom === "fit" ? fit : Number(view().zoom) / 100;
}
const resizeProof = new ResizeObserver(applyZoom);
function highlightSelection(box) {
  for (const zone of box.querySelectorAll("[data-zone]")) zone.classList.toggle("selection-box", view().inspector === "element" && zone.dataset.zone === view().element);
}
document.addEventListener("pointerover", ev => {
  const hit = ev.target.closest("[data-hit],[data-zone],.layer[data-element]"), id = hit?.dataset.hit ?? hit?.dataset.zone ?? hit?.dataset.element;
  for (const zone of document.querySelectorAll(".terminal [data-zone]")) zone.classList.toggle("hover-box", zone.dataset.zone === id);
});
function framePreview(frame = step()) {
  const box = $(".terminal"); if (!box) return;
  box.innerHTML = terminalSVG(doc(), scenario(), frame, viewMode(), true);
  highlightSelection(box);
  applyZoom();
}
function previewDraft(form) {
  if (!form) return;
  const draftDoc = structuredClone(doc());
  const draftScenario = draftDoc.scenarios.find(s => s.id === view().scenario);
  const draftStep = draftScenario?.steps.find(n => n.id === view().step);
  const values = Object.fromEntries(new FormData(form));
  const targetType = view().tab === "scenarios" ? "scenario" : view().inspector;
  if (targetType === "scenario" && draftScenario) {
    for (const k of ["title", "mode", "criteria", "task", "effects"]) if (k in values) draftScenario[k] = values[k];
  } else if (targetType === "step" && draftStep) {
    if ("title" in values) draftStep.title = values.title;
    if ("send" in values) draftStep.send = values.send === "" && !values.enter ? null : values.send;
    if ("exit" in values) draftStep.exit = values.exit === "" ? null : Number(values.exit);
  } else if (targetType === "element" && draftStep) {
    const el = draftStep.elements.find(n => n.id === view().element);
    if (!el || el.locked) return;
    for (const k of ["tty", "pipe", "stream", "style", "flag", "name"]) if (k in values) el[k] = values[k];
    const component = form.querySelector("[data-component]");
    if (component) { const result = draftOutput(component); if (!result) return; Object.assign(el, result); }
    framePreview(draftStep);
    const vm = viewMode();
    for (const k of ["stdout", "stderr"]) {
      const counter = $(`[data-bytes="${k}"]`); if (counter) counter.textContent = count(bytes.encode(output(draftStep, k, vm.interactive)).length, "byte");
    }
  }
  updateReviewIndicator(draftDoc);
}
function render() {
  const restore = restorePoint();
  const limit = $("#eval-concurrency"), draftLimit = limit && limit.value !== limit.defaultValue ? limit.value : undefined;
  const restoreGraderHelp = retainGraderHelp();
  const expanded = [...document.querySelectorAll(".eval-workspace details[open]")].map(d => d.dataset.disclosure);
  rendering = true; clearTimeout(panTimer); resizeProof.disconnect();
  $("#title").textContent = doc().title;
  $("#title").classList.remove("unsaved");
  document.body.dataset.view = view().tab;
  $("#design-scope").textContent = `${count(doc().scenarios.length, "scenario")} · ${count(doc().scenarios.reduce((n, s) => n + s.steps.length, 0), "frame")}`;
  $("#revision").innerHTML = `${glyph("history")}Revision ${state.revision}`;
  $("#library").innerHTML = state.library.map(d => `<option value="${e(d.id)}" ${d.id === state.id ? "selected" : ""}>${e(d.title)}</option>`).join("");
  $("#outline").innerHTML = outline();
  if (view().filter !== undefined) $("#filter").value = view().filter;
  for (const id of ["board", "toolbox"]) $("#" + id).open = railOpen(id);
  drawPalette(); toolChrome(); updateReviewIndicator();
  document.querySelectorAll("[data-tab]").forEach(b => b.setAttribute("aria-current", String(b.dataset.tab === view().tab)));
  $("#content").innerHTML = view().tab === "editor" ? `<div class="editor">${stage()}<div data-divider="dock"></div>${dock()}</div>`
    : view().tab === "scenarios" ? scenariosTab()
    : view().tab === "review" ? reviewTab() : view().tab === "evals" ? evalScreen(state, suites, trials, evalSetup) : exportTab();
  for (const id of expanded) { const item = $(`[data-disclosure="${CSS.escape(id)}"]`); if (item) item.open = true; }
  if (draftLimit !== undefined && $("#eval-concurrency")) $("#eval-concurrency").value = draftLimit;
  $("#content").setAttribute("aria-busy", "false");
  const form = $("#property-form");
  if (form) {
    updateCriteriaEditor(form.elements.namedItem("criteria"));
    savedFields = fieldsStamp(form);
  }
  panes.sync();
  if (view().tab === "editor") {
    const scroll = $(".proof-scroll");
    applyZoom(); resizeProof.observe(scroll); scroll.scrollTo(view().panX, view().panY);
    highlightSelection(scroll.querySelector(".terminal"));
    const strip = $(".strip"), ticket = strip?.querySelector("[aria-current=true]");
    if (ticket) strip.scrollLeft = Math.max(0, ticket.offsetLeft + ticket.offsetWidth - strip.clientWidth);
  }
  rendering = false;
  if (restore) {
    const next = $(restore);
    (next?.disabled ? $("#properties-title") : next)?.focus({ preventScroll: true });
  }
  restoreGraderHelp?.();
  if (state.tutorial.step === "write" || typeEditing && view().tab === "editor" && view().tool === "type") showType(false);
  guide.update(state.tutorial);
  clearTimeout(playback);
  if (view().playing) playback = setTimeout(() => guarded(async () => {
    const all = scenario().steps, next = all[all.indexOf(step()) + 1];
    if (dirty || $("#dialog").open || !next) { await rpc("navigate", { playing: false }); if (!dirty) await refresh(); return; }
    await go({ step: next.id, inspector: "step" });
  }), holdMs(step()));
}
let updateRunLog;
function formDialog(title, body, submit, callback, infoOnly = false) {
  updateRunLog = undefined;
  $("#dialog").classList.remove("run-log-dialog", "info-dialog");
  if (infoOnly) $("#dialog").classList.add("info-dialog");
  $("#dialog .dialog-head button").setAttribute("aria-label","Close dialog");
  $("#dialog-title").textContent = title; $("#dialog-body").innerHTML = `<div class="fields">${body}</div>`;
  $("#dialog-error").hidden = true; $("#dialog-submit").textContent = submit; onDialogSubmit = callback;
  if (!$("#dialog").open) $("#dialog").showModal();
}
function openEvalHistory() {
  formDialog("Run history", evalHistoryBody(suites ?? [], trials ?? []), "Close", () => {}, true);
}
function openEvalSettings() {
  formDialog("Eval settings", evalSettingsBody(state, evalSetup), "Done", () => {}, true);
}
async function openRunDetails(id, options) {
  formDialog("Run details", '<div id="run-log-view"></div>', "Close details", () => {});
  dialog.classList.add("run-log-dialog");
  $("#dialog .dialog-head button").setAttribute("aria-label","Close details");
  updateRunLog = runLogViewer($("#run-log-view"), () => rpc("get_eval_log",{run:id,structured:true}),
    () => rpc("get_eval_result",{run:id}), () => rpc("get_eval_scenario",{run:id}), doc().title, options);
  await updateRunLog();
}
const dialog = $("#dialog");
function clearSecretInputs() {
  for (const n of dialog.querySelectorAll('input[type="password"]')) n.value = "";
}
dialog.addEventListener("close", clearSecretInputs);
const password = (key, label, required) => field(key, label, "", {
  type: "password", attrs: `autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="2048" ${required ? "required" : ""}`,
});
function accountFields({ modelSupplied, modelSource } = evalSetup.access) {
  return field("modelSource", "Model account", modelSupplied ? "keep" : "gh", { choices: [
    ...(modelSupplied ? [["keep", modelSource === "gh" ? "Current GitHub CLI login" : "Current model token"]] : []),
    ["gh", "Use my GitHub CLI login"], ["token", "Use a separate model token"],
  ] }) + `<div id="separate-token" hidden>${password("modelToken", "Token with Copilot Requests permission", false)}</div>
    <p class="small">Only for Copilot model calls. The studio never passes this login to the CLI under test or to sandbox identities.</p>`;
}
dialog.addEventListener("change", ev => {
  if (ev.target.name !== "modelSource") return;
  const custom = ev.target.value === "token", box = $("#separate-token"), input = box.querySelector("input");
  box.hidden = !custom; input.required = custom; if (!custom) input.value = "";
});
function accountInput(fields) {
  return { modelSource: fields.modelSource, ...(fields.modelSource === "token" ? { modelToken: fields.modelToken } : {}) };
}
async function enableModel(fields, access) {
  clearSecretInputs();
  if (fields.modelSource !== "keep" || !access.modelEnabled)
    await post("trial-access", { kind: "model", enabled: true, ...accountInput(fields) });
}
const downloadsNote = "<p>The studio will prepare missing tools automatically. This can download the pinned CLI source, locked packages, Go modules, or public API schemas. No login is used for preparation.</p>";
const modelField = setup => field("model", "Model", setup.defaultModel, { attrs: 'required placeholder="Enter a model ID available to your Copilot account" maxlength="100" pattern="[A-Za-z0-9][A-Za-z0-9._\\/\\-]{0,99}"' }) +
  `<p class="small">${e(setup.modelHint)}</p>`;
function needsPrep(method, setup) {
  if (method === "live") return setup.live.length > 0;
  if (method === "design") return setup.harness.length > 0 || setup.mock.canPrepare || setup.designCandidateMissing;
  return setup.harness.length > 0 || setup.mock.canPrepare;
}
async function runScope(id) {
  ensureSaved();
  const input = { ...version(), target: view().evalTarget, referenceRevision: view().evalBase, ...(id ? { scenario: id } : {}) };
  const plan = await rpc("preview_eval_suite", input), model = plan.trialsPlanned > 0;
  const confirmation = model && await rpc("get_eval_setup");
  const downloads = model && needsPrep(plan.backend, confirmation);
  const start = async fields => {
    if (model) await enableModel(fields, confirmation.access);
    await rpc("run_eval_suite", { ...input, ...(model ? { model: fields.model } : {}), expectedMaxConcurrency: plan.maxConcurrency,
      allowDownloads: downloads, approved: true });
    if (view().tab !== "evals") await rpc("navigate", { tab: "evals", playing: false });
    notice(""); await refresh();
  };
  if (!model && !downloads) return start({});
  const scope = id ? plan.rows[0].title : count(plan.rows.length, "scenario");
  formDialog("Run agent eval", `<p><strong>${e(scope)}</strong> · Revision ${plan.revision}</p>` +
    (plan.referenceRevision ? `<p>Existing scenarios keep their expectations from r${plan.referenceRevision}. New scenarios use r${plan.revision}.</p>` : "") +
    (model ? `<p>${count(plan.trialsPlanned, "agent trial")} using the repository harness${plan.trialsPlanned > 1 ? `, up to ${Math.min(plan.maxConcurrency, plan.trialsPlanned)} at once` : ""}. Target: ${plan.target === "design" ? "Design CLI" : "Selected implementation"}. The agent and independent reviewer use model quota. No live GitHub writes.</p>` +
      modelField(confirmation) + accountFields(confirmation.access) : "") + (downloads ? downloadsNote : ""),
  model ? "Approve and run" : "Prepare and run", start);
}
async function trialSettings(kind) {
  const { access } = evalSetup, live = kind === "live", name = live ? "live" : "model";
  if (live && access.live) {
    await post("trial-access", { kind, enabled: false }); await refresh();
    if (dialog.open && dialog.classList.contains("info-dialog")) openEvalSettings();
    notice(`Disabled ${name} trials for this canvas. A running trial can still finish and clean up.`); return;
  }
  formDialog(live ? "Authorize live sandbox" : "Model account", `<p>Access is held in memory for this panel. Saving an account does not start a trial.</p>` + accountFields() +
    (live ? field("organization", "Authorized sandbox organization on github.com", "", { attrs: 'required maxlength="39" autocomplete="off"' }) +
      password("subscriber", "Dedicated subscriber token (runs the CLI and observes events)", true) +
      password("actor", "Different reviewer identity token (reviews and merges)", true) +
      password("fixture", "Repository creation and cleanup token (optional; defaults to reviewer)", false) +
      '<label class="check"><input type="checkbox" required> I authorize these identities for live trials in this sandbox organization.</label>' : "") +
    '<p class="small">Closing the panel or reloading extensions forgets these credentials.</p>',
  live ? "Authorize sandbox" : "Use account", async fields => {
    clearSecretInputs(); await post("trial-access", { kind, enabled: true, ...accountInput(fields),
      ...(live ? { organization: fields.organization, subscriber: fields.subscriber, actor: fields.actor, fixture: fields.fixture } : {}) });
    await refresh(); notice(`Enabled ${name} trials for this canvas. Nothing has run.`);
  });
}
async function tutorial(op) {
  if (op === "offer" || op === "skip" && state.tutorial.status !== "active") {
    state.tutorial = await rpc("tutorial", { op }); guide.update(state.tutorial); return;
  }
  if (op === "start" && dirty && $("#property-form")) {
    suspendedDraft = { state: structuredClone(state), fields: Object.fromEntries(fieldValues($("#property-form"))), inline: typeEditing };
  }
  await rpc("tutorial", { op });
  typeEditing = false; dirty = false; notice(""); await refresh();
  if (op !== "start" && suspendedDraft) {
    const pending = suspendedDraft; suspendedDraft = null;
    const stale = state.id !== pending.state.id || state.revision !== pending.state.revision;
    if (stale) { state = { ...pending.state, tutorial: state.tutorial }; render(); }
    const form = $("#property-form");
    const structured = form.querySelector("[data-component]");
    if (structured && pending.fields.props) structured.outerHTML = componentFields(structured.dataset.component, JSON.parse(pending.fields.props));
    for (const n of form.elements) if (n.name) {
      if (n.type === "checkbox") n.checked = Object.hasOwn(pending.fields, n.name);
      else if (Object.hasOwn(pending.fields, n.name)) n.value = pending.fields[n.name];
    }
    propertyState(form); previewDraft(form);
    if (pending.inline) showType();
    if (stale) notice("The saved revision changed during practice. Your draft is intact; copy it before reloading.", true);
  }
}
$("#dialog-form").addEventListener("submit", async event => {
  event.preventDefault(); if (busy) return; busy = true; $("#dialog-submit").disabled = true;
  const label = $("#dialog-submit").textContent;
  $("#dialog-submit").textContent = "Working…"; event.target.setAttribute("aria-busy", "true");
  const fn = onDialogSubmit;
  try {
    await fn(Object.fromEntries(new FormData(event.target)));
    if (fn === onDialogSubmit) dialog.close();
  } catch (err) { $("#dialog-error").hidden = false; $("#dialog-error").textContent = err.message; }
  finally {
    if (fn === onDialogSubmit) $("#dialog-submit").textContent = label;
    $("#dialog-submit").disabled = false; event.target.setAttribute("aria-busy", "false"); busy = false;
  }
});
function layerContext() {
  const type = view().tab === "scenarios" ? "scenario" : view().inspector, s = scenario(), f = step();
  return type === "scenario" ? { type, node: s, list: doc().scenarios, parent: state.id }
    : type === "step" ? { type, node: f, list: s.steps, parent: s.id }
      : { type, node: element(), list: f.elements, parent: f.id };
}
async function zoomBy(direction) {
  const scale = $(".proof-sheet")?.style.zoom;
  const current = view().zoom === "fit" ? Number(scale || 1) * 100 : Number(view().zoom);
  const n = (direction > 0 ? zooms.find(v => Number(v) > current) : [...zooms].reverse().find(v => Number(v) < current));
  if (n) await go({ tab: "editor", zoom: n });
}
async function seek(direction) {
  const frames = scenario().steps, next = frames[frames.indexOf(step()) + direction];
  if (next) await go({ step: next.id, inspector: "step", playing: false });
}
async function toggleLayer(id, flag) {
  const el = step().elements.find(n => n.id === id);
  await layer("update", "element", { target: id, parent: step().id, values: { [flag]: !el[flag] } });
}
function showType(focus = true) {
  const el = element(), surface = $("#type-surface");
  if (!el || !surface || !$("#property-form") || el.locked) return;
  if ($("#property-form [data-component]")) { if (focus) $("[data-component] input, [data-component] select")?.focus(); return; }
  const channel = viewMode().interactive ? "tty" : "pipe";
  typeEditing = true; surface.hidden = false;
  $("#type-channel").textContent = `${layerName(el)} · ${channel === "tty" ? "interactive terminal text" : "non-interactive output text"}`;
  const textarea = $("#artboard-text");
  textarea.value = $(`#property-form [name="${channel}"]`).value;
  if (focus) { textarea.focus(); textarea.select(); }
}
async function editOnArtboard(id) {
  ensureSaved();
  if (!id) { await addKind("text", step().id, undefined, scenario().id, false); }
  else {
    if (step().elements.find(el => el.id === id)?.locked) throw new Error("Unlock the element to edit its text.");
    await go({ tab: "editor", element: id, inspector: "element", dock: "properties", ...revealPane("inspector"), tool: "type", playing: false });
  }
  showType();
}
async function commitProperties() {
  const form = $("#property-form"); if (!form || !dirty || !form.reportValidity()) return;
  const raw = Object.fromEntries(fieldValues(form)), before = Object.fromEntries(JSON.parse(savedFields));
  const values = Object.fromEntries(Object.entries(raw).filter(([k, v]) => before[k] !== v));
  if ("props" in values) values.props = JSON.parse(values.props);
  if ("issues" in values || ["issue-list","issue-count"].includes(values.behavior)) values.issues = JSON.parse(raw.issues || "[]");
  for (const name of ["behaviorModel", "seed", "outcome"]) {
    if (name in values) {
      if (values[name] === "__invalid__") throw new Error("Invalid JSON in preconditions advanced fields.");
      values[name] = values[name].trim() ? JSON.parse(values[name]) : null;
    }
  }
  if ("width" in values) values.width = Number(values.width);
  if ("exit" in values) values.exit = values.exit === "" ? null : Number(values.exit);
  if ("hold" in values) { values.holdMs = Number(values.hold) * 1000; delete values.hold; }
  if ("routeFlags" in values) values.routeFlags = values.routeFlags.trim().split(/\s+/).filter(Boolean);
  if (before.noRequests !== raw.noRequests) values.noRequests = Object.hasOwn(raw,"noRequests");
  if ("send" in raw && ("send" in values || before.enter !== raw.enter)) values.send = raw.send === "" && !raw.enter ? null : raw.send;
  delete values.enter;
  const type = view().tab === "scenarios" ? "scenario" : view().inspector;
  const context = type === "design" ? {} : { parent: layerContext().parent, target: layerContext().node.id };
  await layer("update", type, { ...context, values });
  if (!dirty && $("#save-state")) { notice(""); $("#save-state").textContent = "Saved locally"; }
}
async function fileBase64(file) {
  if (file.size > 16 * 1024 * 1024) throw new Error("Studio handoff ZIPs can be at most 16 MiB. Extract design.json to open a larger package.");
  return new Promise((resolve, reject) => {
    const r = new FileReader(); r.onerror = () => reject(r.error);
    r.onload = () => resolve(r.result.slice(r.result.indexOf(",") + 1)); r.readAsDataURL(file);
  });
}
async function publishPreview(issue) {
  const p = await rpc("prepare_issue", { ...version(), issue });
  const isPublic = p.visibility === "PUBLIC";
  formDialog(`${p.operation === "update" ? "Update" : "Create"} issue artifact`,
    `<p><strong>${e(p.visibility)} repository</strong> · ${e(p.issue)}</p><p>${e(p.name)} · local revision ${p.revision}${p.number ? ` · artifact ${p.number}` : ""}</p>
    <details${isPublic ? " open" : ""}><summary>Exact artifact content</summary><textarea rows="12" readonly>${e(p.body)}</textarea></details>
    <p>The editable source includes hidden layers, baselines, fixture responses and seeded file contents. Review those values, not just the visible terminal.</p>
    <label class="check"><input name="reviewed" type="checkbox" required> ${isPublic
      ? "I reviewed the editable source and approve making all of it public on this issue."
      : "I reviewed the full content and approve publishing it to this issue."}</label>`,
    p.operation === "update" ? "Update artifact" : "Create artifact", async fields => {
      const r = await rpc("save_to_issue", { ...version(), token: p.token, approved: true,
        ...(isPublic && fields.reviewed === "on" ? {publicSourceReviewed:true} : {}) });
      notice(`Artifact ${r.number} ${r.status}: ${r.url}`);
    });
}
async function act(name) {
  if (name === "cancel") { dialog.close(); return; }
  if (name === "tutorial") return tutorial("offer");
  if (name === "discard" || name === "reload" || name === "type-cancel") { typeEditing = false; dirty = false; notice(""); await refresh(); return; }
  if (name === "save" || name === "type-apply") {
    if (state.tutorial.step === "write" && (!$("#artboard-text").value.trim() || $("#artboard-text").value === "Output\n")) {
      guide.error("Enter a different, nonempty line before applying the text."); $("#artboard-text").focus(); return;
    }
    await commitProperties(); if (!dirty && typeEditing) { typeEditing = false; $("#type-surface").hidden = true; } return;
  }
  ensureSaved(); notice("");
  if (name === "browse-elements") { await go({ tab: "editor", ...revealPane("toolbox"), filter: "" }); $("#filter").focus(); return; }
  if (name === "library") return formDialog("Open local design", field("id", "Local library", state.id,
    { choices: state.library.map(d => [d.id, `${d.title} · r${d.revision}`]) }), "Open", async a => { await rpc("open_design", a); await refresh(); });
  if (name === "copy-layer") {
    const copied = await rpc("copy_layer", { target: element().id }); await refresh(); notice(`Copied ${copied.name}.`); return;
  }
  if (name === "paste-layer") return change("paste_layer", { parent: step().id,
    index: view().inspector === "element" ? step().elements.indexOf(element()) + 1 : step().elements.length },
  r => ({ element: r.added, inspector: "element", dock: "properties" }));
  if (name === "exports") return go({ tab: "exports", playing: false });
  if (name === "undo" || name === "redo") return change(name);
  if (name === "zoom-in" || name === "zoom-out") return zoomBy(name === "zoom-in" ? 1 : -1);
  if (name === "fit" || name === "actual") return go({ tab: "editor", zoom: name === "fit" ? "fit" : "100" });
  if (name === "rulers") return go({ tab: "editor", rulers: !view().rulers });
  if (name === "timeline") return go({ tab: "editor", ...revealPane("timeline") });
  if (name === "show-properties" || name === "show-history") return go({ tab: "editor", dock: name === "show-history" ? "history" : "properties", ...revealPane("inspector") });
  if (name === "older-history") {
    historyRows.push(...await rpc("get_history", { before: historyRows.at(-1).revision })); render(); return;
  }
  if (name === "prev-frame" || name === "next-frame") return seek(name === "next-frame" ? 1 : -1);
  if (name === "add-text") return addKind("text");
  if (name === "duplicate") {
    const { type, node, parent } = layerContext();
    return layer("duplicate", type, { parent, target: node.id }, r => ({ dock: "properties", inspector: type, [type]: r.added }));
  }
  if (name === "visibility" || name === "lock") return toggleLayer(element().id, name === "lock" ? "locked" : "hidden");
  if (name === "rename-layer") {
    await go({ dock: "properties", ...revealPane("inspector") }); const input = $("#property-form [name=name]"); input.focus(); input.select(); return;
  }
  if (name === "shortcuts") return formDialog("Keyboard shortcuts", "<p>Use V for Move, T for Type, H for Hand, or Z for Zoom. Hold Space to pan. After clicking the artboard, press Tab to hide or restore panels. Use + or - to zoom, [ or ] to reorder a selection, and Delete to remove it.</p><p>Command or Ctrl: S saves, Z undoes, Shift+Z redoes, D duplicates, 0 fits, and 1 returns to actual size. Text fields keep native editing shortcuts.</p>", "Done", () => {});
  if (name === "new") return formDialog("New feature design", field("title", "Design name", "", { attrs: "required autofocus" }) +
    field("template", "Starting point", "blank", { choices: [["blank", "Blank design"], ["issues", "GitHub issues workflow"], ["handoff", "New command family with shared state"], ["pr-create", "Interactive draft pull request"], ["issue-count", "Proposed issue count command"]] }), "Create design",
    async a => { await rpc("new_design", a); await refresh(); });
  if (name === "import") return formDialog("Import a design", field("format", "Source format", "auto", { choices: [
    ["auto", "Detect format"], ["json", "Editable JSON"], ["zip", "Handoff ZIP"], ["html", "Issue artifact HTML"]] }) +
    '<label>Local file<input type="file" name="file" accept=".zip,.html,.json"></label>' +
    field("source", "Or paste the source", "", { rows: 6, code: true }) +
    '<p class="small">To turn a feature idea or Gherkin issue into a Primer-grounded design, ask Copilot to author it directly in CLI Design Studio.</p>' +
    '<label class="check"><input type="checkbox" name="copy"> Import a saved design as a separate copy</label>', "Import", async a => {
      const file = a.file?.size ? a.file : null, asCopy = Boolean(a.copy);
      if (file && file.size > 16 * 1024 * 1024) throw new Error("Choose a source file no larger than 16 MiB.");
      const zip = a.format === "zip" || a.format === "auto" && /\.zip$/i.test(file?.name ?? "");
      const source = file ? zip ? await fileBase64(file) : await file.text() : a.source;
      const format = a.format !== "auto" ? a.format : zip ? "zip" : source.trimStart().startsWith("{") ? "json"
        : source.includes('<pre id="cli-design-source">') ? "html" : "";
      if (!format) throw new Error("Unsupported import format. Choose a Studio JSON, handoff ZIP, or issue HTML file.");
      if (format === "json") await rpc("import_design", { record: JSON.parse(source), asCopy });
      else await rpc("import_handoff", { format, source, asCopy });
      await refresh();
    });
  if (name === "custom") {
    const custom = doc().custom;
    formDialog("Custom palette", field("kind", "Template", "", { choices: [["", "New custom element"], ...custom.map(c => [c.kind, c.label])] }) +
      field("label", "Element name", "", { attrs: "required" }) + field("tty", "Default interactive text", "", { rows: 3, code: true }) +
      field("style", "Terminal style", "auto", { choices: opts(...terminalStyles) }) +
      field("pipe", "Default non-interactive text", "", { rows: 2, code: true }) + field("stream", "Stream", "stdout", { choices: opts("stdout", "stderr") }) +
      '<p>Templates affect newly inserted elements, not existing ones.</p>', "Save template", async ({ kind, ...values }) =>
      layer(kind ? "update" : "insert", "custom", { ...(kind ? { target: kind } : {}), values }));
    dialog.querySelector('[name="kind"]').onchange = ev => {
      const t = custom.find(c => c.kind === ev.target.value);
      for (const k of ["label", "tty", "pipe", "stream", "style"]) dialog.querySelector(`[name="${k}"]`).value = t?.[k] ?? (k === "stream" ? "stdout" : k === "style" ? "auto" : "");
    }; return;
  }
  if (name === "scenario-add" || name === "frame-add") {
    const isScenario = name === "scenario-add";
    const stayScenarios = isScenario && view().tab === "scenarios";
    return formDialog(isScenario ? "Add scenario" : "Add frame", field("title", "Name", "", { attrs: "required" }), "Add", async values =>
      layer("insert", isScenario ? "scenario" : "step", { parent: scenario().id, values },
        r => isScenario ? { tab: stayScenarios ? "scenarios" : "editor", scenario: r.added, inspector: "scenario" } : { tab: "editor", step: r.added, inspector: "step" }));
  }
  if (name === "up" || name === "down" || name === "remove") {
    const { type, node, list, parent } = layerContext();
    const noun = type === "step" ? "frame" : type;
    if (name === "remove") return formDialog(`Remove ${noun}`, `<p>Remove ${e(node.title || template(node.kind).label)} from this revision?</p>`,
      "Remove", () => layer("remove", type, { target: node.id, parent }));
    return layer("move", type, { target: node.id, parent, index: list.indexOf(node) + (name === "up" ? -1 : 1) });
  }
  if (name === "history") return formDialog("Local revision history", `<p>Restore an earlier revision as a new save. Existing revisions are kept.</p>` +
    field("previous", "Revision to restore", Math.max(1, state.revision - 1), { type: "number", attrs: `min="1" max="${state.revision}" required` }),
  "Restore revision", a => change("restore_revision", { previous: Number(a.previous) }));
  if (name === "baseline") return formDialog("Set comparison baseline", field("source", "Baseline provenance", `Design revision ${state.revision}`, { attrs: "required" }) +
    `<p>Use a known-good design or replace these proposed values with observed piped output. Preserve tabs, trailing newlines, streams and exit codes.</p>` +
    field("frames", "Script-facing frames (JSON)", JSON.stringify(report.contracts, null, 2), { rows: 8, code: true }), "Record baseline",
  a => change("set_baseline", { source: a.source, frames: JSON.parse(a.frames) }));
  if (name === "edit-task" || name === "edit-preconditions" || name === "open-scenario-spec") {
    await go({ inspector: "scenario", tab: "scenarios", playing: false });
    if (name === "edit-task") $("#property-form [name=task]")?.focus();
    else if (name === "edit-preconditions") $("[data-preconditions]")?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (name === "open-visual") return go({ tab: "editor", playing: false });
  if (name === "eval-history") return openEvalHistory();
  if (name === "eval-settings") return openEvalSettings();
  if (name === "save-concurrency") {
    const input = $("#eval-concurrency");
    if (!input || !input.reportValidity()) return;
    const value = input.valueAsNumber;
    await rpc("set_eval_concurrency", { maxConcurrency: value });
    input.defaultValue = String(value);
    await refresh();
    if (dialog.open) openEvalSettings();
    notice(`Max eval concurrency saved: ${value}. Applies to the next run.`);
    return;
  }
  if (name === "eval-all") return runScope();
  if (name === "check-fixture") {
    const result = await rpc("check_eval_fixture", { ...version(), scenario: scenario().id });
    return formDialog(result.status === "ready" ? "Fixture ready" : "Needs fixture", `<p>${e(result.message)}</p><pre>${e(JSON.stringify(result.probes, null, 2))}</pre>`, "Done", () => {});
  }
  if (name === "model-account" || name === "access-live") return trialSettings(name === "access-live" ? "live" : "model");
  if (name === "model-off") {
    await post("trial-access", { kind: "model", enabled: false });
    await refresh();
    if (dialog.open) openEvalSettings();
    return;
  }
  if (name === "mock-fixture") {
    const s = scenario(), f = step(), loaded = await rpc("get_mock_fixture", { scenario: s.id, frame: f.id });
    return formDialog("Synthetic API fixture", `<p>${loaded.source === "saved" ? "Saved scenario fixture." : "Starter fixture for this command."} Specify synthetic replies by GraphQL operation or HTTP method and path. Optional <code>expectRequests</code> entries assert an operation and variables for each frame. These facts are hidden from the agent. Saved fixtures are included in exports.</p>` +
      field("fixture", "Mock responses (JSON)", JSON.stringify(loaded.fixture, null, 2), { rows: 14, code: true }),
    "Save fixture", a => layer("update", "scenario", { target: s.id, values: { mockFixture: JSON.parse(a.fixture) } }));
  }
  if (name === "event-eval" || name === "event-mock") {
    const live = name === "event-eval", [cases, confirmation] = await Promise.all([rpc("event_cases"), rpc("get_eval_setup")]);
    const downloads = needsPrep(live ? "live" : "ghmock", confirmation);
    if (live && !confirmation.access.live) throw new Error("Authorize the live sandbox before starting a trial.");
    const target = live ? { host: confirmation.access.live.host, organization: confirmation.access.live.organization } : {};
    return formDialog(live ? "Run live GitHub trial" : "Run repository scenario", `<p>Run the normal event scenario through the repository harness. ${live ?
      `The runner creates and deletes real repositories in <strong>${e(target.host)}/${e(target.organization)}</strong>.` : "The agent uses a local GitHub fixture."} Both the agent and reviewer use model quota.</p>` +
      field("event", "Checked-in scenario", cases[0], { choices: opts(...cases) }) +
      modelField(confirmation) + (downloads ? downloadsNote : "") +
      (live ? '<label class="check"><input type="checkbox" required> I authorize live resources in the displayed sandbox.</label>' : accountFields(confirmation.access)), "Approve and run",
    async a => { if (!live) await enableModel(a, confirmation.access); await rpc("run_event_eval", { ...version(), event: a.event, model: a.model, backend: live ? "live" : "ghmock",
      scenario: scenario().id, ...target, allowDownloads: downloads, approved: true }); await refresh(); });
  }
  if (name === "issue") return formDialog("Save design to issue", field("issue", "Full issue URL", "", { type: "url", attrs: "required" }) +
    "<p>Preview reads the destination. It does not publish.</p>", "Preview artifact", a => publishPreview(a.issue));
  if (name === "play") {
    return go(view().playing ? { playing: false } : { step: scenario().steps[0].id, inspector: "step", playing: true, tab: "editor" });
  }
}
async function addKind(kind, parent = step().id, index, s = scenario().id, focus = true) {
  await layer("insert", "element", { parent, ...(index === undefined ? {} : { index }), values: { kind } },
    r => ({ tab: "editor", scenario: s, step: parent, element: r.added, inspector: "element", dock: "properties" }));
  if (focus) focusInspector();
}
document.addEventListener("click", event => {
  const hit = event.target.closest("[data-hit],[data-zone]"), hitId = hit?.dataset.hit ?? hit?.dataset.zone;
  if (event.target.closest(".proof-scroll")) {
    if (temporaryHand || view().tool === "hand") return;
    if (view().tool === "zoom") { guarded(() => zoomBy(event.altKey ? -1 : 1)); return; }
    if (view().tool === "type") { guarded(() => editOnArtboard(hitId)); return; }
    if (hit) { guarded(() => inspectElement(hitId)); return; }
  }
  const b = event.target.closest("button"); if (!b || b.disabled || b.matches(".grader-term,[data-pane-toggle],[data-pane-close]") || b.type === "submit" && b.closest("form")) return;
  guarded(async () => {
    const x = b.dataset;
    if (b.matches("[data-choice-add],[data-choice-remove]")) return editChoices(b);
    if (b.hasAttribute("data-grid")) return editTable(b);
    if (b.hasAttribute("data-pre-act")) return editPreconditions(b);
    if (x.act) return act(x.act);
    ensureSaved();
    if (x.evalOne) return runScope(x.evalOne);
    if (x.evalStop) { await rpc("stop_eval_suite", { run: x.evalStop }); await refresh(); notice("Stopped queued trials. Active trials can finish."); return; }
    if (x.evalEdit) return go({ scenario: x.evalEdit, tab: "scenarios", inspector: "scenario", playing: false });
    if (x.evalDetails) return openRunDetails(x.evalDetails);
    if (x.instrument) await go({ tab: "editor", tool: x.instrument, playing: false });
    else if (x.eye || x.lock) await toggleLayer(x.eye || x.lock, x.eye ? "hidden" : "locked");
    else if (x.restore) await change("restore_revision", { previous: Number(x.restore) });
    else if (x.ack !== undefined) {
      const checkItem = (report?.primer ?? grade(doc())).checks[Number(x.ack)];
      if (!checkItem) return;
      return formDialog("Acknowledge finding",
        `<p><strong>${e(checkItem.message)}</strong></p><p class="small">${e(checkItem.where)}</p>` +
        field("status", "Disposition", "deviation", { choices: [
          ["deviation", "Intentional Primer deviation"],
          ["false-positive", "Grading rule is wrong / false positive"],
          ["acknowledged", "Reviewed and accepted"],
        ] }) +
        field("note", "Reason or discussion note (optional)", "", { rows: 3 }) +
        '<p class="small">If this output changes later, the finding automatically reopens for review.</p>',
        "Acknowledge", a => change("acknowledge_review", {
          findingId: checkItem.id, fingerprint: checkItem.fingerprint, status: a.status, note: a.note ?? "",
        }));
    } else if (x.unack !== undefined) {
      const checkItem = (report?.primer ?? grade(doc())).checks[Number(x.unack)];
      if (!checkItem) return;
      return change("acknowledge_review", { findingId: checkItem.id, clear: true });
    } else if (x.rule !== undefined || x.change !== undefined) {
      const target = x.rule !== undefined ? (report?.primer ?? grade(doc())).checks[Number(x.rule)].target : (report?.breakage ?? breakage(doc())).changes[Number(x.change)].target;
      const destTab = target.inspector === "scenario" ? "scenarios" : "editor";
      await go({ ...target, ...(destTab === "editor" ? { dock: "properties", ...revealPane("inspector") } : {}), tab: destTab, playing: false });
    } else if (x.tab) await go({ tab: x.tab, playing: false });
    else if (x.specScenario) await go({ tab: "scenarios", scenario: x.specScenario, inspector: "scenario", playing: false });
    else if (x.openFrame) await go({ tab: "editor", step: x.openFrame, inspector: "step", playing: false });
    else if (x.stream) await go({ stream: x.stream });
    else if (x.interactive !== undefined) await go({ interactive: x.interactive === "true" });
    else if (x.mode) await go({ mode: x.mode });
    else if (x.scenario) await go({ tab: "editor", scenario: x.scenario, inspector: "scenario", playing: false });
    else if (x.frame) await go({ tab: "editor", scenario: x.owner, step: x.frame, inspector: "step", playing: false });
    else if (x.element) await inspectElement(x.element);
    else if (x.kind) await addKind(x.kind);
    else if (x.export) {
      const label = b.textContent; b.disabled = true; b.textContent = "Exporting…";
      try {
        const vm = viewMode();
        const r = await rpc("export_design", { ...version(), format: x.export, ...(["svg", "png"].includes(x.export) ? vm : {}) });
        const a = document.createElement("a"); a.href = r.download; a.download = ""; a.click();
        if (state.tutorial.status === "active") await refresh(); else notice(`Exported to ${r.path}`);
      } finally { b.disabled = false; b.textContent = label; }
    }
  });
});
document.addEventListener("input", ev => {
  if (ev.target.id === "filter") { drawPalette(); chromeView({ filter: ev.target.value }); }
  if (ev.target.id === "artboard-text") {
    const channel = viewMode().interactive ? "tty" : "pipe", input = $(`#property-form [name="${channel}"]`);
    input.value = ev.target.value; input.dispatchEvent(new Event("input", { bubbles: true })); return;
  }
  const preBox = ev.target.closest?.("[data-preconditions]");
  if (preBox && ev.target !== preBox) {
    preBox.dataset.override = "true";
    delete preBox.dataset.cleared;
  }
  const form = ev.target.closest("#property-form");
  if (form) {
    editCount++; propertyState(form); previewDraft(form);
    if (typeEditing && ev.target.name === (viewMode().interactive ? "tty" : "pipe")) $("#artboard-text").value = ev.target.value;
  }
});
document.addEventListener("change", ev => {
  const x = ev.target;
  if (x.id === "export-scenario") { guarded(() => go({ scenario: x.value })); return; }
  if (x.id === "eval-target" || x.id === "eval-base") { guarded(() => go(x.id === "eval-target" ? { evalTarget: x.value } : { evalBase: Number(x.value) })); return; }
  if (["library", "inspect", "eval-scenario", "mock-frame", "scale"].includes(x.id)) guarded(async () => {
    if (dirty) { x.value = x.id === "library" ? state.id : x.id === "inspect" ? view().inspector : x.id === "scale" ? view().zoom : scenario().id; ensureSaved(); }
    if (x.id === "library") { await rpc("open_design", { id: x.value }); await refresh(); }
    else if (x.id === "scale") await go({ zoom: x.value, tab: "editor" });
    else if (x.id === "mock-frame") { await go({ step: x.value }); if (dialog.open && dialog.classList.contains("info-dialog")) openEvalSettings(); }
    else if (x.id === "eval-scenario") { await go({ scenario: x.value }); if (dialog.open && dialog.classList.contains("info-dialog")) openEvalSettings(); }
    else await go({ inspector: x.value });
  });
});
document.addEventListener("submit", ev => {
  if (ev.target.id === "concurrency-form") {
    ev.preventDefault();
    const input = $("#eval-concurrency"), value = input.valueAsNumber;
    guarded(async () => {
      await rpc("set_eval_concurrency", { maxConcurrency: value });
      input.defaultValue = String(value); await refresh();
      notice(`Max eval concurrency saved: ${value}. Applies to the next run.`);
    });
    return;
  }
  if (ev.target.id !== "property-form") return;
  ev.preventDefault(); guarded(commitProperties);
});
function menuAction(cmd) {
  if (busy || !state) return;
  if (cmd === "reset-panes") return changePanes(null);
  if (cmd === "toggle-panels") return changePanes(panelGroup(view()).patch);
  if (cmd.startsWith("panel-")) {
    const id = cmd.slice(6);
    if (["evals", "scenarios"].includes(view().tab) || !document.getElementById(panels[id].node))
      return guarded(() => go({ tab: "editor", ...togglePane(view(), id, false) }));
    return changePanes(togglePane(view(), id));
  }
  if (cmd === "timeline" && view().tab === "editor") return changePanes(togglePane(view(), "timeline"));
  return guarded(() => act(cmd));
}
installMenus($("#menus"), menuAction, can);
let artboardKeys = false;
document.addEventListener("pointerdown", ev => { artboardKeys = !!ev.target.closest(".proof-scroll"); }, true);
document.addEventListener("keydown", ev => {
  if (ev.defaultPrevented || !state || panes.active() || dialog.open || ev.target.closest("#menus")) return;
  const key = ev.key.toLowerCase(), mod = ev.metaKey || ev.ctrlKey, input = ev.target.closest("input,textarea,select,[contenteditable=true]");
  let action;
  if (key === "enter" && view().tool === "type" && ev.target.matches("[data-hit]")) {
    ev.preventDefault(); guarded(() => editOnArtboard(ev.target.dataset.hit)); return;
  }
  if (guide.active() && !(typeEditing && mod && key === "enter")) return;
  if (key === "tab" && artboardKeys && view().tab === "editor" && !mod && !ev.altKey && !ev.shiftKey &&
      (ev.target === document.body || ev.target.closest(".proof-scroll")) && !gestures.pending() && !panning) {
    ev.preventDefault(); if (!ev.repeat) menuAction("toggle-panels"); return;
  }
  if (key === "escape" || key === "tab") artboardKeys = false;
  if (mod && key === "s" || typeEditing && mod && key === "enter") action = "save";
  else if (typeEditing && key === "escape") action = "type-cancel";
  else if (input) return;
  else if (mod && key === "z") action = ev.shiftKey ? "redo" : "undo";
  else if (mod && key === "y") action = "redo";
  else if (mod && key === "d") action = "duplicate";
  else if (mod && key === "c" && !window.getSelection()?.toString()) action = "copy-layer";
  else if (mod && key === "v") action = "paste-layer";
  else if (mod && key === "0") action = "fit";
  else if (mod && key === "1") action = "actual";
  else if (view().tab === "editor" && !ev.altKey && !mod) {
    const tool = instruments.find(([, , k]) => k.toLowerCase() === key);
    if (tool && !ev.repeat) { ev.preventDefault(); guarded(() => go({ tool: tool[0], playing: false })); return; }
    if (key === " " && !ev.target.closest("button,a,summary")) {
      temporaryHand = true; document.body.classList.add("hand"); ev.preventDefault(); return;
    }
    action = ({ "+": "zoom-in", "=": "zoom-in", "-": "zoom-out", "[": "up", "]": "down", delete: "remove", backspace: "remove" })[key];
  }
  if (action) { ev.preventDefault(); if (!ev.repeat && (can(action) || action === "type-cancel")) guarded(() => act(action)); }
});
function releaseHand() { temporaryHand = false; document.body.classList.remove("hand"); }
window.addEventListener("blur", releaseHand);
document.addEventListener("keyup", ev => { if (ev.key === " ") releaseHand(); });
document.addEventListener("pointerdown", ev => {
  const sc = ev.target.closest(".proof-scroll");
  if (!sc || !ev.isPrimary || ev.button !== 0 || !(temporaryHand || view().tool === "hand")) return;
  panning = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, left: sc.scrollLeft, top: sc.scrollTop, sc };
  sc.setPointerCapture(ev.pointerId); ev.preventDefault();
});
document.addEventListener("pointermove", ev => {
  if (panning?.id !== ev.pointerId) return;
  panning.sc.scrollTo(panning.left + panning.x - ev.clientX, panning.top + panning.y - ev.clientY);
});
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) document.addEventListener(name, ev => {
  if (panning?.id === ev.pointerId) panning = null;
});
document.addEventListener("scroll", ev => {
  const sc = ev.target;
  if (!sc.matches?.(".proof-scroll") || rendering || !state) return;
  const panX = Math.max(0, Math.round(sc.scrollLeft)), panY = Math.max(0, Math.round(sc.scrollTop));
  if (panX === view().panX && panY === view().panY) return;
  clearTimeout(panTimer);
  panTimer = setTimeout(() => { if (sc.isConnected) chromeView({ panX, panY }); }, 140);
}, true);
const gestures = installDrag({
  message: notice,
  sourceAt(el) {
    if (busy || !state || guide.active() && !(state.tutorial.step === "add" && el.dataset.kind === "select")) return;
    const id = el.dataset.hit || el.dataset.zone || el.dataset.element;
    if ((el.dataset.hit || el.dataset.zone) && (temporaryHand || view().tool !== "move")) return;
    if (id && step().elements.find(n => n.id === id)?.locked) return;
    if (dirty) { notice("Save or discard your property edits before dragging."); return; }
    const x = el.dataset;
    const source = x.kind ? { layer: "palette", kind: x.kind, label: template(x.kind).label }
      : id ? { layer: "element", parent: step().id, target: id,
        label: layerName(step().elements.find(n => n.id === id)) }
      : x.frame ? { layer: "step", parent: x.owner, target: x.frame, label: "frame" }
        : { layer: "scenario", parent: state.id, target: x.scenario, label: "scenario" };
    const zones = {};
    for (const [area, selector, attr, horizontal] of [
      [".proof-scroll",".terminal [data-zone]","zone",false], [".layer-stack",".layer[data-element]","element",false],
      ["#outline","[data-scenario]","scenario",false], [".strip","[data-frame]","frame",true],
    ]) {
      const box = $(area); if (!box) continue;
      const bounds = box.getBoundingClientRect();
      const offset = horizontal ? bounds.left - box.scrollLeft : bounds.top - box.scrollTop;
      zones[area] = [...box.querySelectorAll(selector)].map(el => {
        const r = el.getBoundingClientRect(), start = (horizontal ? r.left : r.top) - offset, end = (horizontal ? r.right : r.bottom) - offset;
        return {id:el.dataset[attr], el, mid:(start + end)/2, end};
      });
    }
    return { ...source, zones, ...version() };
  },
  targetAt(src, hit, x, y) {
    let el = hit?.closest("[data-hit],[data-zone],[data-element],[data-drop],[data-frame],[data-scenario]");
    const area = hit?.closest("#outline") ? "#outline" : hit?.closest(".strip") ? ".strip" :
      hit?.closest(".proof-scroll") ? ".proof-scroll" : hit?.closest(".layers") ? ".layer-stack" : null;
    let original, originalAfter;
    if (area) {
      const container = $(area), bounds = container.getBoundingClientRect();
      const point = area === ".strip" ? x - bounds.left + container.scrollLeft : y - bounds.top + container.scrollTop;
      const items = src.zones[area] ?? [];
      original = items.find(n => point <= n.end);
      if (area === "#outline" || area === ".strip") {
        original ??= items.at(-1);
        if (original) el = original.el;
      }
      if (original) originalAfter = point >= original.mid;
    }
    if (!el) return;
    const t = el.dataset;
    const s = doc().scenarios.find(s => s.id === (t.owner || t.scenario)) ?? scenario();
    const f = s.steps.find(f => f.id === t.frame) ?? (s.id === scenario().id ? step() : s.steps[0]);
    if (guide.active() && (state.tutorial.step !== "add" || f.id !== "practice-choice")) return;
    let node, list, parent, label;
    if (src.layer === "scenario") {
      if (!t.scenario) return;
      node = s; list = doc().scenarios; parent = state.id; label = s.title;
    } else if (src.layer === "step") {
      if (!t.scenario && !t.frame) return;
      if (s.id !== src.parent && doc().scenarios.find(s => s.id === src.parent).steps.length === 1) return;
      node = t.frame ? f : null; list = s.steps; parent = s.id; label = (node ?? s).title;
    } else {
      list = f.elements; parent = f.id; node = list.find(n => n.id === (t.hit || t.zone || t.element));
      label = node ? template(node.kind).label : f.title;
    }
    const rect = el.getBoundingClientRect();
    let after = el.closest(".strip") ? x >= rect.left + rect.width / 2 : y >= rect.top + rect.height / 2;
    // Both the layer stack and the terminal reflow during a drag. Use the
    // original slots in each surface, including when entering from the other.
    if ((area === ".proof-scroll" || area === ".layer-stack") && ["palette","element"].includes(src.layer)) {
      node = original && list.find(n => n.id === original.id);
      label = node ? layerName(node) : f.title;
    }
    if (originalAfter !== undefined) after = originalAfter;
    const placement = node ? (after ? "after" : "before") : "inside";
    const surface = el.closest("#outline") ? "board" : el.closest(".strip") ? "strip" : el.closest(".proof-scroll") ? "art" : "layers";
    return { el, surface, placement, parent, scenario: s.id, frame: f.id, boundary: node ? list.indexOf(node) + Number(after) : list.length,
      label: `${src.layer === "palette" ? "Add" : "Move"} ${src.label} ${node ? placement : "to"} ${label}` };
  },
  preview(src, dest) {
    const hidden = [], ghosts = [], terminal = $(".terminal"), layers = $(".layers");
    const hide = n => { if (n) { n.hidden = true; hidden.push(n); } };
    const ghost = node => { node.dataset.ghost = ""; node.setAttribute("aria-hidden", "true"); ghosts.push(node); return node; };
    const targetRow = () => dest.surface === "board" ? $(`[data-scenario="${CSS.escape(dest.scenario)}"]`) :
      $(`.strip [data-frame="${CSS.escape(dest.frame)}"]`);
    const chip = text => { const n = ghost(document.createElement("span")); n.className = "drop-chip"; n.textContent = text; targetRow()?.append(n); };
    const elements = src.layer === "element" || src.layer === "palette";
    if (elements) {
      const current = step(), orig = src.layer === "element" ? current.elements.find(el => el.id === src.target) : null;
      const item = orig ?? presetElement(template(src.kind)), display = { ...item, id: "drag-preview-" + item.id };
      const planned = [...current.elements];
      if (dest.frame === current.id) planned.splice(dest.boundary, 0, display);
      if (orig) planned.splice(planned.indexOf(orig), 1);
      if (terminal) {
        terminal.innerHTML = terminalSVG(doc(), scenario(), { ...current, elements: planned }, viewMode(), true);
        for (const n of terminal.querySelectorAll(`[data-hit="${display.id}"],[data-zone="${display.id}"]`)) n.dataset.ghost = "";
      }
      const origRow = orig && layers?.querySelector(`[data-element="${CSS.escape(orig.id)}"]`)?.closest(".layer-entry");
      if (layers && dest.frame === current.id) {
        const n = ghost(document.createElement("div")); n.className = "layer-entry drop-layer";
        n.innerHTML = `${glyph(item.kind)}<span>${e(layerName(item))}</span>`;
        const before = current.elements[dest.boundary]; const at = before && layers.querySelector(`[data-element="${CSS.escape(before.id)}"]`)?.closest(".layer-entry");
        layers.insertBefore(n, at || null);
      }
      hide(origRow);
      if (dest.surface === "board" || dest.surface === "strip") chip(layerName(item));
    } else {
      const isFrame = src.layer === "step", selector = isFrame ? "[data-frame]" : "[data-scenario]";
      const list = $(isFrame ? ".strip" : "#outline"), members = list ? [...list.querySelectorAll(selector)] : [];
      const original = members.find(n => (isFrame ? n.dataset.frame : n.dataset.scenario) === src.target);
      if (original && (!isFrame || dest.parent === src.parent)) {
        const n = ghost(original.cloneNode(true)); n.removeAttribute("data-grab"); n.removeAttribute(isFrame ? "data-frame" : "data-scenario");
        n.removeAttribute("aria-current"); n.tabIndex = -1; list.insertBefore(n, members[dest.boundary] || null);
      }
      if (isFrame && dest.surface === "board") chip(original?.querySelector(".ticket-title")?.textContent || "Frame");
      hide(original);
    }
    return () => { for (const n of hidden) n.hidden = false; for (const n of ghosts) n.remove(); if (elements && terminal?.isConnected) framePreview(); };
  },
  commit: (src, dest) => guarded(async () => {
    ensureSaved();
    if (src.id !== state.id || src.revision !== state.revision) throw new Error("The document changed during the drag. Try again.");
    if (src.layer === "palette") return addKind(src.kind, dest.parent, dest.boundary, dest.scenario, false);
    const list = src.layer === "scenario" ? doc().scenarios : src.layer === "step"
      ? doc().scenarios.find(s => s.id === src.parent).steps : doc().scenarios.flatMap(s => s.steps).find(f => f.id === src.parent).elements;
    const from = list.findIndex(n => n.id === src.target);
    const same = src.parent === dest.parent;
    const index = dest.boundary - Number(same && from < dest.boundary);
    if (same && index === from) return;
    await layer("move", src.layer, { target: src.target, parent: src.parent, destination: dest.parent, index },
      () => ({ tab: "editor", playing: false, inspector: src.layer, scenario: src.layer === "scenario" ? src.target : dest.scenario,
        ...(src.layer === "scenario" ? {} : { step: src.layer === "step" ? src.target : dest.frame }),
        ...(src.layer === "element" ? { element: src.target } : {}) }));
  }),
});
addEventListener("beforeunload", ev => { if (dirty) { ev.preventDefault(); ev.returnValue = ""; } });
let syncChrome = Promise.resolve();
let paneWrites = Promise.resolve(), pendingPanes = 0, paneGeneration = 0;
function replacePanes(prefs) {
  for (const k of paneKeys) delete view()[k];
  Object.assign(view(), defaultPanes, prefs); panes.sync();
}
function changePanes(patch) {
  if (!state) return;
  if (patch === null) replacePanes({});
  else { Object.assign(view(), patch); panes.sync(); }
  pendingPanes++; paneGeneration++;
  paneWrites = paneWrites.then(() => patch === null ? rpc("reset_pane_layout") : rpc("navigate", patch))
    .catch(err => notice(`Could not save pane layout: ${err.message}`)).finally(() => { pendingPanes--; });
  return paneWrites;
}
function chromeView(delta) {
  if (!state) return;
  Object.assign(state.view, delta);
  const id = state.id, frame = view().step;
  syncChrome = syncChrome.then(async () => {
    if (state.id !== id || view().step !== frame) return;
    const result = await rpc("navigate", delta);
    if (state.id === id && view().step === frame) state.stamp = Math.max(state.stamp, result.stamp);
  }).catch(err => notice(err.message));
}
for (const id of ["board", "toolbox"]) {
  const details = $("#" + id);
  details.querySelector("summary").addEventListener("click", ev => {
    if (!state) return;
    ev.preventDefault(); changePanes({ [id + "Open"]: !details.open });
  });
  details.addEventListener("toggle", () => {
    if (state && details.open !== railOpen(id)) changePanes({ [id + "Open"]: details.open });
  });
}
await guarded(refresh);
let spinPhase = 0;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
setInterval(() => {
  if (document.hidden || reducedMotion.matches || state?.view.tab !== "editor") return;
  spinPhase = (spinPhase + 1) % spinner.length;
  for (const n of document.querySelectorAll(".terminal [data-spinner]")) n.textContent = spinner[spinPhase];
}, 125);
let checking = false;
setInterval(async () => {
  if (checking || busy || !state || gestures.pending() || panes.active() || panning || document.hidden) return;
  checking = true;
  try {
    if (dialog.open && !updateRunLog) return;
    const generation = paneGeneration, res = await fetch("peek"), p = await res.json();
    if (!res.ok) throw new Error(p.error || "Disconnected.");
    if (dialog.open && updateRunLog) {
      if (!dirty && p.id===state.id && p.logRequest && p.logRequest.stamp!==handledLog) await guarded(refresh);
      else await updateRunLog();
      return;
    }
    if (busy || gestures.pending() || panes.active() || dialog.open) return;
    if (p.id === state.id && p.panes && !pendingPanes && generation === paneGeneration &&
      paneKeys.some(k => p.panes[k] !== view()[k])) replacePanes(p.panes);
    if (p.id !== state.id || p.revision !== state.revision || p.stamp !== state.stamp) {
      if (dirty) notice("A newer revision or selection is available. Your unsaved edits are still here.", true);
      else await guarded(refresh);
    } else if (!dirty && view().tab === "evals" && (p.evalStamp !== evalSetup.stamp || evalSetup.busy || suites?.some(t => t.status === "running") || trials?.some(t => t.status === "running"))) await guarded(refresh);
  } catch (error) { notice(error.message, !dirty); } finally { checking = false; }
}, 1200);
