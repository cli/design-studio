// Only newly inserted templates opt into structured editing. Existing raw
// captures (including ANSI, tabs and final newlines) are never reinterpreted.
const definitions = {
  header: { message: "Showing 3 of 3 open issues in example.invalid/cli" },
  empty: { message: "no issues match your search in example.invalid/cli" },
  detail: {
    title: "Fix panic when piping output to jq",
    body: "Running gh issue list piped to jq fails when a label has no description.",
    url: "https://github.com/example.invalid/cli/issues/142",
  },
  state: { message: "Open" },
  success: { message: "Created issue #143" },
  error: { message: "could not find issue #142" },
  confirm: { question: "Continue?", defaultYes: false },
  input: { question: "Title", initial: "" },
  editor: { question: "Body" },
  select: { question: "What's next?", options: ["Submit", "Continue in browser", "Cancel"], selected: 0 },
  multi: { question: "Labels", options: ["bug", "enhancement", "documentation"], selected: 0, checked: [0] },
  progress: { message: "Creating issue" },
  help: { usage: "gh issue view <number> [flags]" },
  table: {
    columns: ["ID", "TITLE", "LABELS", "UPDATED"],
    rows: [
      ["#142", "Fix panic when piping output to jq", "bug", "about 2 hours ago"],
      ["#139", "Support --json flag on release view", "enhancement", "about 1 day ago"],
      ["#131", "Document color_labels config setting", "documentation", "about 4 days ago"],
    ],
  },
};
export const componentDefaults = kind => Object.hasOwn(definitions, kind) ? structuredClone(definitions[kind]) : undefined;
const prompts = new Set(["confirm", "input", "editor", "select", "multi"]);

