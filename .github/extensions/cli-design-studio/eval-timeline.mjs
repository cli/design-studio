import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { safeLogText } from "./eval-log.mjs";
import { redactCredentials } from "./trial-access.mjs";

const maxCommands = 256, maxText = 8192, maxRecord = 4 * 1024 * 1024;
const stream = () => ({ text: "", bytes: 0, truncated: false });
function append(s, text) {
  s.bytes += Buffer.byteLength(text);
  if (s.truncated) return;
  const space = maxText - s.text.length;
  s.text += text.slice(0, space); s.truncated = text.length > space;
}
function command(c) {
  if (c?.kind !== "gh" || typeof c.id !== "string" || !Array.isArray(c.arguments) ||
      !c.arguments.every(a => typeof a === "string") || !Number.isFinite(c.startedAt)) return;
  const result = { id: c.id, argv: c.arguments, startedAt: c.startedAt, endedAt: c.endedAt ?? null,
    exit: Number.isInteger(c.exitCode) ? c.exitCode : null, stdout: stream(), stderr: stream() };
  for (const o of Array.isArray(c.output) ? c.output : []) if (["stdout","stderr"].includes(o?.stream) && typeof o.text === "string") append(result[o.stream], o.text);
  return result;
}
function project(c, secrets) {
  const clean = text => safeLogText(text, secrets);
  function display(s) {
    // Chunks may split a credential. Never release an unfinished line while
    // streaming or at the boundary of a clipped preview.
    const cut = c.endedAt === null || s.truncated ? s.text.lastIndexOf("\n") + 1 : s.text.length;
    return { text: clean(s.text.slice(0,cut)), bytes: s.bytes, truncated: s.truncated, pending: !s.truncated && cut < s.text.length };
  }
  return { ...c, argv: c.argv.map(a => clean(a).slice(0,maxText)), stdout: display(c.stdout), stderr: display(c.stderr) };
}
// The executor already redacts each JSON record. Also protect secrets that
// only become contiguous when a viewer joins multiple output chunks.
export function protectEvidence(calls, secrets) {
  for (const c of calls ?? []) if (c.kind === "gh") for (const name of ["stdout","stderr"]) {
    const chunks = c.output.filter(o => o.stream === name);
    const joined = chunks.map(o => o.text).join("");
    if (joined === redactCredentials(joined,secrets)) continue;
    // Keep unrelated bytes at their original timestamps. Mark a credential
    // where it started, even if its remaining bytes arrived in later chunks.
    const forms = [...new Set(secrets.filter(Boolean).flatMap(s => [s,encodeURIComponent(s),Buffer.from(s).toString("base64")]))].sort((a,b)=>b.length-a.length);
    const pattern = new RegExp(forms.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|"),"g");
    const spans = [...joined.matchAll(pattern)].map(m=>[m.index,m.index+m[0].length]);
    let offset=0, index=0;
    for (const chunk of chunks) {
      const end=offset+chunk.text.length; let from=offset, text="";
      while (index<spans.length && spans[index][0]<end) {
        const [a,b]=spans[index];
        if (a>=offset) text+=joined.slice(from,a)+"[redacted]";
        from=Math.min(b,end);
        if (b>end) break;
        index++;
      }
      chunk.text=text+joined.slice(from,end); offset=end;
    }
  }
}
function keyEvents(commands, goals) {
  const useful = commands.filter(c => !c.argv.includes("--help") && !c.argv.includes("-h") && c.argv[0] !== "help");
  const ids = new Set();
  for (const g of goals) {
    if (!Array.isArray(g?.route) || !g.route.length) continue;
    const matches = useful.filter(c => g.route.every((w,i) => c.argv[i] === w) &&
      (g.flags ?? []).every(group => group.split("|").some(f => c.argv.some(a => a === f || a.startsWith(f+"=")))));
    const expected = matches.filter(c => c.exit === g.exit), chosen = expected.length ? expected : matches;
    if (chosen.length) { ids.add(chosen[0].id); ids.add(chosen.at(-1).id); }
  }
  if (!ids.size) {
    const events = useful.length ? useful : commands;
    for (const c of [events[0], events.find(c => c.exit !== null && c.exit !== 0), events.at(-1)]) if (c) ids.add(c.id);
  }
  return commands.filter(c => ids.has(c.id)).map(c => c.id);
}
export function runTimeline(run, snapshot, secrets = []) {
  if (!snapshot) {
    const calls = (run.evidence?.calls ?? []).filter(c => c?.kind === "gh");
    const commands = calls.slice(0,maxCommands).map(command).filter(Boolean).map(c => project(c,secrets));
    const gaps=run.evidence?.snapshot?.world?.gaps;
    snapshot = { commands, omitted: calls.length - commands.length,
      ...(Array.isArray(gaps)&&gaps.length && {warning:`Simulator coverage: ${[...new Set(gaps.map(g=>safeLogText(String(g.operation),secrets)))].slice(0,5).join(", ")}.`}) };
  }
  const goals=run.evidence?.snapshot?.steps ?? [], unmet=new Set();
  for (const g of run.graders ?? []) if (g.passed===false && ["feature-task","feature-route"].includes(g.graderType ?? g.name)) {
    for (const m of String(g.evidence ?? "").matchAll(/(?:^|; )Step ([1-9]\d*): no observed /g)) {
      const n=Number(m[1]), goal=goals[n-1];
      if(Array.isArray(goal?.route) && goal.route.every(w=>typeof w==="string") && Number.isInteger(goal.exit)) unmet.add(n);
    }
  }
  const keyIds = new Set(keyEvents(snapshot.commands, goals));
  for (const m of run.evidence?.snapshot?.world?.mutations ?? []) keyIds.add(m.callId);
  return { ...snapshot, keyIds: snapshot.commands.filter(c=>keyIds.has(c.id)).map(c=>c.id),
    unmetSteps:[...unmet].sort((a,b)=>a-b).map(n=>({number:n,route:goals[n-1].route,exit:goals[n-1].exit})),
    started: run.started, finished: run.finished ?? null, model: run.model, backend: run.backend,
    error: safeLogText(run.error ?? "",secrets).slice(0,maxText),
    graders: (run.graders ?? []).map(g => ({ name:g.graderType ?? g.name, passed:g.passed,
      evidence:safeLogText(typeof g.evidence === "string" ? g.evidence : "",secrets).slice(0,maxText) })) };
}

async function findJournal(dir) {
  const pending = [join(dir,"results")], found = [];
  for (let visited = 0; pending.length; visited++) {
    if (visited >= 256) throw new Error("Too many artifact directories to locate the command journal.");
    const path = pending.pop();
    let entries;
    try { entries = await readdir(path,{withFileTypes:true}); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
    for (const e of entries) {
      if (e.isDirectory()) pending.push(join(path,e.name));
      else if (e.isFile() && e.name === "commands.jsonl" && basename(path) === "executor-artifacts") found.push(join(path,e.name));
    }
  }
  if (found.length > 1) throw new Error("More than one command journal was found for this trial.");
  return found[0];
}
export function commandJournal(dir, secrets) {
  let path, identity, offset = 0, rest = Buffer.alloc(0), skipping = false, omitted = 0, warning = "";
  const calls = new Map();
  function consume(bytes) {
    let start = 0;
    while (start < bytes.length) {
      const end = bytes.indexOf(10,start), part = bytes.subarray(start,end < 0 ? bytes.length : end);
      if (rest.length + part.length > maxRecord) {
        rest = Buffer.alloc(0); skipping = true; warning = "An oversized command record was omitted.";
      }
      if (!skipping) rest = rest.length ? Buffer.concat([rest,part]) : part;
      if (end < 0) break;
      if (!skipping && rest.length) {
        let entry;
        try { entry = JSON.parse(rest.toString("utf8")); } catch { warning = "An unreadable command record was omitted."; }
        if (entry?.type === "output") {
          const c = calls.get(entry.id), o = entry.chunk;
          if (c && ["stdout","stderr"].includes(o?.stream) && typeof o.text === "string") append(c[o.stream],o.text);
        } else if (entry?.type === "start" || entry?.type === "end") {
          const c = command(entry);
          if (c && (calls.has(c.id) || calls.size < maxCommands)) calls.set(c.id,c);
          else if (c && entry.type === "start") omitted++;
        }
      }
      skipping = false; rest = Buffer.alloc(0); start = end + 1;
    }
  }
  async function read(final) {
    path ??= await findJournal(dir);
    if (!path) return;
    if (await realpath(path) !== join(await realpath(dir),relative(dir,path))) throw new Error("The command journal is not a regular trial artifact.");
    const fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await fh.stat();
      const current = `${info.dev}:${info.ino}`;
      if (!info.isFile() || info.size < offset || identity && identity !== current) throw new Error("The command journal was replaced.");
      identity = current;
      const stop = Math.min(info.size,offset+(final ? 8 : 1)*maxRecord);
      while (offset < stop) {
        const buf = Buffer.allocUnsafe(Math.min(64*1024,stop-offset));
        const {bytesRead} = await fh.read(buf,0,buf.length,offset);
        if (!bytesRead) break;
        consume(buf.subarray(0,bytesRead)); offset += bytesRead;
      }
      return offset < info.size;
    } finally { await fh.close(); }
  }
  let queue = Promise.resolve();
  return (final = false) => {
    const snapshot = queue.then(async () => {
      let note = "";
      try { if (await read(final)) note = final ? "The command journal exceeded the final read limit; some events are not shown." : "The timeline is catching up with the command journal."; }
      catch (e) { note = `Could not read the command timeline: ${safeLogText(e.message,secrets)}`; }
      return { commands:[...calls.values()].map(c => project(c,secrets)), omitted, warning:[warning,note].filter(Boolean).join(" ") };
    });
    queue = snapshot.then(()=>{},()=>{}); return snapshot;
  };
}
