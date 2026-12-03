import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { privateDirectory, studioHome } from "./library.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const digest = data => createHash("sha256").update(data).digest("hex");
const executable = new Set(["run-evals", "evals/run", "evals/cleanup", "evals/replay", "evals/smoke"]);
export const maxSourceBytes = 192 * 1024;

export function decodePart(text) {
  const compressed = Buffer.from(text, "base64");
  if (text.length > 2 * maxSourceBytes || compressed.toString("base64") + "\n" !== text) throw new Error("Invalid source encoding.");
  const {buffer, engine} = inflateSync(compressed, {info:true, maxOutputLength:maxSourceBytes});
  if (engine.bytesWritten !== compressed.length) throw new Error("Unexpected data following the source stream.");
  return buffer;
}

async function existsDirectory(path) {
  try {
    if (!(await lstat(path)).isDirectory()) throw new Error(`Not a regular directory: ${path}`);
    return true;
  } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

// The folder installer transports source, not a Git checkout or Unix modes.
// Build and install dependencies only in the private, version-specific copy.
export async function prepareRuntime(folder = here, home = studioHome()) {
  const manifest = await readFile(join(folder, "sources.json"));
  const {version, encoding, parts} = JSON.parse(manifest);
  if (version !== 1 || encoding !== "zlib-base64" || !Array.isArray(parts) || !parts.length || parts.length > 64) throw new Error("Invalid Studio source manifest.");
  const files = new Map();
  for (const [i, part] of parts.entries()) {
    const raw = await readFile(join(folder, "sources", `${i + 1}.zlib.b64`), "utf8");
    let data;
    try { data = decodePart(raw); }
    catch (error) { throw new Error(`Invalid Studio source part ${i + 1}. Reinstall the complete folder.`, {cause:error}); }
    if (digest(data) !== part.sha256) throw new Error(`Studio source part ${i + 1} does not match the manifest. Reinstall the complete folder.`);
    const entries = JSON.parse(data);
    if (!Array.isArray(part.paths) || !Array.isArray(entries) || entries.length !== part.paths.length) throw new Error("Invalid Studio source inventory.");
    for (const [index, [name, text]] of entries.entries()) {
      if (typeof name !== "string" || name !== part.paths[index] || files.has(name) ||
          !name.split("/").every(p => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p)) ||
          typeof text !== "string") throw new Error("Invalid Studio source entry.");
      files.set(name, text);
    }
  }
  const base = await privateDirectory(join(home, "cli-design-studio"));
  const cache = await privateDirectory(join(base, "runtime"));
  const id = digest(manifest), dest = join(cache, id);
  async function checkReady() {
    if ((await readFile(join(dest, "ready"), "utf8")) !== id) throw new Error(`Incomplete Studio runtime: ${dest}`);
    const physical = await realpath(dest);
    for (const [name, text] of files) {
      const path = join(physical, name);
      if (await realpath(path) !== path || !(await lstat(path)).isFile() || !(await readFile(path)).equals(Buffer.from(text)))
        throw new Error(`Cached Studio source differs from the release: ${name}. Move the affected runtime directory aside and reopen Studio.`);
    }
    return dest;
  }
  if (await existsDirectory(dest)) return checkReady();
  const temp = await mkdtemp(join(cache, "prepare-"));
  try {
    for (const [name, text] of files) {
      const path = join(temp, name);
      await mkdir(dirname(path), {recursive:true, mode:0o700});
      await writeFile(path, text, {flag:"wx", mode:executable.has(name) ? 0o700 : 0o600});
    }
    await writeFile(join(temp, "ready"), id, {flag:"wx", mode:0o600});
    try { await rename(temp, dest); }
    catch (error) {
      if (!["EEXIST","ENOTEMPTY"].includes(error.code) || !await existsDirectory(dest)) throw error;
    }
    return await checkReady();
  } finally { await rm(temp, {recursive:true, force:true}); }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== "--path") throw new Error("Usage: node runtime.mjs --path");
    console.log(await prepareRuntime());
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
