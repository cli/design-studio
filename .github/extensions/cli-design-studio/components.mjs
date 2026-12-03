// Only newly inserted templates opt into structured editing. Existing raw
// captures (including ANSI, tabs and final newlines) are never reinterpreted.
const definitions = {
  header: { message: "Repository issues" }, empty: { message: "No issues match your search." },
  detail: { title: "Update seed list", body: "Add the spring varieties.", url: "https://github.com/example.invalid/garden/issues/12" },
  state: { message: "Open" }, success: { message: "Changes saved" }, error: { message: "Could not find issue 12" },
  confirm: { question: "Continue?", defaultYes: false }, input: { question: "Title", initial: "" },
  editor: { question: "Body" }, select: { question: "Choose a state", options: ["Open", "Closed"], selected: 0 },
  multi: { question: "Choose labels", options: ["bug", "help wanted"], selected: 0, checked: [0] },
  progress: { message: "Loading issues" }, help: { usage: "gh issue view <number>" },
  table: { columns: ["ID", "TITLE"], rows: [["12", "Update seed list"], ["7", "Document crop rotation"]] },
};
export const componentDefaults = kind => Object.hasOwn(definitions, kind) ? structuredClone(definitions[kind]) : undefined;
const prompts = new Set(["confirm", "input", "editor", "select", "multi"]);
export function componentOutput(kind, p) {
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
  let tty, pipe = "", stream = prompts.has(kind) || ["empty", "progress", "error", "success"].includes(kind) ? "stderr" : "stdout";
  switch (kind) {
    case "table": {
      require(Array.isArray(p.columns) && p.columns.length > 0 && p.columns.length <= 16 && p.columns.every(v => line(v) && v.trim()) &&
        Array.isArray(p.rows) && p.rows.length <= 128 && p.rows.every(r => Array.isArray(r) && r.length === p.columns.length && r.every(line)),
      "Supply 1 to 16 column names and up to 128 rows with the same number of cells.");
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
export const componentLabels = { message: "Message", question: "Question", initial: "Initial value", defaultYes: "Default answer",
  title: "Title", body: "Description", url: "URL", usage: "Command usage", options: "Options", selected: "Selected option", checked: "Checked options" };

// Offer typed editing to a legacy layer only if every output byte can be
// reconstructed. Captured ANSI and bespoke formatting stay in the raw editor.
export function editableProps(el) {
  if (el.props) return el.props;
  const p = componentDefaults(el.kind);
  if (!p) return;
  const text = el.tty;
  if (el.kind === "progress" && /^- [^\n]+\n$/.test(text)) p.message = text.slice(2, -1);
  if (el.kind === "select" || el.kind === "multi") {
    const [first, ...lines] = text.trimEnd().split("\n"), multi = el.kind === "multi";
    if (!first.startsWith("? ") || !lines.every(l => (multi ? /^[> ] \[[x ]\] .+/ : /^[> ] .+/).test(l))) return;
    p.question = first.slice(2); p.selected = lines.findIndex(l=>l.startsWith(">"));
    p.options = lines.map(l=>l.slice(multi ? 6 : 2));
    if (multi) p.checked = lines.flatMap((l,i)=>l.slice(2,5) === "[x]" ? [i] : []);
  }
  try { const r = componentOutput(el.kind,p); if (Object.entries(r).every(([k,v])=>v === el[k])) return p; }
  catch (e) { if (e.status !== 400) throw e; }
}
