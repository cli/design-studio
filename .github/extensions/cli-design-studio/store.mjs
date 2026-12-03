import { link, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { check, key, newDesign, StudioError, validate } from "./model.mjs";
import { validPanes } from "./panes.mjs";

export const docId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export async function writePrivateJson(path, data) {
  const tmp = `${path}.${key()}.tmp`;
  try { await writeFile(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 }); await rename(tmp, path); }
  catch (e) { if (e.code !== "EEXIST") await rm(tmp, { force: true }); throw e; }
}
export function library(root) {
  const docs = join(root, "designs");
  const layoutFile = join(root, "editor-layout.json");
  let layoutQueue = Promise.resolve();
  async function readLayout() {
    let data;
    try { data = await readFile(layoutFile, "utf8"); }
    catch (e) { if (e.code === "ENOENT") return {}; throw e; }
    const prefs = JSON.parse(data); check(validPanes(prefs), "Invalid saved editor layout.");
    return prefs;
  }
  function writeLayout(patch) {
    const write = layoutQueue.then(async () => {
      if (patch === null) { await rm(layoutFile, { force: true }); return {}; }
      check(validPanes(patch), "Invalid editor pane setting.");
      const prefs = { ...await readLayout(), ...patch };
      await writePrivateJson(layoutFile, prefs);
      return prefs;
    });
    layoutQueue = write.then(() => {}, () => {}); return write;
  }
  function dir(id) {
    check(typeof id === "string" && docId.test(id), "Invalid design ID.");
    return join(docs, id);
  }
  async function revisions(id) {
    let files;
    try { files = await readdir(dir(id)); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
    return files.filter(f => /^[1-9]\d*\.json$/.test(f)).map(f => Number(f.split(".")[0])).sort((a, b) => b - a);
  }
  async function load(id, revision) {
    if (revision === undefined) revision = (await revisions(id))[0];
    check(Number.isSafeInteger(revision) && revision > 0, "Design or revision not found.", 404);
    let file;
    try { file = await readFile(join(dir(id), `${revision}.json`), "utf8"); }
    catch (e) { if (e.code === "ENOENT") throw new StudioError("Revision not found.", 404); throw e; }
    const record = JSON.parse(file);
    validate(record.design);
    check(record.id === id && record.revision === revision, "Invalid stored revision.", 500);
    const { history = { label: "Saved revision", undo: revision > 1 ? revision - 1 : null, redo: null }, ...snapshot } = record;
    return { snapshot, history };
  }
  const read = async (id, revision) => (await load(id, revision)).snapshot;
  const history = async (id, revision) => (await load(id, revision)).history;
  async function save(id, expected, design, label = "Save design", links = { undo: expected || null, redo: null }) {
    validate(design); check(Number.isSafeInteger(expected) && expected >= 0, "Supply the revision you edited.");
    const folder = dir(id);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const current = (await revisions(id))[0] ?? 0;
    const conflict = "Another editor saved a revision. Reload before applying your changes.";
    check(expected === current, conflict, 409);
    const record = { id, revision: expected + 1, savedAt: new Date().toISOString(), design };
    const temp = join(folder, key() + ".tmp");
    await writeFile(temp, JSON.stringify({ ...record, history: { label, ...links } }), { flag: "wx", mode: 0o600 });
    try {
      // Publishing an immutable revision by hard link also arbitrates writers
      // in other Copilot sessions. No partially written revision is visible.
      await link(temp, join(folder, `${record.revision}.json`));
    } catch (e) { if (e.code === "EEXIST") throw new StudioError(conflict, 409); throw e; }
    finally { await unlink(temp); }
    return record;
  }
  async function travel(id, expected, direction) {
    const head = await load(id, expected), target = head.history[direction];
    check(target, `Nothing to ${direction}.`, 409);
    const prior = await load(id, target);
    // Both directions append revisions. Other panels retain their conflict
    // guard and a new edit after undo naturally starts a different branch.
    const links = direction === "undo" ? { undo: prior.history.undo, redo: expected } : { undo: expected, redo: prior.history.redo };
    return save(id, expected, prior.snapshot.design, `${direction === "undo" ? "Undo" : "Redo"} to revision ${target}`, links);
  }
  async function log(id, before = Infinity) {
    const numbers = (await revisions(id)).filter(n => n < before).slice(0, 30);
    return Promise.all(numbers.map(async n => {
      const { snapshot, history } = await load(id, n);
      return { revision: n, label: history.label, savedAt: snapshot.savedAt };
    }));
  }
  async function list() {
    await mkdir(docs, { recursive: true, mode: 0o700 });
    const entries = await readdir(docs, { withFileTypes: true });
    const result = await Promise.all(entries.filter(e => e.isDirectory() && docId.test(e.name)).map(async e => {
      const [n] = await revisions(e.name);
      if (!n) return null;
      const { id, revision, savedAt, design } = await read(e.name, n);
      return { id, title: design.title, revision, savedAt };
    }));
    return result.filter(Boolean).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }
  async function initial() {
    const [first] = await list();
    if (first) return read(first.id);
    // Independent libraries start with independent example identities.
    const seed = join(root, "first-design"), tmp = join(root, `${key()}.tmp`);
    await writeFile(tmp, key(), { flag: "wx", mode: 0o600 });
    try { await link(tmp, seed); } catch (e) { if (e.code !== "EEXIST") throw e; }
    finally { await unlink(tmp); }
    const starterId = await readFile(seed, "utf8");
    try { return await save(starterId, 0, newDesign("Issue list example", true)); }
    catch (e) { if (e.status === 409) return read(starterId); throw e; }
  }
  return { root, read, save, list, initial, revisions, history, travel, log, readLayout, writeLayout };
}
