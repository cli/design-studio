import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { library } from "../store.mjs";
import { openLibrary } from "../../../../install/cli-design-studio-canvas/library.mjs";
import { prepareRuntime } from "../../../../install/cli-design-studio-canvas/runtime.mjs";

const release = fileURLToPath(new URL("../../../../install/cli-design-studio-canvas/", import.meta.url));
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "studio-install-test-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

test("a folder-only install stays read-only while the editor, operator skill and runner work outside a checkout", async t => {
  const home = await temporary(t), installed = join(home, "extensions", "cli-design-studio-canvas");
  await cp(release, installed, {recursive:true});
  async function inventory() {
    const hashes = {};
    for (const name of (await readdir(installed, {recursive:true})).sort()) {
      const path = join(installed, name), info = await lstat(path);
      if (info.isDirectory()) continue;
      assert.ok(info.isFile()); await chmod(path, 0o644);
      hashes[name] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
    return hashes;
  }
  const before = await inventory();
  const [cache, concurrent] = await Promise.all([prepareRuntime(installed, home), prepareRuntime(installed, home)]);
  assert.equal(cache, concurrent);
  assert.equal(cache, join(home, "cli-design-studio", "runtime", basename(cache)));
  for (const name of ["run-evals", "evals/run"]) assert.ok((await lstat(join(cache, name))).mode & 0o100);
  const {joinStudio} = await import(pathToFileURL(join(cache, "src/canvas/editor/provider.mjs")));
  const manifest = JSON.parse(await readFile(join(installed, "extension.json"), "utf8"));
  const [advertised] = manifest.canvases;
  let options, reads = 0;
  const model = { getCurrent: async () => { reads++; return {modelId:"fixture/session-model", providerId:"not-for-the-panel"}; } };
  class CanvasError extends Error { constructor(code, message) { super(message); this.code = code; } }
  await joinStudio({CanvasError, createCanvas:x=>x, joinSession: async config => {
    if ("skills" in config) throw Error("Session option 'skills.directories' is not available to extension connections.");
    options = config; return {rpc:{model}};
  }}, advertised, join(installed, "skills"), () => openLibrary(home));
  const skill = join(installed, "skills", "cli-design-studio");
  const instructions = await readFile(join(skill, "SKILL.md"), "utf8");
  for (const [,file] of instructions.matchAll(/\]\(((?:references|examples)\/[^)#]+)\)/g)) assert.ok((await lstat(join(skill, file))).isFile());
  const [canvas] = options.canvases.definitions, instanceId = "installed";
  const {open, onClose, actions, ...metadata} = canvas;
  assert.deepEqual({...metadata, actions:actions.map(({handler, ...action}) => action)}, advertised);
  const opened = await open({instanceId, input:{}}); t.after(() => onClose({instanceId}));
  assert.equal((await fetch(new URL("behavior.mjs", opened.url))).status, 200);
  const action = (name, input = {}) => actions.find(a => a.name === name).handler({instanceId, input});
  assert.equal((await action("get_operator_guide")).content, instructions);
  const example = await action("get_operator_guide", {topic:"behaviorExample"});
  assert.deepEqual(JSON.parse(example.content), JSON.parse(await readFile(join(skill, example.file), "utf8")));
  await assert.rejects(action("get_operator_guide", {topic:"../artifacts"}), /Invalid topic/);
  const {id, revision} = await action("get_state");
  await action("get_eval_setup", {includeModel:false}); assert.equal(reads, 0);
  const setup = await action("get_eval_setup");
  assert.equal(setup.defaultModel, "fixture/session-model"); assert.equal(reads, 1);
  assert.ok(!JSON.stringify(setup).includes("not-for-the-panel"));
  model.getCurrent = async () => ({modelId:"auto"});
  const routed = await action("get_eval_setup");
  assert.equal(routed.defaultModel, "auto"); assert.match(routed.modelHint, /routing/);
  model.getCurrent = async () => { throw Error("not-for-the-panel"); };
  const unavailable = await action("get_eval_setup");
  assert.equal(unavailable.defaultModel, ""); assert.match(unavailable.modelHint, /could not read/i);
  assert.ok(!JSON.stringify(unavailable).includes("not-for-the-panel"));
  delete model.getCurrent;
  assert.equal((await action("get_eval_setup")).defaultModel, "");
  assert.match((await action("get_preview")).svg, /<svg/);
  const zip = await action("export_design", {id, revision, format:"zip"});
  assert.ok(zip.path.startsWith(join(home, "cli-design-studio", "artifacts", "exports") + "/"));
  assert.equal((await readFile(zip.path)).readUInt32LE(0), 0x04034b50);
  assert.deepEqual(await inventory(), before);
  await writeFile(join(cache, "src/canvas/editor/provider.mjs"), "// modified");
  await assert.rejects(prepareRuntime(installed, home), /cached Studio source differs/i);
  await writeFile(join(installed, "sources", "1.zlib.b64"), "incomplete");
  await assert.rejects(prepareRuntime(installed, home), /Invalid Studio source part/);
});

test("Studio opens its own library and leaves earlier test designs untouched", async t => {
  const home = await temporary(t), old = join(home, "extensions", "cli-design-studio", "artifacts");
  const current = join(home, "cli-design-studio", "artifacts"), previous = library(old);
  const oldDesign = await previous.initial();
  assert.equal(await openLibrary(home), current);
  assert.deepEqual(await library(current).list(), []);
  const fresh = await library(current).initial();
  assert.notEqual(fresh.id, oldDesign.id);
  assert.deepEqual(await library(await openLibrary(home)).read(fresh.id), fresh);
  assert.deepEqual(await previous.read(oldDesign.id), oldDesign);
  const other = await temporary(t), base = join(other, "cli-design-studio");
  await mkdir(base, {mode:0o700}); await symlink(old, join(base, "artifacts"), "dir");
  await assert.rejects(openLibrary(other), /not a link/);
});
