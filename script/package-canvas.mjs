import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { decodePart, maxSourceBytes } from "../install/cli-design-studio-canvas/runtime.mjs";
import { studioDeclaration } from "../.github/extensions/cli-design-studio/actions.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const folder = join(root, "install/cli-design-studio-canvas");
const editor = ".github/extensions/cli-design-studio/";
const operator = editor + "skills/cli-design-studio/";
const check = process.argv[2] === "--check";
if (process.argv.length !== (check ? 3 : 2)) throw new Error("Usage: node script/package-canvas.mjs [--check]");

// Only reviewed source paths belong in the download. Never walk a user's
// install, data, build products, node_modules or working-tree fixture data.
const exact = new Set(["run-evals", "skills/gh/SKILL.md", "script/build-cli.mjs", "script/upstream.json",
  "evals/run", "evals/cleanup", "evals/replay", "evals/smoke", "evals/package.json", "evals/package-lock.json", "evals/tsconfig.json"]);
function runtimePath(path) {
  if (path.startsWith(editor)) {
    const name = path.slice(editor.length);
    return /^[\w-]+\.(mjs|css|html|svg)$/.test(name) && name !== "extension.mjs" ? `src/canvas/editor/${name}` : null;
  }
  if (exact.has(path) || /^evals\/ghmock\/[\w.-]+\.(?:mjs|mts|sb)$/.test(path) ||
      /^evals\/designcli\/[\w-]+\.go$/.test(path) ||
      /^evals\/src\/[\w/-]+\.ts$/.test(path) ||
      /^evals\/suites\/events\/[\w-]+\/eval\.yml$/.test(path) ||
      /^script\/ghmock\/(?:go\.(?:mod|sum)|[\w-]+\.go)$/.test(path) && !path.endsWith("_test.go")) return path;
  return null;
}

const tracked = execFileSync("git", ["ls-files", "-z"], {cwd:root, encoding:"utf8"}).split("\0").filter(Boolean);
const expected = new Map(), parts = [], decoded = new Map();
for (const name of ["extension.mjs", "library.mjs", "runtime.mjs"]) expected.set(name, null);
// The same declaration is advertised before launch and registered on open.
// The version spelling also supports hosts predating schemaVersion.
const activation = Buffer.from(JSON.stringify({version:1, initialization:"module", canvases:[studioDeclaration]}, null, 2) + "\n");
expected.set("extension.json", activation);
let entries = [], size = 0;
function finishPart() {
  if (!entries.length) return;
  const json = Buffer.from(JSON.stringify(entries));
  // The folder and gist transports carry text. Keep a plain inventory and
  // use a standard encoding instead of requiring binary downloads or Git modes.
  const data = Buffer.from(deflateSync(json, {level:9}).toString("base64") + "\n");
  parts.push({sha256:createHash("sha256").update(json).digest("hex"), paths:entries.map(([path]) => path)});
  const name = `sources/${parts.length}.zlib.b64`;
  expected.set(name, data);
  decoded.set(name, json);
  entries = []; size = 0;
}
for (const path of tracked.sort()) {
  const target = runtimePath(path);
  const guide = path.startsWith(operator) && /^(?:SKILL\.md|references\/[\w-]+\.md|examples\/[\w-]+\.(?:json|feature))$/.test(path.slice(operator.length));
  const plain = path === "LICENSE" ? path : guide ? path.slice(editor.length) : null;
  if (!plain && !target) continue;
  const source = join(root, path);
  if (!(await lstat(source)).isFile()) throw new Error(`Package inputs must be regular files: ${path}`);
  const bytes = await readFile(source);
  if (plain) { expected.set(plain, bytes); continue; }
  const text = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes);
  const entry = [target, text], n = Buffer.byteLength(JSON.stringify(entry)) + 2;
  if (n + 4 > maxSourceBytes) throw new Error(`Source is too large for one download part: ${path}`);
  if (size + n + 4 > maxSourceBytes) finishPart();
  entries.push(entry); size += n;
}
finishPart();
expected.set("sources.json", Buffer.from(JSON.stringify({version:1, encoding:"zlib-base64", parts}, null, 2) + "\n"));
if (!tracked.includes(editor + "provider.mjs") || !expected.has("skills/cli-design-studio/SKILL.md"))
  throw new Error("The provider and bundled operator skill must be tracked before packaging.");

async function inspect(dir, prefix = "") {
  for (const item of await readdir(dir, {withFileTypes:true})) {
    const name = prefix + item.name;
    if (item.isDirectory() && [...expected.keys()].some(path => path.startsWith(name + "/"))) {
      await inspect(join(dir, item.name), name + "/");
    } else if (!item.isFile() || !expected.has(name)) {
      throw new Error(`Unexpected file or directory in the public install folder: ${name}. Remove it from the release before packaging.`);
    }
  }
}
await inspect(folder);
const projectManifest = join(root, editor, "extension.json");
if (check) {
  if (!(await readFile(projectManifest)).equals(activation)) throw new Error("Stale project extension.json. Run node script/package-canvas.mjs.");
} else await writeFile(projectManifest, activation);
for (const [name, bytes] of expected) {
  const path = join(folder, name);
  if (!bytes) {
    if (!(await lstat(path)).isFile()) throw new Error(`Missing package entry: ${name}`);
  } else if (check) {
    const data = await readFile(path);
    // zlib versions can encode identical input differently. Check every
    // decoded byte and reject non-canonical base64 or trailing data.
    const matches = decoded.has(name) ? decodePart(data.toString("utf8")).equals(decoded.get(name)) : data.equals(bytes);
    if (!matches) throw new Error(`Stale package file: ${name}. Run node script/package-canvas.mjs.`);
  } else {
    await mkdir(dirname(path), {recursive:true});
    await writeFile(path, bytes);
  }
}
console.log(`${check ? "Verified" : "Prepared"} ${expected.size} files for the canvas folder installer.`);
