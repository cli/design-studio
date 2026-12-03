import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { check } from "./model.mjs";

const credential = (value, role) => {
  check(typeof value === "string" && value.length > 0 && value.length <= 2048 && /^[!-~]+$/.test(value),
    `Supply one ${role} token without whitespace.`);
  return value;
};

export function redactCredentials(text, tokens) {
  const forms = new Set(tokens.filter(Boolean).flatMap(t => [t, encodeURIComponent(t), Buffer.from(t).toString("base64")]));
  for (const form of [...forms].sort((a, b) => b.length - a.length)) text = text.replaceAll(form, "[redacted]");
  return text;
}

// Only the renderer's write-only access form changes these grants. They
// belong to one open panel, never to a design, process.env, or the library.
// Never hand the operator's login to a binary from the design or the worktree.
// In particular, the candidate under test is not the credential provider.
export async function cliModelToken(run = promisify(execFile), resolve = realpath) {
  const installs = process.platform === "win32" ? [[join(process.env.ProgramFiles || "C:\\Program Files", "GitHub CLI"), "gh.exe"]] :
    [["/opt/homebrew", "bin/gh"], ["/usr/local", "bin/gh"], ["/usr", "bin/gh"], ["/home/linuxbrew/.linuxbrew", "bin/gh"]];
  for (const [prefix, name] of installs) {
    let exe;
    try { exe = await resolve(join(prefix, name)); }
    catch (e) { if (["ENOENT", "ENOTDIR"].includes(e.code)) continue; throw new Error("Cannot locate the installed GitHub CLI."); }
    const sub = relative(prefix, exe);
    if (!sub || sub === ".." || sub.startsWith(".." + sep) || sub.includes(":")) continue;
    const env = Object.fromEntries(["GH_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
      "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
    try {
      const { stdout } = await run(exe, ["auth", "token", "--hostname", "github.com"], { cwd: homedir(), env: {
        ...env, HOME: homedir(), PATH: [dirname(exe), "/usr/bin", "/bin"].join(delimiter),
        GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
      }, timeout: 15000, maxBuffer: 8192, windowsHide: true });
      return credential(stdout.replace(/\r?\n$/, ""), "CLI model");
    } catch {
      // execFile errors can contain stdout and stderr. Neither leaves this function.
      throw new Error("Could not use the active github.com CLI login. Sign in to GitHub CLI or choose a separate model token.");
    }
  }
  throw new Error("No installed GitHub CLI was found in the standard install locations. Choose a separate model token.");
}

export function trialAccess(readLogin = cliModelToken) {
  let modelToken, modelSource, modelEnabled = false, live;
  const status = () => ({ modelEnabled, modelSupplied: Boolean(modelToken),
    ...(modelToken ? { modelSource } : {}),
    live: live ? { host: "github.com", organization: live.organization, separateFixture: Boolean(live.fixture) } : null });
  async function configure(input) {
    check(input && ["model", "live"].includes(input.kind) && typeof input.enabled === "boolean", "Invalid trial access request.");
    const fields = ["kind", "enabled", ...(input.enabled ? ["modelToken", "modelSource"] : []),
      ...(input.enabled && input.kind === "live" ? ["organization", "subscriber", "actor", "fixture"] : [])];
    check(Object.keys(input).every(k => fields.includes(k)), "Unexpected trial access field.");
    if (!input.enabled) {
      if (input.kind === "live") live = undefined; else modelEnabled = false;
      if (!live && !modelEnabled) modelToken = modelSource = undefined;
      return status();
    }
    const source = input.modelSource ?? (input.modelToken ? "token" : "keep");
    check(["gh", "token", "keep"].includes(source) && (!input.modelToken || source === "token"), "Choose one model credential source.");
    let nextLive = live;
    if (input.kind === "live") {
      const { organization, subscriber, actor, fixture } = input;
      check(typeof organization === "string" && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(organization),
        "Enter the name of the authorized GitHub.com sandbox organization.");
      credential(subscriber, "sandbox subscriber"); credential(actor, "separate reviewer");
      check(subscriber !== actor, "Use different identities for the subscriber and reviewer.");
      if (fixture) credential(fixture, "fixture-management");
      nextLive = { organization, subscriber, actor, fixture };
    }
    const model = credential(source === "gh" ? await readLogin() : source === "token" ? input.modelToken : modelToken, "Copilot model");
    const nextSource = source === "keep" ? modelSource : source;
    if (nextSource === "gh" && nextLive) check(![nextLive.subscriber, nextLive.actor, nextLive.fixture].includes(model),
      "The personal CLI login is for model access only. Supply dedicated live sandbox identities.");
    live = nextLive; if (input.kind === "model") modelEnabled = true;
    modelToken = model; modelSource = nextSource;
    return status();
  }
  function forRun(kind, target) {
    if (kind === "live") {
      check(live && target?.host === "github.com" && target.organization === live.organization,
        "Authorize this exact GitHub.com sandbox in Evals before starting a live trial.", 403);
      return { COPILOT_GITHUB_TOKEN: modelToken, GH_EVAL_HOST: "github.com", GH_EVAL_ORG: live.organization,
        GH_EVAL_TOKEN: live.subscriber, GH_EVAL_ACTOR_TOKEN: live.actor, GH_EVAL_FIXTURE_TOKEN: live.fixture || live.actor };
    }
    check(kind === "model" && modelEnabled, "Enable model trials in the Evals tab first.", 403);
    return { COPILOT_GITHUB_TOKEN: modelToken };
  }
  return { status, configure, forRun, clear() { live = modelToken = modelSource = undefined; modelEnabled = false; } };
}
