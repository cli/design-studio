import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makePanel } from "../actions.mjs";
import { liveOptions, verifyLiveAccounts } from "../evals.mjs";
import { feature, handoff, issueDocument, marker, unpack } from "../exports.mjs";
import { issuePublisher } from "../integrations.mjs";
import { breakage, contracts, grade, key, newDesign, output, validate } from "../model.mjs";
import { serve } from "../server.mjs";
import { library } from "../store.mjs";
import { ansi, terminalSVG } from "../terminal.mjs";

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "studio-test-"));
  t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}
const sample = () => ({ id: key(), revision: 1, design: newDesign("GitHub issues", true) });
test("pane preferences follow the local library, not the document or practice design", async t => {
  const root = await temp(t), open = () => makePanel({ store: library(root) });
  const panel = await open(), original = await panel.dispatch("get_state");
  await panel.dispatch("navigate", { railWidth: 295, dockHeight: 180, timeline: false, layersOpen: false, boardHidden: true, panelsHidden: true });
  await assert.rejects(panel.dispatch("navigate", { railWidth: -30 }), /Pane sizes/);
  const reopened = await open(), saved = await reopened.dispatch("get_state");
  assert.equal(saved.view.railWidth, 295); assert.equal(saved.view.timeline, false);
  assert.equal(saved.view.boardHidden, true); assert.equal(saved.view.panelsHidden, true);
  assert.equal(saved.revision, original.revision); assert.deepEqual(saved.design, original.design);
  await reopened.dispatch("tutorial", { op: "start" });
  const practice = await reopened.dispatch("get_state");
  assert.equal(practice.view.timeline, true); assert.equal(practice.view.layersOpen, true); assert.equal(practice.view.railWidth, undefined);
  assert.equal(practice.view.boardHidden, false); assert.equal(practice.view.panelsHidden, false);
  await reopened.dispatch("navigate", { railWidth: 199 }); await reopened.dispatch("tutorial", { op: "exit" });
  await reopened.dispatch("new_design", { title: "Another design" });
  assert.equal((await reopened.dispatch("get_state")).view.railWidth, 295);
  await reopened.dispatch("reset_pane_layout");
  const reset = await (await open()).dispatch("get_state"); assert.equal(reset.view.railWidth, undefined); assert.equal(reset.view.layersOpen, true);
  assert.equal(reset.view.boardHidden, false); assert.equal(reset.view.panelsHidden, false);
});
test("independent libraries do not share design IDs; concurrent writers cannot lose a revision", async t => {
  const root = await temp(t), a = library(root), b = library(root);
  const [first, also] = await Promise.all([a.initial(), b.initial()]);
  assert.equal(first.id, also.id);
  assert.notEqual((await library(await temp(t)).initial()).id, first.id);
  const results = await Promise.allSettled(["First draft", "Other draft"].map((title, i) =>
    [a, b][i].save(first.id, 1, { ...first.design, title })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.status, 409);
  assert.equal((await a.read(first.id)).revision, 2);
  assert.deepEqual((await b.read(first.id, 1)).design, first.design);
});
test("the bundled skill's example builds an editable two-command handoff without mechanical Gherkin import", async t => {
  const examples = new URL("../skills/cli-design-studio/examples/", import.meta.url);
  const [behaviorModel, values] = await Promise.all([
    readFile(new URL("handoff-behavior.json", examples), "utf8").then(JSON.parse),
    readFile(new URL("handoff-scenario.json", examples), "utf8").then(JSON.parse),
  ]);
  const panel = await makePanel({ store: library(await temp(t)) }), act = panel.dispatch;
  const draft = await act("new_design", { title: "Repository handoffs", template: "blank" });
  const initial = await act("get_state"), [scenario] = initial.design.scenarios, [firstFrame] = scenario.steps;
  await assert.rejects(act("import_gherkin", { ...draft, source: "Feature: X" }), /Unknown studio action/);
  let rev = (await act("edit_layer", { id: draft.id, revision: draft.revision, op: "update", layer: "design", values: { behaviorModel } })).revision;
  rev = (await act("edit_layer", { id: draft.id, revision: rev, op: "update", layer: "scenario", target: scenario.id,
    values: { title: "Creating a handoff assigns a number", criteria: "Given one existing handoff\nWhen I create a handoff\nThen its saved title is Night garden", ...values } })).revision;
  rev = (await act("edit_layer", { id: draft.id, revision: rev, op: "update", layer: "step", parent: scenario.id, target: firstFrame.id,
    values: { title: "Create the handoff", send: 'gh handoff create --title "Night garden"', exit: 0 } })).revision;
  rev = (await act("edit_layer", { id: draft.id, revision: rev, op: "insert", layer: "element", parent: firstFrame.id,
    values: { kind: "text", tty: "18\n", pipe: "18\n", stream: "stdout" } })).revision;
  const second = await act("edit_layer", { id: draft.id, revision: rev, op: "insert", layer: "step", parent: scenario.id,
    values: { title: "Read its title", send: "gh handoff view 18", exit: 0 } });
  const saved = await act("edit_layer", { id: draft.id, revision: second.revision, op: "insert", layer: "element", parent: second.added,
    values: { kind: "text", tty: "Night garden\n", pipe: "Night garden\n", stream: "stdout" } });
  const { design } = await act("get_state"), report = await act("get_report");
  assert.equal(design.scenarios.length, 1);
  assert.deepEqual(design.scenarios[0].outcome, values.outcome);
  assert.deepEqual(report.contracts.map(f => [f.send, f.stdout, f.stderr, f.exit]), [
    ['gh handoff create --title "Night garden"', "18\n", "", 0], ["gh handoff view 18", "Night garden\n", "", 0],
  ]);
  const artifact = await act("export_design", { id: saved.id, revision: saved.revision, format: "zip" });
  assert.deepEqual(unpack("zip", (await readFile(artifact.path)).toString("base64")).design, design);
});
test("Primer findings expose actionable diffs and acknowledgments reopen when output changes", async t => {
  const { design: d } = sample(), s = d.scenarios[2], f = s.steps[0], row = f.elements[1];
  assert.equal(grade(d).unacknowledged, 0, "default starter design starts clean");
  assert.equal(breakage(d).status, "unassessed");
  delete row.props;
  row.pipe = '[{"id":12}]\n'; d.baseline = { source: "Known good output", frames: contracts(d) };
  assert.equal(breakage(d).status, "unchanged");
  delete f.elements[0].props;
  f.elements[0].tty = "A new terminal header\n"; assert.equal(breakage(d).status, "unchanged");
  row.pipe = '[{"id":"12"}]\n'; f.exit = 1; d.scenarios.shift();
  const diff = breakage(d);
  assert.equal(diff.status, "at risk");
  assert.match(diff.changes.find(c => c.field === "stdout").reason, /Lost .*number; Added .*string/);
  assert.ok(diff.changes.some(c => c.field === "stdout") && diff.changes.some(c => c.field === "exit") && diff.changes.some(c => c.field === "frame"));
  row.stream = "stderr"; row.pipe = "\x1b[31mred\n";
  f.elements[0].kind = "input"; f.elements[0].flag = "";
  s.criteria = "";
  const result = grade(d);
  assert.ok(result.score < 100);
  const flagFinding = result.findings.find(x => x.ref.endsWith("#prompts"));
  const ansiFinding = result.findings.find(x => x.message.includes("escape sequences"));
  assert.ok(flagFinding && flagFinding.actual && flagFinding.expected && flagFinding.problem);
  assert.ok(ansiFinding && ansiFinding.actual.includes("\\x1b[31m") && ansiFinding.expected === "red\n");
  assert.deepEqual([...new Set(result.checks.map(x => x.status))].sort(), ["failed", "passed", "review"]);
  assert.ok(result.checks.every(x => x.target && x.ref && typeof x.observed === "string" && x.id && x.fingerprint && x.subject));
  assert.ok(breakage(d).changes.some(x => x.field === "stderr"));
  // Verify acknowledgment lifecycle via panel action.
  const panel = await makePanel({ store: library(await temp(t)) }), saved = await panel.dispatch("save_design", {
    id: (await panel.dispatch("get_state")).id, revision: 1, design: d,
  });
  let rep = await panel.dispatch("get_report");
  const beforeUnacked = rep.primer.unacknowledged;
  const targetFinding = rep.primer.findings.find(x => x.ruleId === "pipe-ansi");
  const acked = await panel.dispatch("acknowledge_review", {
    ...saved, findingId: targetFinding.id, fingerprint: targetFinding.fingerprint, status: "deviation", note: "Intentional test deviation",
  });
  rep = await panel.dispatch("get_report");
  assert.equal(rep.primer.unacknowledged, beforeUnacked - 1);
  assert.equal(rep.primer.checks.find(c => c.id === targetFinding.id).acknowledged.status, "deviation");
  // Editing the underlying element invalidates the fingerprint and reopens the finding.
  const current = await panel.dispatch("get_state");
  const edited = current.design.scenarios[1].steps[0].elements[1];
  await panel.dispatch("edit_layer", {
    ...acked, layer: "element", op: "update", parent: current.design.scenarios[1].steps[0].id, target: edited.id,
    values: { pipe: "\x1b[32mgreen\n" },
  });
  const reopened = await panel.dispatch("get_report");
  assert.equal(reopened.primer.checks.find(c => c.id === targetFinding.id)?.acknowledged, undefined);
});
test("agent component edits render Primer colors by default and still accept legacy plain elements", async t => {
  const panel = await makePanel({ store: library(await temp(t)) }), before = await panel.dispatch("get_state");
  const s = before.design.scenarios[0], f = s.steps[0];
  const inserted = await panel.dispatch("edit_layer", { id: before.id, revision: before.revision, layer: "element", op: "insert", parent: f.id,
    values: { kind: "select", props: { question: "Choose a mode", options: ["Ready", "Draft"], selected: 1 }, flag: "--mode" } });
  const next = await panel.dispatch("get_state"), selected = next.design.scenarios[0].steps[0].elements.at(-1);
  assert.match(selected.tty, /\x1b\[1;32m\?\x1b\[0m \x1b\[1mChoose a mode\x1b\[0m/);
  assert.match(selected.tty, /\x1b\[1;36m> Draft\x1b\[0m/);
  assert.equal(selected.pipe, ""); assert.equal(selected.stream, "stderr");
  assert.deepEqual(next.design.scenarios[0].steps[0].elements.slice(0, 2), f.elements);
  const request = { id: next.id, revision: next.revision, layer: "element", op: "update", parent: f.id, target: inserted.added };
  await assert.rejects(panel.dispatch("edit_layer", { ...request, values: { props: { selected: 9 } } }), /Choose an option/);
  const updated = await panel.dispatch("edit_layer", { ...request, values: { props: { selected: 0 } } });
  const saved = await panel.dispatch("get_state");
  assert.match(saved.design.scenarios[0].steps[0].elements.at(-1).tty, /\x1b\[1;36m> Ready\x1b\[0m/);
  assert.deepEqual(unpack("zip", handoff(saved).toString("base64")).design, saved.design);
  // Inserting a default table renders Primer colors (green ID, colored labels, dimmed headers, ISO dates in pipe).
  await panel.dispatch("edit_layer", { id: updated.id, revision: updated.revision, layer: "element", op: "insert", parent: f.id, values: { kind: "table" } });
  const withTable = (await panel.dispatch("get_state")).design.scenarios[0].steps[0].elements.at(-1);
  assert.match(withTable.tty, /\x1b\[0;32m#142\x1b\[0m/);
  assert.match(withTable.tty, /\x1b\[38;2;215;58;74mbug\x1b\[0m/);
  assert.match(withTable.tty, /\x1b\[0;2;4;37mID/);
  assert.match(withTable.pipe, /142\tFix panic when piping output to jq\tbug\t2026-12-01T10:00:00Z/);
  // Legacy plain structured element still validates on load.
  const legacy = newDesign("Legacy");
  legacy.scenarios[0].steps[0].elements.push({ id: key(), kind: "select", tty: "? Pick\n> A\n  B\n", pipe: "", stream: "stderr", flag: "--pick",
    props: { question: "Pick", options: ["A", "B"], selected: 0 } });
  assert.doesNotThrow(() => validate(legacy));
});
test("renderer escapes design input, preserves spaces, and handoff contains portable editable source and artwork", async t => {
  const r = sample(), s = r.design.scenarios[0], f = s.steps[0];
  f.elements[0].tty = "\x1b[31mReady  <script> &\x1b[0m\n";
  const svg = terminalSVG(r.design, s, f), html = issueDocument(r);
  assert.match(svg, /fill="#cd3131".*Ready&#160;&#160;&lt;script&gt;&#160;&amp;/s);
  assert.match(svg, /rx="4"/);
  assert.ok(!html.includes("<script>")); assert.ok(html.startsWith(marker(r.id) + "\n"));
  const path = join(await temp(t), "handoff.zip"); await writeFile(path, handoff(r));
  assert.deepEqual(JSON.parse(execFileSync("unzip", ["-p", path, "design.json"], { encoding: "utf8" })), r);
  const spec = JSON.parse(execFileSync("unzip", ["-p", path, "spec.yaml"]));
  assert.match(spec.scenarios[0].steps[0].expect_screen, /\x1b\[31mReady  <script>/);
  assert.equal(execFileSync("unzip", ["-p", path, `frames/001-${f.id}.svg`], { encoding: "utf8" }), svg);
});
test("default GitHub issues starter demonstrates create, interactive timeline, list, and orthogonal stream views", async t => {
  const doc = newDesign("GitHub issues", true);
  assert.deepEqual(doc.scenarios.map(s => [s.title, s.steps.length]), [
    ["Create an issue with flags", 1],
    ["Create an issue interactively", 4],
    ["List open issues", 1],
  ]);
  assert.equal(grade(doc).unacknowledged, 0);
  assert.equal(doc.behaviorModel.seed.records.issues.length, 3);
  const panel = await makePanel({ store: library(await temp(t)) });
  // Orthogonal Interactive/Non-interactive and All/stdout/stderr modes on scenario 1 (context on stderr, URL on stdout).
  await panel.dispatch("navigate", { interactive: true, stream: "all" });
  const ttyAll = await panel.dispatch("get_preview");
  assert.match(ttyAll.output, /Creating issue in/); assert.match(ttyAll.output, /issues\/143/);
  await panel.dispatch("navigate", { interactive: true, stream: "stderr" });
  const ttyErr = await panel.dispatch("get_preview");
  assert.match(ttyErr.output, /Creating issue in/); assert.doesNotMatch(ttyErr.output, /issues\/143/);
  await panel.dispatch("navigate", { interactive: false, stream: "stdout" });
  const pipeOut = await panel.dispatch("get_preview");
  assert.equal(pipeOut.output, "https://github.com/example.invalid/cli/issues/143\n");
  await panel.dispatch("navigate", { interactive: false, stream: "stderr" });
  assert.equal((await panel.dispatch("get_preview")).output, "");
});
test("legacy issue-list template preserves captured CLI bytes, including independent piped streams", () => {
  const sha = text => createHash("sha256").update(text).digest("hex");
  const doc = newDesign("Captured", "issue-list");
  const empty = sha(""), pipe = "a044976e5aee96ff2cf78149f6d6e5a0b5242ced41ab203fe701c6897a86ed26";
  const captures = [
    ["c8c00a556d555ae8bc6396a5d016c91aa9a1231c91ad394045b5a0156f4bbf4e", pipe, empty],
    ["3fda6377a2e6dc9bfebb974c413db76478cce3a4ef147d9e6212fa227778b81c", pipe, empty],
    ["970ca3c27fb3a9a0aa8903a981c74fbb655777cb42f8722bd8f8d55063765043", empty, empty],
  ];
  assert.deepEqual(doc.scenarios.map(s => {
    const f = s.steps[0]; assert.equal(f.exit, 0);
    return [ansi(f), output(f, "stdout"), output(f, "stderr")].map(sha);
  }), captures);
});
test("prompt redraws and hyperlink framing do not leak escape text or stale screen cells", () => {
  const d = newDesign("Redraw"), s = d.scenarios[0], f = s.steps[0];
  const transcript = "Waiting\r\x1b[2K\x1b[32mDone\x1b[0m\nNext: \x1b]8;;https://example.invalid/path\x07open\x1b]8;;\x1b\\";
  f.elements = [{ id: key(), kind: "text", tty: transcript, pipe: "", stream: "stdout", flag: "" }];
  const svg = terminalSVG(d, s, f);
  assert.doesNotMatch(svg, /Waiting|example\.invalid|2K/);
  assert.match(svg, /fill="#0dbc79">Done/); assert.match(svg, />Next:&#160;open</);
  assert.equal(ansi(f), transcript);
});
test("human and agent edits use the same persistent document and reject stale edits", async t => {
  const store = library(await temp(t)), panel = await makePanel({ store });
  const server = await serve(panel); t.after(server.close);
  async function post(name, args, headers = {}) {
    return fetch(server.url + "actions/" + name, { method: "POST", headers: { "content-type": "application/json",
      "x-studio-request": "1", ...headers }, body: JSON.stringify(args) });
  }
  const first = await (await post("new_design", { title: "Inspection" })).json();
  const v = await panel.dispatch("get_state"), f = v.design.scenarios[0].steps[0];
  assert.equal(v.id, first.id); assert.equal(v.design.title, "Inspection");
  const custom = await panel.dispatch("edit_layer", { ...first, layer: "custom", op: "insert",
    values: { label: "Witness", tty: "ready\n", pipe: "ready\n" } });
  const insert = await post("edit_layer", { id: v.id, revision: custom.revision, op: "insert", layer: "element", parent: f.id,
    values: { kind: custom.added } });
  assert.equal(insert.status, 200);
  const other = await makePanel({ store }, v.id);
  assert.equal((await other.dispatch("get_state")).design.scenarios[0].steps[0].elements[0].tty, "ready\n");
  const stale = await post("save_design", { ...first, design: v.design }); assert.equal(stale.status, 409);
  assert.equal((await post("new_design", { title: "No" }, { origin: "https://example.com" })).status, 403);
  assert.equal((await fetch(new URL("/", server.url))).status, 404);
  assert.equal((await fetch(server.url + "store.mjs")).status, 404);
  await assert.rejects(panel.dispatch("save_design", { ...first, id: "../escape", design: v.design }));
});
function fakeGitHub() {
  const artifacts = [], calls = [];
  let visibility = "PUBLIC", uncertain = false;
  return { artifacts, calls, setVisibility: v => visibility = v, makeUncertain: () => { uncertain = true; },
    gh: async (args, { input } = {}) => {
      if (args[0] === "repo") return JSON.stringify({ visibility });
      if (args[2] === "list") return JSON.stringify(artifacts);
      calls.push(args);
      const create = args[2] === "create", number = create ? artifacts.length + 1 : Number(args[4]);
      const name = args[args.indexOf("--name") + 1];
      artifacts[number - 1] = { number, name, body: input, type: "embedded_html", url: args[3] + "/artifacts/" + number };
      if (uncertain) { uncertain = false; throw new Error("transport uncertain"); }
      return `${create ? "created" : "updated"}\t${number}\t${name}\t\t\n`;
    } };
}
test("issue save creates once, recovers an ambiguous receipt, and edits the same artifact after reopening", async t => {
  const root = await temp(t), gh = fakeGitHub(), issue = "https://github.com/octo/garden/issues/42", r = sample();
  let service = issuePublisher(root, gh.gh);
  let p = await service.prepare(r, issue); assert.equal(gh.calls.length, 0);
  await assert.rejects(service.publish(r, p.token), /full editable source public/);
  assert.equal(gh.calls.length, 0);
  gh.makeUncertain(); await assert.rejects(service.publish(r, p.token, true), /uncertain/);
  service = issuePublisher(root, gh.gh);
  p = await service.prepare(r, issue); assert.equal(p.operation, "update");
  assert.equal((await service.publish(r, p.token, true)).status, "unchanged");
  r.revision++; r.design.title = "Renamed";
  p = await service.prepare(r, issue); const saved = await service.publish(r, p.token, true);
  assert.equal(saved.number, 1); assert.equal(gh.artifacts.length, 1);
  assert.deepEqual(gh.calls.map(c => c[2]), ["create", "edit"]); assert.equal(gh.artifacts[0].name, "Renamed");
  await assert.rejects(service.publish(r, p.token), /preview changed/);
  const other = { ...r, id: key() };
  assert.equal((await service.prepare(other, issue)).operation, "create");
});
test("issue preview is bound to the reviewed revision, remote content and visibility", async t => {
  const gh = fakeGitHub(), client = issuePublisher(await temp(t), gh.gh), r = sample(), issue = "https://github.com/octo/garden/issues/1";
  let p = await client.prepare(r, issue);
  await assert.rejects(client.publish({ ...r, revision: 2 }, p.token), /preview changed/);
  p = await client.prepare(r, issue); gh.setVisibility("PRIVATE");
  await assert.rejects(client.publish(r, p.token, true), /visibility changed/); assert.equal(gh.calls.length, 0);
  p = await client.prepare(r, issue); await client.publish(r, p.token);
  p = await client.prepare(r, issue); gh.artifacts[0].body += "external edit";
  await assert.rejects(client.publish(r, p.token), /changed after preview/);
  gh.artifacts[0].body = "Unrelated artifact"; await assert.rejects(client.prepare(r, issue), /removed or replaced/);
});
test("public artifact review checks referenced repositories again immediately before publication", async t => {
  const gh = fakeGitHub(), r = sample(), issue = "https://github.com/octo/garden/issues/1";
  r.design.brief = "Relates to octo/seed-data#1.";
  let visible = true;
  const client = issuePublisher(await temp(t), async (args, opts) => args[2] === "github.com/octo/seed-data"
    ? JSON.stringify({ visibility: visible ? "PUBLIC" : "PRIVATE" }) : gh.gh(args, opts));
  const p = await client.prepare(r, issue); visible = false;
  await assert.rejects(client.publish(r, p.token, true), /non-public repository/);
  assert.equal(gh.calls.length, 0);
});
test("layers share one undoable history across panels, renderers, clipboard, and exports", async t => {
  const store = library(await temp(t)), panel = await makePanel({ store }), initial = await panel.dispatch("get_state");
  const id = initial.id, [s] = initial.design.scenarios, [f] = s.steps, el = f.elements[1];
  const edit = (revision, op, extra = {}) => panel.dispatch("edit_layer", {
    id, revision, layer: "element", op, parent: f.id, target: el.id, ...extra,
  });
  await panel.dispatch("set_baseline", { id, revision: 1, source: "Captured CLI" });
  await edit(2, "update", { values: { name: "Issue URL", hidden: true } });
  let state = await panel.dispatch("get_state");
  assert.equal(contracts(state.design)[0].stdout, "");
  assert.doesNotMatch(terminalSVG(state.design, s, state.design.scenarios[0].steps[0]), /issues\/143/);
  assert.equal((await panel.dispatch("get_report")).breakage.status, "at risk");
  await edit(3, "update", { values: { locked: true } });
  for (const [op, args] of [["remove", {}], ["move", { index: 0 }], ["update", { values: { hidden: false } }]])
    await assert.rejects(edit(4, op, args), /Unlock/);
  await panel.dispatch("copy_layer", { target: el.id });
  const pasted = await panel.dispatch("paste_layer", { id, revision: 4, parent: f.id });
  assert.notEqual(pasted.added, el.id);
  state = await panel.dispatch("get_state");
  assert.equal(state.design.scenarios[0].steps[0].elements.at(-1).locked, false);
  const reopened = await makePanel({ store }, id);
  await reopened.dispatch("undo", { id, revision: 5 });
  await assert.rejects(panel.dispatch("redo", { id, revision: 5 }), /revision changed/);
  await panel.dispatch("undo", { id, revision: 6 });
  await reopened.dispatch("redo", { id, revision: 7 });
  assert.equal((await store.read(id)).design.scenarios[0].steps[0].elements[1].locked, true);
  await edit(8, "update", { values: { locked: false } });
  await assert.rejects(reopened.dispatch("redo", { id, revision: 9 }), /Nothing to redo/);
  assert.equal((await reopened.dispatch("get_history", { before: 9 }))[0].revision, 8);
  assert.equal((await store.read(id, 1)).design.scenarios[0].steps[0].elements.length, 2);
});
test("a fresh library can open a ZIP or issue artifact without replacing a divergent local copy", async t => {
  const panel = await makePanel({ store: library(await temp(t)) }), r = sample();
  r.design.title = `Titles & <tags> "test"`;
  r.design.scenarios[0].steps[0].holdMs = 750;
  const inputs = [{ format: "zip", source: handoff(r).toString("base64") }, { format: "html", source: issueDocument(r) }];
  for (const input of inputs) {
    assert.deepEqual(unpack(input.format, input.source), r);
    assert.equal((await panel.dispatch("import_handoff", input)).id, r.id);
    assert.deepEqual((await panel.dispatch("get_state")).design, r.design);
  }
  await panel.dispatch("edit_layer", { id: r.id, revision: 1, layer: "design", op: "update", values: { title: "Diverged" } });
  await assert.rejects(panel.dispatch("import_handoff", inputs[0]), /different local revision/);
  assert.notEqual((await panel.dispatch("import_handoff", { ...inputs[1], asCopy: true })).id, r.id);
  assert.throws(() => unpack("zip", Buffer.from("not a ZIP").toString("base64")), /Expected a studio/);
  assert.throws(() => unpack("html", "<html>plain file</html>"), /does not contain/);
});
test("feature export renders Gherkin criteria for each scenario", () => {
  const doc = newDesign("GitHub issues", true);
  const out = feature(doc);
  assert.match(out, /^Feature: GitHub issues/);
  assert.match(out, /Scenario: Create an issue interactively/);
});
test("live probes cannot inherit an organization, host, scenario or credentials from the user session", () => {
  const opts = { scenario: "review-loop", model: "selected-model", host: "github.com", organization: "fixture-org" };
  const env = { GH_EVAL_HOST: "github.com", GH_EVAL_ORG: "fixture-org", GH_EVAL_TOKEN: "synthetic-user", GH_EVAL_ACTOR_TOKEN: "synthetic-actor",
    COPILOT_GITHUB_TOKEN: "synthetic-model" };
  for (const [options, settings] of [[{ ...opts, organization: "elsewhere" }, env], [opts, { ...env, GH_EVAL_ORG: "" }],
    [opts, { ...env, GH_EVAL_TOKEN: "", GH_TOKEN: "not-an-eval-credential" }], [{ ...opts, scenario: "../other" }, env]])
    assert.throws(() => liveOptions(options, ["review-loop"], settings));
  const args = liveOptions(opts, ["review-loop"], env); assert.ok(!args.includes("--design-probe")); assert.match(args[2], /\/bin\/gh$/);
});
test("the write-only access form grants only the selected backend and panel; enabling does not start a trial", async t => {
  const store = library(await temp(t)), calls = [];
  const evals = { setup: async () => ({ harness: [], live: [], mock: { missing: [] } }), list: async () => [],
    start: async (_r, _s, _m, options) => { calls.push(options); return { status: "running" }; } };
  const panel = await makePanel({ store, evals }), other = await makePanel({ store, evals }), server = await serve(panel);
  t.after(server.close);
  const { id, revision, design } = await panel.dispatch("get_state"), scenario = design.scenarios[0].id;
  const base = { id, revision, scenario, approved: true }, model = "test-control", modelToken = "synthetic-model-access";
  const live = { kind: "live", enabled: true, organization: "fixture-org", subscriber: "synthetic-subscriber", actor: "synthetic-reviewer" };
  const liveRun = { ...base, model, event: "review-loop", backend: "live", host: "github.com", organization: live.organization };
  const origin = new URL(server.url).origin, status = p => p.dispatch("get_eval_setup").then(v => v.access);
  const form = (data, originHeader) => fetch(server.url + "trial-access", { method: "POST", headers: {
    "content-type": "application/json", "x-studio-request": "1", ...(originHeader ? { origin: originHeader } : {}),
  }, body: JSON.stringify(data) });
  const on = { kind: "model", enabled: true, modelToken };
  assert.equal((await form(on, "https://example.invalid")).status, 403);
  assert.equal((await form(on)).status, 403);
  await assert.rejects(panel.dispatch("trial-access", on), /Unknown studio action/);
  assert.equal((await form({ ...on, modelToken: "a".repeat(20000) }, origin)).status, 413);
  assert.equal((await form(on, origin)).status, 200);
  assert.equal((await form({ ...live, actor: live.subscriber }, origin)).status, 400);
  assert.equal((await status(panel)).live, null);
  assert.equal((await form(live, origin)).status, 200);
  assert.deepEqual(await status(panel), { modelEnabled: true, modelSupplied: true, modelSource: "token",
    live: { host: "github.com", organization: "fixture-org", separateFixture: false } });
  assert.deepEqual(await status(other), { modelEnabled: false, modelSupplied: false, live: null });
  await assert.rejects(other.dispatch("run_eval", { ...base, model }), /Enable model/);
  await assert.rejects(panel.dispatch("run_event_eval", { ...liveRun, organization: "other-org" }), /exact/);
  assert.equal(calls.length, 0);
  await panel.dispatch("run_eval", { ...base, model });
  assert.deepEqual(calls.pop().credentials, { COPILOT_GITHUB_TOKEN: modelToken });
  await panel.dispatch("run_event_eval", liveRun);
  const { credentials } = calls.pop();
  assert.equal(credentials.GH_EVAL_TOKEN, live.subscriber); assert.equal(credentials.GH_EVAL_FIXTURE_TOKEN, live.actor);
  const off = kind => form({ kind, enabled: false }, origin);
  await off("model"); await assert.rejects(panel.dispatch("run_eval", { ...base, model }), /Enable model/);
  assert.equal((await status(panel)).modelSupplied, true);
  await off("live"); assert.deepEqual(await status(panel), await status(other));
  await panel.dispatch("tutorial", { op: "start" });
  assert.equal((await form(on, origin)).status, 400);
  await assert.rejects(panel.dispatch("run_eval_suite", base), /Exit practice/);
  await panel.dispatch("tutorial", { op: "exit" });
  await other.configureAccess(on); await other.dispose();
  assert.equal((await status(other)).modelSupplied, false);
  assert.equal((await store.read(id)).revision, revision);
  const publicState = JSON.stringify([await panel.dispatch("get_state"), await status(panel), issueDocument(await store.read(id))]);
  for (const secret of [modelToken, live.subscriber, live.actor]) assert.ok(!publicState.includes(secret));
});
test("live preflight reads the authorized organization as each identity and rejects two tokens for the same viewer", async () => {
  const env = { GH_EVAL_ORG: "fixture-org", GH_EVAL_TOKEN: "subscriber", GH_EVAL_ACTOR_TOKEN: "reviewer", GH_EVAL_FIXTURE_TOKEN: "manager" };
  const calls = [];
  const request = (same = false, scopes = "repo, read:org") => async (url, opts) => {
    assert.equal(url, "https://api.github.com/graphql"); assert.equal(opts.redirect, "error");
    const body = JSON.parse(opts.body); assert.match(body.query, /^query /); assert.deepEqual(body.variables, { org: env.GH_EVAL_ORG });
    const who = opts.headers.authorization.split(" ")[1]; calls.push(who);
    return { ok: true, headers: new Headers({ "x-oauth-scopes": scopes }),
      json: async () => ({ data: { viewer: { id: same ? "one-account" : who }, organization: { id: "org" } } }) };
  };
  await verifyLiveAccounts(env, request()); assert.deepEqual(calls.sort(), ["manager", "reviewer", "subscriber"]);
  await assert.rejects(verifyLiveAccounts(env, request(true)), /different GitHub identities/);
  await assert.rejects(verifyLiveAccounts(env, request(false, "read:user")), /repo and read:org/);
});