export const stripAnsi = s => String(s).replace(/\x1b\[[\d;]*m/g, "");

const primerLabelColors = new Map([
  ["bug", "215;58;74"],
  ["enhancement", "162;238;239"],
  ["documentation", "0;117;202"],
  ["docs", "0;117;202"],
  ["good first issue", "112;87;255"],
  ["help wanted", "0;134;114"],
  ["question", "216;118;227"],
  ["priority", "182;2;5"],
  ["p1", "182;2;5"],
  ["security", "182;2;5"],
  ["urgent", "182;2;5"],
  ["duplicate", "207;211;215"],
  ["wontfix", "207;211;215"],
  ["invalid", "207;211;215"],
  ["dependencies", "3;102;214"],
]);
const fallbackLabelPalette = ["83;185;231", "162;238;239", "197;222;245", "251;202;4", "139;213;202", "212;197;249"];
function labelRGB(name) {
  const key = name.trim().toLowerCase();
  if (primerLabelColors.has(key)) return primerLabelColors.get(key);
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return fallbackLabelPalette[hash % fallbackLabelPalette.length];
}
function stateColor(value) {
  const v = value.trim().toLowerCase();
  if (/\b(?:closed|fail|failed|error|rejected)\b/.test(v)) return "31";
  if (/\b(?:merged|purple)\b/.test(v)) return "35";
  if (/\b(?:draft|pending|skipped|neutral)\b/.test(v)) return "90";
  if (/\b(?:review|warning|changes)\b/.test(v)) return "33";
  return "32";
}
function formatLabels(cell, width, last) {
  const pad = last ? "" : " ".repeat(Math.max(0, width - cell.length));
  if (!cell.trim()) return cell + pad;
  const styled = cell.split(/(,\s*)/).map(part => {
    if (!part.trim() || /^,\s*$/.test(part)) return part;
    return `\x1b[38;2;${labelRGB(part)}m${part}\x1b[0m`;
  }).join("");
  return styled + pad;
}
function toIsoTimestamp(value) {
  const m = /^(?:about\s+)?(\d+)\s+(second|minute|hour|day)s?\s+ago$/i.exec(value.trim());
  if (!m) return value;
  const amount = Number(m[1]);
  const unitMs = { second: 1000, minute: 60000, hour: 3600000, day: 86400000 }[m[2].toLowerCase()];
  const base = Date.UTC(2026, 11, 1, 12, 0, 0);
  return new Date(base - amount * unitMs).toISOString().replace(".000Z", "Z");
}
function styleTableCell(column, value, width, last, rowState) {
  const col = column.trim().toUpperCase();
  const padded = last ? value : value.padEnd(width);
  if (!value.trim()) return padded;
  if (/^(?:ID|NUMBER|#)$/.test(col) || /^#\d+$/.test(value.trim())) {
    const color = rowState ? stateColor(rowState) : "32";
    return `\x1b[0;${color}m${padded}\x1b[0m`;
  }
  if (/^(?:STATE|STATUS)$/.test(col)) {
    return `\x1b[0;${stateColor(value)}m${padded}\x1b[0m`;
  }
  if (/^LABELS?$/.test(col)) {
    return formatLabels(value, width, last);
  }
  if (/^(?:BRANCH|HEAD|REF|BASE)$/.test(col)) {
    return `\x1b[36m${padded}\x1b[0m`;
  }
  if (/^(?:UPDATED|CREATED|AGE|DATE|TIME)$/.test(col) || /\b(?:seconds?|minutes?|hours?|days?) ago\b/i.test(value)) {
    return `\x1b[38;5;242m${padded}\x1b[0m`;
  }
  return padded;
}
function pipeTableCell(column, value) {
  const col = column.trim().toUpperCase();
  if (/^(?:ID|NUMBER|#)$/.test(col) && /^#\d+$/.test(value.trim())) return value.trim().slice(1);
  if (/^(?:UPDATED|CREATED|AGE|DATE|TIME)$/.test(col) || /\b(?:seconds?|minutes?|hours?|days?) ago\b/i.test(value)) {
    return toIsoTimestamp(value);
  }
  return value;
}
function styleHeaderMessage(message) {
  return message.replace(/\b([a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9._-]+)\b/g, "\x1b[1m$1\x1b[0m");
}

function validateComponentInput(kind, p) {
  const d = componentDefaults(kind), require = (ok, message) => { if (!ok) throw Object.assign(new Error(message), { status: 400 }); };
  require(d && p && typeof p === "object" && !Array.isArray(p) && Object.keys(p).length === Object.keys(d).length &&
    Object.keys(d).every(k => Object.hasOwn(p, k)), `Invalid properties for ${kind}.`);
  const line = v => typeof v === "string" && v.length <= 2048 && !/[\x00-\x1f\x7f-\x9f]/.test(v);
  for (const [k, v] of Object.entries(d)) if (typeof v === "string") require(line(p[k]) && (k === "initial" || p[k].trim()), `Enter a single line for ${k}.`);
  if ("options" in d) {
    require(Array.isArray(p.options) && p.options.length >= 1 && p.options.length <= 64 && p.options.every(v => line(v) && v.trim()), "Enter 1 to 64 nonempty options.");
    require(Number.isInteger(p.selected) && p.selected >= 0 && p.selected < p.options.length, "Choose an option from the list.");
    if ("checked" in d) require(Array.isArray(p.checked) && new Set(p.checked).size === p.checked.length &&
      p.checked.every(n => Number.isInteger(n) && n >= 0 && n < p.options.length), "Choose valid checked options.");
  }
  if ("defaultYes" in d) require(typeof p.defaultYes === "boolean", "Choose a default answer.");
  if ("url" in d) require(/^https?:\/\/\S+$/.test(p.url), "Enter an HTTP or HTTPS URL.");
  if (kind === "table") {
    require(Array.isArray(p.columns) && p.columns.length > 0 && p.columns.length <= 16 && p.columns.every(v => line(v) && v.trim()) &&
      Array.isArray(p.rows) && p.rows.length <= 128 && p.rows.every(r => Array.isArray(r) && r.length === p.columns.length && r.every(line)),
    "Supply 1 to 16 column names and up to 128 rows with the same number of cells.");
  }
}

export function componentOutput(kind, p) {
  validateComponentInput(kind, p);
  let tty, pipe = "", stream = prompts.has(kind) || ["empty", "progress", "error", "success"].includes(kind) ? "stderr" : "stdout";
  switch (kind) {
    case "table": {
      const widths = p.columns.map((c, i) => Math.max(c.length, ...p.rows.map(r => r[i].length)));
      const stateIdx = p.columns.findIndex(c => /^(?:STATE|STATUS)$/i.test(c.trim()));
      const headerLine = p.columns.map((c, i) => `\x1b[0;2;4;37m${c.padEnd(widths[i])}\x1b[0m`).join("  ") + "\n";
      const rowLines = p.rows.map(r => {
        const rowState = stateIdx >= 0 ? r[stateIdx] : "";
        return r.map((v, i) => styleTableCell(p.columns[i], v, widths[i], i + 1 === r.length, rowState)).join("  ") + "\n";
      }).join("");
      tty = headerLine + rowLines;
      pipe = p.rows.map(r => r.map((v, i) => pipeTableCell(p.columns[i], v)).join("\t") + "\n").join("");
      break;
    }
    case "select":
      tty = `\x1b[1;32m?\x1b[0m \x1b[1m${p.question}\x1b[0m  \x1b[36m[Use arrows to move, type to filter]\x1b[0m\n` +
        p.options.map((o, i) => i === p.selected ? `\x1b[1;36m> ${o}\x1b[0m\n` : `  ${o}\n`).join("");
      break;
    case "multi":
      tty = `\x1b[1;32m?\x1b[0m \x1b[1m${p.question}\x1b[0m  \x1b[36m[Use arrows to move, space to select, type to filter]\x1b[0m\n` +
        p.options.map((o, i) => {
          const checked = p.checked.includes(i);
          const mark = checked ? "\x1b[32m[x]\x1b[0m" : "[ ]";
          return i === p.selected ? `\x1b[1;36m>\x1b[0m ${mark} \x1b[1;36m${o}\x1b[0m\n` : `  ${mark} ${o}\n`;
        }).join("");
      break;
    case "confirm":
      tty = `\x1b[1;32m?\x1b[0m \x1b[1m${p.question}\x1b[0m \x1b[36m(${p.defaultYes ? "Y/n" : "y/N"})\x1b[0m `;
      break;
    case "input":
      tty = `\x1b[1;32m?\x1b[0m \x1b[1m${p.question}:\x1b[0m ${p.initial ? `\x1b[36m${p.initial}\x1b[0m` : ""}`;
      break;
    case "editor":
      tty = `\x1b[1;32m?\x1b[0m \x1b[1m${p.question}\x1b[0m \x1b[36m[Press e to launch your editor, enter to skip]\x1b[0m\n`;
      break;
    case "progress":
      tty = `\x1b[36m-\x1b[0m ${p.message}\n`;
      break;
    case "success":
      tty = `\x1b[32m✓\x1b[0m ${p.message}\n`;
      break;
    case "header":
      tty = `\n${styleHeaderMessage(p.message)}\n\n`;
      break;
    case "detail":
      tty = `\x1b[1m${p.title}\x1b[0m\n  ${p.body}\n\x1b[90m${p.url}\x1b[0m\n`;
      pipe = `${p.title}\n`;
      break;
    case "help":
      tty = `\x1b[1mUSAGE\x1b[0m\n  ${p.usage}\n`;
      pipe = `USAGE\n  ${p.usage}\n`;
      break;
    case "state":
      tty = `\x1b[0;${stateColor(p.message)}m${p.message}\x1b[0m\n`;
      pipe = `${p.message.toUpperCase()}\n`;
      break;
    case "error":
      tty = `\x1b[31m✗\x1b[0m ${p.message}\n`;
      pipe = `${p.message}\n`;
      break;
    case "empty":
      tty = `\x1b[90m${p.message}\x1b[0m\n`;
      break;
  }
  return { tty, pipe, stream };
}

// Legacy plain-text renderer retained only so designs saved before Primer-colored
// components still pass strict validation on load.
function legacyComponentOutput(kind, p) {
  let tty, pipe = "", stream = prompts.has(kind) || ["empty", "progress", "error", "success"].includes(kind) ? "stderr" : "stdout";
  switch (kind) {
    case "table": {
      const widths = p.columns.map((c, i) => Math.max(c.length, ...p.rows.map(r => r[i].length)));
      tty = [p.columns, ...p.rows].map(r => r.map((v, i) => i + 1 === r.length ? v : v.padEnd(widths[i])).join("  ") + "\n").join("");
      pipe = p.rows.map(r => r.join("\t") + "\n").join(""); break;
    }
    case "select": case "multi":
      tty = `? ${p.question}\n` + p.options.map((o, i) => `${i === p.selected ? ">" : " "} ${kind === "multi" ? (p.checked.includes(i) ? "[x] " : "[ ] ") : ""}${o}\n`).join(""); break;
    case "confirm": tty = `? ${p.question} (${p.defaultYes ? "Y/n" : "y/N"}) `; break;
    case "input": tty = `? ${p.question}: ${p.initial}`; break;
    case "editor": tty = `? ${p.question}: Press e to open your editor\n`; break;
    case "progress": tty = `- ${p.message}\n`; break;
    case "success": tty = `✓ ${p.message}\n`; break;
    case "header": tty = `\n${p.message}\n\n`; break;
    case "detail": tty = `${p.title}\n  ${p.body}\n${p.url}\n`; pipe = `${p.title}\n`; break;
    case "help": tty = pipe = `Usage: ${p.usage}\n`; break;
    case "state": tty = `${p.message}\n`; pipe = `${p.message.toUpperCase()}\n`; break;
    case "error": tty = pipe = `${p.message}\n`; break;
    case "empty": tty = `${p.message}\n`; break;
  }
  return { tty, pipe, stream };
}

export function matchesComponentOutput(kind, props, el) {
  const current = componentOutput(kind, props);
  if (Object.entries(current).every(([k, v]) => el[k] === v)) return true;
  const legacy = legacyComponentOutput(kind, props);
  return Object.entries(legacy).every(([k, v]) => el[k] === v);
}

export const componentLabels = { message: "Message", question: "Question", initial: "Initial value", defaultYes: "Default answer",
  title: "Title", body: "Description", url: "URL", usage: "Command usage", options: "Options", selected: "Selected option", checked: "Checked options" };

// Offer typed editing to a legacy element only if every output byte can be
// reconstructed. Captured ANSI and bespoke formatting stay in the raw editor.
export function editableProps(el) {
  if (el.props) return el.props;
  const p = componentDefaults(el.kind);
  if (!p) return;
  const text = stripAnsi(el.tty);
  if (el.kind === "progress" && /^- [^\n]+\n$/.test(text)) p.message = text.slice(2, -1);
  if (el.kind === "select" || el.kind === "multi") {
    const [first, ...lines] = text.trimEnd().split("\n"), multi = el.kind === "multi";
    if (!first.startsWith("? ") || !lines.every(l => (multi ? /^[> ] \[[x ]\] .+/ : /^[> ] .+/).test(l))) return;
    p.question = first.slice(2).replace(/\s+\[Use arrows to move[^\]]*\]$/, "");
    p.selected = lines.findIndex(l => l.startsWith(">"));
    p.options = lines.map(l => l.slice(multi ? 6 : 2));
    if (multi) p.checked = lines.flatMap((l, i) => l.slice(2, 5) === "[x]" ? [i] : []);
  }
  try { if (matchesComponentOutput(el.kind, p, el)) return p; }
  catch (e) { if (e.status !== 400) throw e; }
}
