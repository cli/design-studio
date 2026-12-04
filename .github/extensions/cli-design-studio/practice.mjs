import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { check, contracts, key, makeElement, makeScenario, makeStep, newDesign, palette } from "./model.mjs";
import { library } from "./store.mjs";
import { lesson } from "./lesson.mjs";

export async function practiceSession(root) {
  const seenFile = join(root, "tutorial-v1.seen");
  let welcome = true, practice;
  try { check((await readFile(seenFile, "utf8")) === "1\n", "Invalid tutorial preference."); welcome = false; }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  const status = () => practice ? { status: "active", index: practice.index, step: lesson[practice.index]?.id ?? "complete",
    layer: practice.layer ?? null, total: lesson.length } : { status: welcome ? "welcome" : "idle" };
  async function remember() {
    try { await writeFile(seenFile, "1\n", { flag: "wx", mode: 0o600 }); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    welcome = false;
  }
  async function start() {
    check(!practice, "The tutorial is already running.", 409);
    const dir = await mkdtemp(join(tmpdir(), "gh-design-practice-")), store = library(dir);
    try {
      const design = newDesign("Studio practice");
      design.scenarios[0].title = "Read the seed list";
      Object.assign(design.scenarios[0].steps[0], { title: "First terminal frame", send: "gh seed list" });
      const draft = makeScenario("Create a draft"), text = makeElement(palette.find(e => e.kind === "text"));
      text.id = "practice-text"; draft.id = "practice-draft";
      Object.assign(draft.steps[0], {id:"practice-choice",title:"Choose mode",send:"gh pr create",exit:null,holdMs:750,elements:[text]});
      const done = makeStep("Draft created"), result = makeElement(palette.find(e => e.kind === "text"));
      result.tty = result.pipe = "Draft created\n";
      Object.assign(done,{id:"practice-done",send:"Draft",holdMs:750,elements:[result]});
      draft.steps.push(done); design.scenarios.push(draft);
      design.baseline = { source: "Empty practice frame", frames: contracts(design) };
      const record = await store.save(key(), 0, design, "Start practice");
      practice = { dir, index: 0 }; return { store, record };
    } catch (e) { await rm(dir, { recursive: true, force: true }); throw e; }
  }
  function observe(name, input, result) {
    if (!practice) return false;
    const step = lesson[practice.index]?.id;
    let done = false;
    if (step === "scenario") done = name === "navigate" && input.scenario === "practice-draft";
    else if (step === "frame") done = name === "navigate" && input.step === "practice-choice";
    else if (step === "add" && name === "edit_layer" && input.parent === "practice-choice" && input.layer === "element" && input.op === "insert" && input.values?.kind === "select") {
      practice.layer = result.added; done = true;
    } else if (step === "configure") done = name === "edit_layer" && input.target === practice.layer && input.values?.props?.options?.includes("Draft");
    else if (step === "layer") done = name === "navigate" && input.element === practice.layer;
    else if (step === "type") done = name === "navigate" && input.tool === "type";
    else if (step === "pick") done = name === "navigate" && input.element === "practice-text" && input.tool === "type";
    else if (step === "write") done = name === "edit_layer" && input.op === "update" && input.target === "practice-text" &&
      typeof input.values?.tty === "string" && input.values.tty.trim() && input.values.tty !== "Output\n";
    else if (step === "hide") done = name === "edit_layer" && input.target === practice.layer && input.values?.hidden === true;
    else if (step === "undo") done = name === "undo";
    else if (step === "play") done = name === "navigate" && input.playing === true;
    else if (step === "watch") done = name === "navigate" && !result.playing && result.step === "practice-done";
    else if (step === "pipe") done = name === "navigate" && (input.mode === "stdout" || input.interactive === false || input.stream === "stdout");
    else if (step === "review") done = name === "navigate" && input.tab === "review";
    else if (step === "exports") done = name === "navigate" && input.tab === "exports";
    else if (step === "zip") done = name === "export_design" && input.format === "zip";
    if (done) practice.index++;
    return Boolean(done);
  }
  async function cleanup() {
    if (practice) { await rm(practice.dir, { recursive: true, force: true }); practice = null; }
  }
  return { status, start, observe, remember, cleanup, offer() { check(!practice, "Exit the current tutorial first."); welcome = true; } };
}
