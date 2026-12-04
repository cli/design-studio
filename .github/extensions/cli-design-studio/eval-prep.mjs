import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { check } from "./model.mjs";
import { helper, mockSetup, schemas } from "../../../evals/ghmock/transport.mjs";
export { mockSetup };

export const checkout = fileURLToPath(new URL("../../../", import.meta.url)), directory = join(checkout, "evals");
export const vally = join(directory, "node_modules/.bin/vally"), reviewer = join(directory, "dist/graders/copilot-review.js");
export const candidate = join(checkout, "bin/gh");
export const designCandidate = join(checkout, "bin/gh-design");
export async function prepareDesignCandidate(downloads) {
  await regularOrAbsent(designCandidate);
  if (await available(designCandidate,constants.X_OK)) return;
  await mkdir(join(checkout,"bin"),{recursive:true});
  await buildCLI("design", downloads);
}
export async function available(path, mode = constants.R_OK) {
  try { await access(path, mode); return true; }
  catch (e) { if (["ENOENT", "ENOTDIR", "EACCES"].includes(e.code)) return false; throw e; }
}
function setupEnvironment(env = {}) {
  const clean = Object.fromEntries(["PATH", "GIT_EXEC_PATH", "SystemRoot", "TEMP", "USERPROFILE", "LOCALAPPDATA", "NODE_EXTRA_CA_CERTS"]
    .filter(k => process.env[k]).map(k => [k, process.env[k]]));
  return { ...clean, HOME: homedir(), TMPDIR: tmpdir(), ...env };
}
export async function prepareTool(program, args, { cwd, env = {} }, run = promisify(execFile)) {
  try {
    await run(program, args, { cwd, env: setupEnvironment(env), timeout: 360000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  } catch (e) {
    if (e.code === "ENOENT") throw new Error(`${program} is not installed or is unavailable to the app. No trial ran.`);
    const detail = (e.stderr || e.stdout || e.signal || String(e.code)).trim().slice(-800);
    if (program === "npm" && /\b(?:ENOTCONN|ENETUNREACH|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTCACHED)\b/.test(detail))
      throw new Error("The eval packages are not cached and the package registry could not be reached. Retry the run when connected.");
    if (program === "npm" && /\bE404\b/.test(detail)) {
      const pkg = /\/-\/([\w.-]+)-(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.tgz/.exec(detail);
      throw new Error(`The package registry could not provide ${pkg ? `${pkg[1]}@${pkg[2]}` : "a dependency pinned by the eval suite"}. No package version was substituted. Retry when the package is available.`);
    }
    throw new Error(`Could not prepare the eval tools with ${program}: ${detail}`);
  }
}
export const goEnvironment = downloads => ({
  GOENV: "off", GOWORK: "off", GOFLAGS: "-mod=readonly", GOPROXY: downloads ? "https://proxy.golang.org" : "off",
  GOSUMDB: downloads ? "sum.golang.org" : "sum.golang.org file:///dev/null", GIT_TERMINAL_PROMPT: "0",
});
export async function regularOrAbsent(path) {
  try { check((await lstat(path)).isFile(), "Only regular executables are supported in bin/."); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
}
export async function prepareCandidate(downloads) {
  await regularOrAbsent(candidate);
  if (await available(candidate, constants.X_OK)) return;
  await mkdir(join(checkout, "bin"), { recursive: true });
  await buildCLI("implementation", downloads);
}
export const nodeBinary = (execPath = process.execPath) => /(?:^|[\\/])node(?:\.exe)?$/i.test(execPath) ? execPath : "node";
const buildCLI = (target, downloads) => prepareTool(nodeBinary(), [
  join(checkout,"script/build-cli.mjs"), "--target", target, ...(downloads ? ["--allow-downloads"] : []),
], {cwd:checkout});
async function npmRegistry() {
  // Honor an installed registry mirror without passing npm credentials or a
  // user's npmrc to the installer. Read just the registry, not the config dump.
  try {
    const { stdout } = await promisify(execFile)("npm", ["config", "get", "registry"], {
      cwd: homedir(), env: setupEnvironment(), timeout: 10000, maxBuffer: 8192, windowsHide: true,
    });
    const url = new URL(stdout.trim());
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch { /* Do not surface arbitrary npm output or a URL that could contain credentials. */ }
  throw new Error("A credential-free HTTPS npm registry is required to prepare the eval packages.");
}
export async function prepareModelRunner(downloads, { has = available, run = prepareTool, cwd = directory, registry = npmRegistry } = {}) {
  const built = join(cwd, "dist/backends/design-world.js"), tsc = join(cwd, "node_modules/typescript/bin/tsc"), graph=join(cwd,"node_modules/graphql/package.json");
  const runner = join(cwd, "node_modules/.bin/vally"), review = join(cwd, "dist/graders/copilot-review.js");
  if (await has(runner) && await has(review) && await has(built) && await has(graph)) return;
  if (!await has(runner) || !await has(tsc) || !await has(graph)) {
    check(downloads, "This run needs the locked eval packages. Approve automatic preparation and run again.");
    const env = { npm_config_userconfig: process.platform === "win32" ? "NUL" : "/dev/null", npm_config_registry: await registry() };
    await run("npm", ["ci", "--include=dev", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd, env });
  }
  await run("node", [tsc, "--project", join(cwd, "tsconfig.json")], { cwd });
  check(await has(runner) && await has(review) && await has(built), "Eval tools were prepared but the runner is still unavailable.");
}
export async function prepareMock(downloads, downloadModules = downloads) {
  const info = await mockSetup();
  if (!info.missing.length) return info;
  check(info.canPrepare, info.missing.join(" "));
  check(!info.needsSchemas || downloads, "Allow the public schema download before running.");
  await regularOrAbsent(helper); await prepareCandidate(downloadModules);
  await prepareTool("go", ["build", "-trimpath", "-o", helper, "."], { cwd: join(checkout, "script/ghmock"), env: goEnvironment(downloadModules) });
  if (info.needsSchemas) await prepareTool(helper, ["schemas", "update"], { cwd: checkout,
    env: { GHMOCK_GRAPHQL_SCHEMA: schemas.graphql, GHMOCK_REST_SCHEMA: schemas.rest } });
  return mockSetup();
}
