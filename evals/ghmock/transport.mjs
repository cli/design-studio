import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const cache = join(process.platform === "darwin" ? join(homedir(), "Library/Caches") : process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ghmock");
export const helper = join(checkout, "bin/ghmock"), candidate = join(checkout, "bin/gh");
export const schemas = {
  graphql: process.env.GHMOCK_GRAPHQL_SCHEMA || join(cache, "schema.docs.graphql"),
  rest: process.env.GHMOCK_REST_SCHEMA || join(cache, "api.github.com.json"),
};
const isolation = { darwin: "/usr/bin/sandbox-exec", linux: "/usr/bin/bwrap" }[process.platform];
const policy = fileURLToPath(new URL("./sandbox.sb", import.meta.url));
async function exists(path, mode = constants.R_OK) {
  if (!path) return false;
  try { await access(path, mode); return true; }
  catch (e) { if (["ENOENT", "EACCES", "ENOTDIR"].includes(e.code)) return false; throw e; }
}
export async function scratch() {
  const tmp = await realpath(tmpdir());
  // Darwin's sockaddr_un has 103 usable bytes. Prefer the configured
  // directory, even when only a short workspace name will fit there.
  const prefix = process.platform === "darwin" && Buffer.byteLength(tmp) > 68
    ? Buffer.byteLength(`${tmp}/.XXXXXX/fixture/api.sock`) <= 103 ? `${tmp}/.` : "/tmp/gh-eval-"
    : join(tmp, "gh-eval-");
  return realpath(await mkdtemp(prefix));
}
// The executable, writable directory and socket are selected by the harness,
// never by the agent. Only the ghmock server needs to see the schema files.
export async function isolated(executable, work, socket, serve = false, tree) {
  if (!isolation) throw new Error("No supported OS sandbox for ghmock; refusing unsandboxed execution.");
  if (!(await lstat(executable)).isFile()) throw new Error("Use a regular compiled executable for the trial.");
  const exe = await realpath(executable), root = await realpath(work);
  const gql = serve ? await realpath(schemas.graphql) : join(root, "no-schema");
  const api = serve ? await realpath(schemas.rest) : join(root, "no-schema");
  const mac = process.platform === "darwin", local = mac ? root : "/work";
  const git = tree ? (mac ? (await exists("/Library/Developer/CommandLineTools/usr/bin/git") ? "/Library/Developer/CommandLineTools/usr/bin/git" :
    "/Applications/Xcode.app/Contents/Developer/usr/bin/git") : "/usr/bin/git") : exe;
  if (tree && !await exists(git, constants.X_OK)) throw new Error("The event fixture needs the platform Git executable.");
  const address = mac ? socket : serve ? "/work/api.sock" : "/api.sock";
  const prefix = mac ? ["-D", `WORK=${root}`, "-D", `TREE=${tree || root}`, "-D", `GH=${exe}`, "-D", `MOCK=${git}`, "-D", `SOCKET=${socket}`,
    "-D", `GRAPHQL=${gql}`, "-D", `REST=${api}`, "-f", policy, exe] :
    ["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL", "--ro-bind-try", "/lib", "/lib",
      "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/usr/lib", "/usr/lib", "--ro-bind-try", "/usr/lib64", "/usr/lib64",
      "--dev", "/dev", "--proc", "/proc", "--bind", root, local, "--ro-bind", exe, "/program",
      ...(serve ? ["--ro-bind", gql, "/graphql", "--ro-bind", api, "/rest"] : ["--ro-bind", socket, address]),
      ...(tree ? ["--ro-bind", tree, "/tree", "--ro-bind", git, "/usr/bin/git"] : []),
      "--chdir", tree ? "/tree" : local, "--", "/program"];
  return { executable: isolation, prefix, address, cwd: tree || root, env: { HOME: local, TMPDIR: local, PATH: tree ? dirname(git) : "/nonexistent", LANG: "C", TZ: "UTC",
    GH_CONFIG_DIR: local, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1", GH_TELEMETRY: "disabled",
    GH_SPINNER_DISABLED: "1", COPILOT_CLI: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_GLOBAL: "/dev/null",
    ...(serve ? { GHMOCK_DIR: local, GHMOCK_GRAPHQL_SCHEMA: mac ? gql : "/graphql", GHMOCK_REST_SCHEMA: mac ? api : "/rest" } : {}) } };
}
let probed;
export async function mockSetup(gh = candidate) {
  const [os, binary, mock, gql, api] = await Promise.all([exists(isolation, constants.X_OK), exists(gh, constants.X_OK),
    exists(helper, constants.X_OK), exists(schemas.graphql), exists(schemas.rest)]);
  const missing = []; let compatible = mock, usable = os;
  if (!os) missing.push("ghmock needs sandbox-exec on macOS or bubblewrap with user namespaces on Linux.");
  if (os && mock && gql && api) {
    try {
      const st = await lstat(helper), stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
      if (probed?.stamp !== stamp) {
        const dir = await scratch();
        try {
          const box = await isolated(helper, dir, join(dir, "api.sock"), true);
          const { stdout } = await promisify(execFile)(box.executable, [...box.prefix, "--help"], { env: box.env, cwd: dir, timeout: 10000 });
          probed = { stamp, compatible: stdout.includes("ghmock serve --api-socket PATH") && stdout.includes("ghmock terminal -- SANDBOX") };
        } finally { await rm(dir, { recursive: true, force: true }); }
      }
      compatible = probed.compatible;
    } catch (e) { usable = false; missing.push(`The ghmock sandbox did not start: ${e.message}`); }
  }
  if (!binary || !compatible) missing.push("Build the candidate and this checkout's ghmock helper.");
  if (!gql || !api) missing.push("Prepare the local public GraphQL and REST schemas.");
  return { missing, canPrepare: usable && (!binary || !compatible || !gql || !api), needsSchemas: !gql || !api };
}
