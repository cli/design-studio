import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, holdMs, key, StudioError } from "./model.mjs";
import { issueDocument, marker } from "./exports.mjs";
import { terminalSVG } from "./terminal.mjs";

export function execute(program, args, { input = "", ...opts } = {}) {
  return new Promise((resolve, reject) => {
    const allowed = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP", "USERPROFILE", "SystemRoot"];
    if (program === "gh") allowed.push("GH_CONFIG_DIR", "XDG_CONFIG_HOME", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
      "GITHUB_ENTERPRISE_TOKEN", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "SSL_CERT_FILE");
    const env = Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]]));
    const child = execFile(program, args, { encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024, env, ...opts },
      (error, stdout, stderr) => {
        if (error) reject(new StudioError(`${program}: ${stderr.trim().slice(-1600) || error.code || "command failed"}`, 502));
        else resolve(stdout);
      });
    child.stdin.on("error", err => { if (err.code !== "EPIPE") reject(err); });
    child.stdin.end(input);
  });
}
const hash = s => createHash("sha256").update(s).digest("hex");
function destination(issue) {
  check(typeof issue === "string" && /^https:\/\/[a-z\d.-]+\/[a-z\d-]+\/[\w.-]+\/issues\/[1-9]\d*\/?$/i.test(issue),
    "Use the full HTTPS issue URL, including its repository.");
  const url = new URL(issue);
  const [, owner, repo, , number] = url.pathname.split("/");
  return { issue: `${url.origin}/${owner}/${repo}/issues/${number}`, repo: `${url.hostname}/${owner}/${repo}` };
}
async function optionalRead(path) {
  try { return await readFile(path, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
async function reviewPublicReferences(design, lookup) {
  const text = JSON.stringify(design);
  check(!/\b(?:[\w.-]+\.)?(?:slack\.com\/archives|sharepoint\.com\/|loop\.cloud\.microsoft\/|teams\.microsoft\.com\/l\/)/i.test(text),
    "Remove workplace references before saving to a public issue.");
  const refs = new Set();
  for (const match of text.matchAll(/\bhttps?:\/\/github\.com\/([a-z\d-]+)\/([\w.-]+)/ig))
    refs.add(`${match[1]}/${match[2].replace(/\.git$|[.]$/i, "")}`.toLowerCase());
  for (const match of text.matchAll(/\b([a-z\d-]+\/[\w.-]+)#\d+\b/ig)) refs.add(match[1].toLowerCase());
  check(refs.size <= 32, "Too many repository references to verify for a public artifact.");
  for (const repo of refs) {
    const data = JSON.parse(await lookup(["repo", "view", `github.com/${repo}`, "--json", "visibility"]));
    check(data.visibility === "PUBLIC", `Remove the non-public repository reference to ${repo} before publishing.`);
  }
}
// Match by document identity, not title. Keep a receipt even if somebody
// renames the remote artifact or removes its identity marker.
export function issuePublisher(root, gh = (args, opts) => execute("gh", args, opts)) {
  const previews = new Map(), bindings = join(root, "issues");
  async function inspect(record, target) {
    const file = join(bindings, hash(`${target.issue.toLowerCase()}\n${record.id}`));
    const receipt = JSON.parse(await optionalRead(file));
    const artifacts = JSON.parse(await gh(["issue", "artifact", "list", target.issue, "--type", "embedded_html", "--json", "number,type,name,body,url"]));
    const matches = artifacts.filter(a => a.body?.startsWith(marker(record.id) + "\n"));
    check(matches.length <= 1, "Multiple artifacts have this design ID. Resolve the duplicate before saving.", 409);
    const remote = matches[0];
    if (receipt) {
      check(remote && (receipt.number === null || receipt.number === remote.number),
        "The previous save is unconfirmed or its artifact was removed or replaced. Inspect the issue before saving again.", 409);
    }
    if (remote) check(remote.type === "embedded_html", "The matching artifact is not an HTML design.", 409);
    return { file, remote, digest: remote ? hash(JSON.stringify([remote.number, remote.name, remote.body])) : null };
  }
  async function prepare(record, issue) {
    const target = destination(issue);
    const { remote, digest } = await inspect(record, target);
    const { visibility } = JSON.parse(await gh(["repo", "view", target.repo, "--json", "visibility"]));
    check(["PUBLIC", "PRIVATE", "INTERNAL"].includes(visibility), "Could not verify repository visibility.");
    const body = issueDocument(record);
    check(!/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [\w ]*PRIVATE KEY-----)/.test(body),
      "The design appears to contain a credential. Remove it before publishing.");
    if (visibility === "PUBLIC") await reviewPublicReferences(record.design, gh);
    const token = key(), expires = Date.now() + 10 * 60000;
    for (const [k, p] of previews) if (p.expires < Date.now()) previews.delete(k);
    const name = record.design.title.replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "CLI design";
    const preview = { token, issue: target.issue, visibility, name, revision: record.revision,
      operation: remote ? "update" : "create", number: remote?.number ?? null, body };
    previews.set(token, { ...preview, target, id: record.id, digest, expires });
    return preview;
  }
  async function publish(record, token, publicSourceReviewed = false) {
    const p = previews.get(token);
    check(p && p.id === record.id && p.revision === record.revision && p.expires >= Date.now(),
      "The design or preview changed. Review the artifact again.", 409);
    check(p.visibility !== "PUBLIC" || publicSourceReviewed === true,
      "Review and explicitly approve making the full editable source public, including hidden layers and fixture files.", 403);
    previews.delete(token);
    await mkdir(bindings, { recursive: true, mode: 0o700 });
    const lock = join(bindings, hash(p.target.issue.toLowerCase() + record.id) + ".lock");
    try { await mkdir(lock, { mode: 0o700 }); }
    catch (e) { if (e.code === "EEXIST") throw new StudioError("Another save owns the issue lock. Inspect the issue before retrying.", 409); throw e; }
    try {
      const { remote, digest, file } = await inspect(record, p.target);
      check(digest === p.digest, "The remote artifact changed after preview. Review the new version.", 409);
      const { visibility } = JSON.parse(await gh(["repo", "view", p.target.repo, "--json", "visibility"]));
      check(visibility === p.visibility, "Repository visibility changed. Review the destination again.", 409);
      if (visibility === "PUBLIC") await reviewPublicReferences(record.design, gh);
      if (remote?.body === p.body && remote.name === p.name) return { status: "unchanged", url: remote.url, number: remote.number };
      const saveReceipt = async number => {
        const tmp = `${file}.${key()}`;
        await writeFile(tmp, JSON.stringify({ number, issue: p.issue, designId: record.id }), { flag: "wx", mode: 0o600 });
        await rename(tmp, file);
      };
      await saveReceipt(remote?.number ?? null);
      const args = remote ? ["edit", p.issue, String(remote.number)] : ["create", p.issue, "--type", "embedded_html"];
      const line = await gh(["issue", "artifact", ...args, "--name", p.name, "--body-file", "-"], { input: p.body });
      const match = /^(?:created|updated|edited)\t([1-9]\d*)\t/m.exec(line);
      check(match && (!remote || Number(match[1]) === remote.number), "Save unconfirmed. Inspect the issue; do not retry blindly.", 502);
      const number = Number(match[1]);
      await saveReceipt(number);
      return { status: remote ? "updated" : "created", number, url: `${p.issue}/artifacts/${number}` };
    } finally { await rmdir(lock); }
  }
  return { prepare, publish };
}

async function chromeBinary() {
  const paths = process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium"] : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
  for (const p of paths) {
    try { await access(p); return p; } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  throw new StudioError("PNG and MP4 require local Chrome or Chromium. SVG export needs no extra tools.");
}
export async function renderMedia(doc, sequence, format) {
  check(sequence.length <= 64, "Export at most 64 frames to one video.");
  const chrome = await chromeBinary();
  if (format === "mp4") await execute("ffmpeg", ["-version"]);
  const svgs = [], segments = [];
  for (const { s, f, mode = s.mode === "pipe" ? "stdout" : "tty" } of sequence) {
    const start = svgs.length, animated = format === "mp4" && mode === "tty" && f.elements.some(el => !el.hidden && el.kind === "progress" && el.props);
    const ticks = animated ? holdMs(f) / 125 : 1, phases = Math.min(4, ticks);
    for (let phase = 0; phase < phases; phase++) svgs.push(terminalSVG(doc, s, f, mode, false, phase));
    for (let t = 0; t < ticks; t++) segments.push({ index: start + t % phases, seconds: animated ? .125 : holdMs(f) / 1000 });
  }
  const sizes = svgs.map(svg => /width="(\d+)" height="(\d+)"/.exec(svg));
  const w = Math.ceil(Number(sizes[0][1]) / 2) * 2, h = Math.ceil(Math.max(...sizes.map(s => Number(s[2]))) / 2) * 2;
  check(h <= 4096, "Frame is too tall for raster export. Split it or export SVG.");
  const temp = await mkdtemp(join(tmpdir(), "gh-design-"));
  try {
    for (const [i, svg] of svgs.entries()) {
      const file = join(temp, "frame.html"), png = join(temp, `f${String(i).padStart(4, "0")}.png`);
      await writeFile(file, `<!doctype html><meta charset="utf-8"><style>*{margin:0}body{background:#171b20}</style>${svg}`);
      await execute(chrome, ["--headless", "--no-first-run", "--disable-extensions", "--disable-background-networking", "--hide-scrollbars",
        `--user-data-dir=${join(temp, "profile")}`, "--force-device-scale-factor=1", `--window-size=${w},${h}`,
        `--screenshot=${png}`, pathToFileURL(file).href]);
      if (format === "png") return await readFile(png);
    }
    const file = join(temp, "storyboard.mp4"), timings = join(temp, "timings.ffconcat");
    const image = i => `file f${String(i).padStart(4, "0")}.png\noption framerate 24\n`;
    await writeFile(timings, "ffconcat version 1.0\n" + segments.map(({ index, seconds }) => image(index) + `duration ${seconds}\n`).join("") + image(segments.at(-1).index));
    const frameCount = sequence.reduce((sum, { f }) => sum + holdMs(f) * 24 / 1000, 0);
    await execute("ffmpeg", ["-v", "error", "-nostdin", "-f", "concat", "-safe", "0", "-i", timings, "-vf", "fps=24",
      "-frames:v", String(frameCount), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file], { timeout: 240000 });
    return await readFile(file);
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export function sequenceFor(doc, scenarioId, stepId, all = false) {
  const s = doc.scenarios.find(s => s.id === scenarioId);
  check(s, "Scenario not found.", 404);
  const sequence = s.steps.map(f => ({ s, f }));
  if (all) return sequence;
  const frame = sequence.find(x => x.s.id === scenarioId && x.f.id === stepId);
  check(frame, "Frame not found.", 404); return [frame];
}
