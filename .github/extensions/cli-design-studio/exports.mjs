import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { breakage, check, contracts, grade, holdMs, output, validate } from "./model.mjs";
import { ansi, escape, terminalSVG } from "./terminal.mjs";

export const json = x => JSON.stringify(x, null, 2) + "\n";
export const marker = id => `<!-- cli-design-studio:v1:${id} -->`;
export const maxPackageBytes = 16 * 1024 * 1024;
// Read only the editable source. Never extract paths or run code from a
// handoff or an issue artifact. Validate before publishing a local revision.
export function unpack(format, source) {
  let text;
  if (format === "html") {
    const match = /<pre id="cli-design-source">([^<]*)<\/pre>/.exec(source);
    check(match, "This HTML does not contain an editable studio design.");
    text = match[1].replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[k]);
  } else {
    check(source.length <= Math.ceil(maxPackageBytes / 3) * 4 && /^[\w+/=]+$/.test(source), "Provide a base64 handoff ZIP of at most 16 MiB.");
    const buf = Buffer.from(source, "base64"), end = buf.length - 22;
    check(end >= 0 && buf.readUInt32LE(end) === 0x06054b50, "Expected a studio handoff ZIP.");
    const count = buf.readUInt16LE(end + 10);
    let pos = buf.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      check(pos + 46 <= end && buf.readUInt32LE(pos) === 0x02014b50, "Invalid ZIP directory.");
      const size = buf.readUInt16LE(pos + 28), name = buf.toString("utf8", pos + 46, pos + 46 + size);
      if (name === "design.json") {
        check(text === undefined, "Handoff contains conflicting design sources.");
        const offset = buf.readUInt32LE(pos + 42), method = buf.readUInt16LE(pos + 10);
        check(offset + 30 <= pos && buf.readUInt32LE(offset) === 0x04034b50, "Invalid ZIP member.");
        const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
        const stop = start + buf.readUInt32LE(pos + 20), length = buf.readUInt32LE(pos + 24);
        check(stop <= pos && length <= 3 * 1024 * 1024 && [0, 8].includes(method), "Invalid or oversized design source.");
        const data = buf.subarray(start, stop);
        const raw = method === 0 ? data : inflateRawSync(data, { maxOutputLength: 3 * 1024 * 1024 });
        check(raw.length === length && crc32(raw) === buf.readUInt32LE(pos + 16), "Corrupt design source in ZIP.");
        text = raw.toString("utf8");
      }
      pos += 46 + size + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    }
    check(text !== undefined, "No design.json in this handoff.");
  }
  let record;
  try { record = JSON.parse(text); } catch { check(false, "The handoff does not contain a valid design JSON document."); }
  validate(record?.design); return record;
}
export const feature = d => `Feature: ${d.title}\n\n` + d.scenarios.map(s =>
  `  Scenario: ${s.title}\n${s.criteria.split("\n").map(line => "    " + line).join("\n")}`).join("\n\n") + "\n";
export const frames = doc => doc.scenarios.flatMap(s => s.steps.map(f => ({ s, f })));
const screen = (s, f) => s.mode === "pipe" ? output(f, "stdout") : ansi(f);
function spec(d) {
  return { name: d.title, description: d.brief, version: 1, terminal_width: d.width,
    scenarios: d.scenarios.map(s => ({ id: s.id, title: s.title, description: s.criteria, category: s.mode,
      section: (s.steps[0].send ?? "").split(/\s+/).slice(0, 3).join(" "),
      steps: s.steps.map(f => ({ description: f.title, ...(f.send === null ? {} : { send: f.send + "\n" }), expect_screen: screen(s, f),
        ...(f.exit === null ? {} : { exit_code: f.exit }) })),
      effects: s.effects.split("\n").filter(Boolean).map(description => ({ description })),
    })) };
}
const content = body => `<pre>${escape(body)}</pre>`;
export function issueDocument(record) {
  const { design: d, id, revision } = record;
  const reports = { primer: grade(d), breakage: breakage(d) };
  return `${marker(id)}\n<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(d.title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:84ch;margin:2em auto;padding:0 1em;color:#20252a;background:white}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6f8;padding:1em}svg{max-width:100%;height:auto}summary{cursor:pointer}h2{border-top:1px solid #ccd2d8;padding-top:1em}</style>
<h1>${escape(d.title)}</h1><p>GitHub CLI design · revision ${revision}. Proposed behavior, not a recording.</p>${content(d.brief)}
${d.scenarios.map(s => `<h2>${escape(s.title)}</h2>${content(s.criteria)}${s.steps.map(f =>
    `<h3>${escape(f.title)}</h3>${terminalSVG(d, s, f, s.mode === "pipe" ? "stdout" : "tty")}
<details><summary>Input, stdout, stderr and exit</summary>${content(json({ input: f.send, stdout: output(f, "stdout"), stderr: output(f, "stderr"), exit: f.exit, holdMs: holdMs(f) }))}</details>`).join("")}
<p>Expected effects:</p>${content(s.effects || "None specified.")}`).join("")}
<h2>Design review</h2>${content(json(reports))}
<details><summary>Editable design and implementation handoff (JSON)</summary><pre id="cli-design-source">${escape(json(record))}</pre></details></html>`;
}
// Standard ZIP entries, with UTF-8 filenames and raw DEFLATE data.
function zip(entries) {
  const data = [], directory = []; let offset = 0, bytes = 0;
  for (const [path, value] of entries) {
    const name = Buffer.from(path), raw = Buffer.from(value);
    bytes += raw.length;
    check(bytes <= 48 * 1024 * 1024, "Handoff exceeds 48 MiB uncompressed.");
    const compressed = deflateRawSync(raw), crc = crc32(raw);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt16LE(33, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30); central.writeUInt32LE(offset, 42);
    data.push(local, name, compressed); directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, central, end]);
}
export function handoff(record) {
  const d = record.design;
  const entries = [
    ["README.md", `# ${d.title}\n\n${d.brief}\n\nThis is a proposed GitHub CLI design, revision ${record.revision}, not an observed implementation.\n\nRead acceptance.feature and review.html first. design.json is the editable source of truth. spec.yaml (JSON-form YAML) describes ordered terminal interactions and expected effects. contracts.json preserves exact piped stdout, stderr and exit values. Review findings and baseline provenance are in review.json. Do not execute design input as a script. Verify the proposed behavior in isolated tests before implementation handoff.\n`],
    ["design.json", json(record)], ["spec.yaml", json(spec(d))], ["acceptance.feature", feature(d)],
    ["contracts.json", json(contracts(d))], ["review.json", json({ primer: grade(d), breakage: breakage(d) })],
    ["review.html", issueDocument(record)],
  ];
  const storyboard = [];
  for (const [i, { s, f }] of frames(d).entries()) {
    const path = `frames/${String(i + 1).padStart(3, "0")}-${f.id}`;
    storyboard.push({ scenario: s.id, frame: f.id, title: f.title, mode: s.mode, holdMs: holdMs(f), image: `${path}.svg`, screen: `${path}.ans` });
    entries.push([`${path}.svg`, terminalSVG(d, s, f, s.mode === "pipe" ? "stdout" : "tty")], [`${path}.ans`, screen(s, f)]);
  }
  entries.push(["storyboard.json", json({ design: record.id, revision: record.revision, frames: storyboard })]);
  return zip(entries);
}
