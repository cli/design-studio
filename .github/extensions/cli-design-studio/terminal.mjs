import { visibleElements } from "./model.mjs";

export const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// ANSI slots are terminal preferences, not RGB specified by gh. Use the
// same Dark+ slots as terminal-mockup; indexed and truecolor follow the wire.
const colors = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
  "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#e5e5e5"];
const baseSGR = { header: "1", help: "1", state: "32", progress: "90", success: "32", error: "31", empty: "90",
  confirm: "36", input: "36", editor: "36", select: "36", multi: "36" };
const styleSGR = { bold: "1", muted: "90", cyan: "36", green: "32", red: "31", yellow: "33", blue: "34", magenta: "35" };
export function styled(e) {
  if (!e.tty) return e.tty;
  if (e.style === "plain") return e.tty;
  if (e.style && e.style !== "auto") {
    const code = styleSGR[e.style];
    return code ? `\x1b[${code}m${e.tty}\x1b[0m` : e.tty;
  }
  if (/\x1b\[/.test(e.tty)) return e.tty;
  const fallback = Object.hasOwn(baseSGR, e.kind) && baseSGR[e.kind];
  return fallback ? `\x1b[${fallback}m${e.tty}\x1b[0m` : e.tty;
}
export function normalizeViewMode(mode = "tty") {
  if (mode && typeof mode === "object") {
    return { interactive: mode.interactive !== false, stream: ["all", "stdout", "stderr"].includes(mode.stream) ? mode.stream : "all" };
  }
  if (mode === "tty") return { interactive: true, stream: "all" };
  if (mode === "stdout" || mode === "stderr") return { interactive: false, stream: mode };
  if (mode === "all") return { interactive: false, stream: "all" };
  return { interactive: true, stream: "all" };
}
export const ansi = (step, stream = "all") => visibleElements(step)
  .filter(e => stream === "all" || e.stream === stream)
  .map(styled).join("");
function color(n) {
  if (n < 16) return colors[n];
  if (n >= 232) return `rgb(${Array(3).fill(8 + (n - 232) * 10)})`;
  const levels = [0, 95, 135, 175, 215, 255];
  return `rgb(${[Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(k => levels[k])})`;
}
function sgr(current, codes) {
  let style = { ...current };
  for (let i = 0; i < codes.length; i++) {
    const n = codes[i];
    if (!n) style = {};
    else if (n === 1) style.bold = true;
    else if (n === 2) style.dim = true;
    else if (n === 22) { delete style.bold; delete style.dim; }
    else if (n === 3 || n === 23) style.italic = n === 3;
    else if (n === 4 || n === 24) style.underline = n === 4;
    else if (n === 7 || n === 27) style.inverse = n === 7;
    else if (n >= 30 && n <= 37) style.fill = colors[n - 30];
    else if (n >= 90 && n <= 97) style.fill = colors[n - 82];
    else if (n >= 40 && n <= 47) style.bg = colors[n - 40];
    else if (n >= 100 && n <= 107) style.bg = colors[n - 92];
    else if (n === 39) delete style.fill;
    else if (n === 49) delete style.bg;
    else if (n === 38 || n === 48) {
      const mode = codes[++i], length = mode === 2 ? 3 : mode === 5 ? 1 : 0;
      const v = codes.slice(i + 1, i + length + 1); i += length;
      if (length && v.length === length && v.every(x => x >= 0 && x <= 255))
        style[n === 38 ? "fill" : "bg"] = mode === 2 ? `rgb(${v})` : color(v[0]);
    }
  }
  return style;
}

// CLI output can contain OSC hyperlinks and redraw a prompt in place.
// Render visible cells, not the control payloads. Nothing here opens links.
const controls = /(\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b[78])/g;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function rows(chunks, columns) {
  const screen = [[]];
  let y = 0, x = 0, saved = [0, 0], style = {}, layer;
  const line = () => screen[y] ??= [];
  const newline = () => { y++; x = 0; line(); };
  const put = c => {
    const w = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(c) ? 2 : 1;
    if (x + w > columns) newline();
    const row = line();
    if (row[x] === null && x) delete row[x - 1];
    if (row[x]?.w === 2) delete row[x + 1];
    if (w === 2 && row[x + 1]?.w === 2) delete row[x + 2];
    row[x] = { c, w, style, layer };
    if (w === 2) row[x + 1] = null;
    x += w;
  };
  for (const chunk of chunks) {
    layer = chunk.id;
    for (const part of chunk.text.split(controls)) {
      if (!part) continue;
      if (part.startsWith("\x1b]")) continue;
      if (part === "\x1b7") { saved = [x, y]; continue; }
      if (part === "\x1b8") { [x, y] = saved; continue; }
      if (part.startsWith("\x1b[")) {
        const [a, b] = part.slice(2, -1).split(";").map(Number);
        const n = Math.min(4096, Math.max(1, a || 1));
        switch (part.at(-1)) {
          case "m": style = sgr(style, part.slice(2, -1).split(";").map(Number)); break;
          case "G": x = Math.min(columns, n) - 1; break;
          case "A": y = Math.max(0, y - n); break;
          case "B": y = Math.min(Math.max(4095, screen.length), y + n); line(); break;
          case "C": x = Math.min(columns - 1, x + n); break;
          case "D": x = Math.max(0, x - n); break;
          case "H": case "f": y = n - 1; x = Math.min(columns, Math.max(1, b || 1)) - 1; line(); break;
          case "K":
            if (a === 0) line().splice(x);
            else if (a === 1) line().fill(undefined, 0, x + 1);
            else if (a === 2) screen[y] = [];
            break;
          case "J":
            if (a === 0) { line().splice(x); screen.length = y + 1; }
            else if (a === 2) { screen.length = 0; line(); }
            break;
        }
        continue;
      }
      for (const token of part.split(/([\x00-\x1f\x7f-\x9f])/)) {
        if (token === "\n") newline();
        else if (token === "\r") x = 0;
        else if (token === "\b") x = Math.max(0, x - 1);
        else if (token === "\t") x = Math.min(columns - 1, x + 8 - x % 8);
        else if (token && !/^[\x00-\x1f\x7f-\x9f]$/.test(token)) {
          if (/^[\x20-\x7e]+$/.test(token)) { for (const c of token) put(c); }
          else for (const { segment } of graphemes.segment(token)) put(segment);
        }
      }
    }
  }
  return Array.from(screen, (row = []) => {
    const runs = []; let previous;
    row.forEach((cell, start) => {
      if (!cell) return;
      const last = runs.at(-1);
      if (last && last.start + last.cells === start && previous.style === cell.style && previous.layer === cell.layer) {
        last.text += cell.c; last.cells += cell.w;
      } else {
        const run = { ...cell.style, layer: cell.layer, text: cell.c, start, cells: cell.w };
        if (run.inverse) [run.fill, run.bg] = [run.bg ?? "#171b20", run.fill ?? "#e6edf3"];
        runs.push(run);
      }
      previous = cell;
    });
    return runs;
  });
}
const cellWidth = 9, inset = 24;
const screenWidth = columns => columns * cellWidth + inset * 2;
// This scale belongs to the editor surface, never to the exported terminal.
export function columnRuler(columns) {
  const width = screenWidth(columns), ticks = [], labels = [];
  for (let col = 1; col <= columns; col++) {
    const edge = col === 1 || col === columns;
    if (!edge && col % 5) continue;
    const x = inset + (col - 1) * cellWidth;
    const major = edge || (col % 20 === 0 && columns - col >= 4);
    ticks.push(`M${x} ${major ? 15 : 19}v${major ? 7 : 3}`);
    if (major) labels.push(`<text x="${x}" y="11">${col}</text>`);
  }
  return `<svg class="column-ruler" width="${width}" height="22" viewBox="0 0 ${width} 22" aria-hidden="true" focusable="false">
<path d="${ticks.join("")}" stroke="currentColor"/><g fill="currentColor" text-anchor="middle">${labels.join("")}</g></svg>`;
}
export const spinner = ["-", "\\", "|", "/"];
export function terminalSVG(doc, scenario, step, mode = "tty", interactive = false, phase = 0) {
  const { interactive: isTty, stream } = normalizeViewMode(mode);
  const index = scenario.steps.findIndex(f => f.id === step.id);
  const answer = index > 0 && scenario.steps[index - 1].exit === null;
  let start = index;
  while (start > 0 && scenario.steps[start - 1].exit === null) start--;
  const invocation = scenario.steps[start]?.send;
  const command = answer ? `${invocation ? `$ ${invocation}\n` : ""}${step.send === null ? "" : `› ${step.send || "Enter"}\n`}` :
    step.send ? `$ ${step.send}\n` : "";
  const active = visibleElements(step).filter(el => stream === "all" || el.stream === stream);
  const spin = new Set(isTty ? active.filter(el => el.kind === "progress" && el.props).map(el => el.id) : []);
  const chunks = isTty
    ? [...(stream === "all" && command ? [{ text: `\x1b[90m${command}\x1b[0m` }] : []), ...active.map(e => ({ id: e.id, text: styled(e) }))]
    : active.map(e => ({ id: e.id, text: e.pipe }));
  const lines = rows(chunks, doc.width);
  const w = screenWidth(doc.width), h = Math.max(168, 72 + lines.length * 22);
  const label = escape(`${scenario.title} / ${step.title}`);
  const modeLabel = isTty ? "Interactive" : "Non-interactive";
  const streamLabel = stream === "all" ? "All streams" : stream;
  const title = escape(`${modeLabel} · ${streamLabel} · ${doc.width} columns`);
  const bounds = new Map();
  const body = lines.map((row, i) => {
    const y = 72 + i * 22;
    if (interactive) for (const run of row) if (run.layer) {
      const x = inset + run.start * cellWidth, right = x + run.cells * cellWidth;
      const b = bounds.get(run.layer) ?? { x, right, y: y - 17 }; b.x = Math.min(b.x, x); b.right = Math.max(b.right, right);
      b.bottom = y + 4; bounds.set(run.layer, b);
    }
    const bg = row.filter(s => s.bg).map(s => `<rect x="${inset + s.start * cellWidth}" y="${y - 16}" width="${s.cells * cellWidth}" height="22" fill="${s.bg}"/>`).join("");
    const runs = row.map(s => {
      let text = escape(s.text).replaceAll(" ", "&#160;");
      if (s.layer && spin.delete(s.layer) && text.startsWith("-")) text = (interactive ? `<tspan data-spinner="">${spinner[phase % 4]}</tspan>` : spinner[phase % 4]) + text.slice(1);
      return `<tspan x="${inset + s.start * cellWidth}"${interactive && s.layer ? ` data-hit="${escape(s.layer)}"` : ""}${s.fill ? ` fill="${s.fill}"` : ""}${s.bold ? ' font-weight="bold"' : ""}${s.dim ? ' opacity=".7"' : ""}${s.italic ? ' font-style="italic"' : ""}${s.underline ? ' text-decoration="underline"' : ""}>${text}</tspan>`;
    }).join("");
    return `${bg}<text x="24" y="${y}">${runs}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">
<title>${label}</title><rect width="100%" height="100%" rx="4" fill="#171b20"/><path d="M0 39.5h${w}" stroke="#373d44"/>
<g fill="#88929c"><circle cx="20" cy="20" r="4"/><circle cx="34" cy="20" r="4"/><circle cx="48" cy="20" r="4"/></g>
<text x="${w - 20}" y="25" text-anchor="end" fill="#b9c3cf" font-family="system-ui,sans-serif" font-size="12">${title}</text>
${[...bounds].map(([id, b]) => `<rect data-zone="${escape(id)}" x="${b.x - 2}" y="${b.y}" width="${b.right - b.x + 4}" height="${b.bottom - b.y}" rx="1" fill="transparent"/>`).join("")}
<g font-family="Menlo,Consolas,monospace" font-size="15" fill="#e6edf3" xml:space="preserve">${body}</g></svg>`;
}
