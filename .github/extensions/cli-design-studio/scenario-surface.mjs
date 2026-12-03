import { ansi } from "./terminal.mjs";
import { check, output, visibleElements } from "./model.mjs";

// Parse literal argv, not shell syntax. No expansions, redirects, pipes or programs run here.
export function commandWords(text) {
  const words = []; let word = "", quote = "", started = false, escaped = false;
  for (const c of text ?? "") {
    if (escaped) { word += c; escaped = false; continue; }
    if (c === "\\" && quote !== "'") { escaped = started = true; continue; }
    if (quote) { if (c === quote) quote = ""; else word += c; continue; }
    if (c === "'" || c === '"') { quote = c; started = true; continue; }
    if (/\s/.test(c)) { if (started) words.push(word); word = ""; started = false; continue; }
    check(!/[|;&<>`$]/.test(c), "Use a literal `gh` invocation, not a shell expression.");
    word += c; started = true;
  }
  check(!quote && !escaped, "Close the quote or escape in the command.");
  if (started) words.push(word);
  check(words.shift() === "gh" && words.length && words.length <= 96, "Start the operation with a literal `gh` command.");
  return words;
}
export function operationFrames(s) {
  const groups = []; let current;
  for (const frame of s.steps) {
    if (!current) { current = { args: commandWords(frame.send), frames: [] }; groups.push(current); }
    else check(frame.send !== null, `Specify what the user enters in “${frame.title}”.`);
    current.frames.push(frame);
    if (frame.exit !== null) current = null;
  }
  check(!current, "Give the final frame an exit code to finish the interaction.");
  return groups;
}
export function transcript(f, tty, interactive) {
  if (interactive) return { stdout: ansi(f), stderr: "" };
  const stream = name => tty ? ansi({ ...f, elements: visibleElements(f).filter(e => e.stream === name) }) : output(f, name);
  return { stdout: stream("stdout"), stderr: stream("stderr") };
}
export function promptControls(f) {
  const prompt = visibleElements(f).findLast(el => el.props?.options || el.kind === "confirm");
  return prompt?.props?.options ? { choices: prompt.props.options, cursor: prompt.props.selected } :
    prompt?.kind === "confirm" ? { choices: ["yes", "no"], cursor: Number(!prompt.props?.defaultYes) } : {};
}
export function routeFor(args) {
  const words = []; for (const a of args) { if (!/^[a-z][a-z0-9-]*$/.test(a)) break; words.push(a); }
  return words.slice(0, words[0] === "event" && words[1] === "subscription" ? 3 : ["api","help"].includes(words[0]) ? 1 : 2);
}
export function designSurface(d, activeId, tty) {
  const operations = [], skipped = [];
  for (const s of [...d.scenarios].sort((a,b) => Number(b.id === activeId) - Number(a.id === activeId))) {
    let groups;
    try { groups = operationFrames(s); }
    catch (e) { if (s.id === activeId) throw e; skipped.push(s.title); continue; }
    for (const { args, frames } of groups) {
      const interactive = frames.length > 1, route = routeFor(args); check(route.length, "Provide a command name after `gh`.");
      const screens = frames.map((f, i) => {
        return { ...transcript(f, tty, interactive), exit: f.exit,
          ...(i && { answer: f.send }), ...promptControls(f) };
      });
      const aliases = (frames[0].routeFlags ?? []).filter(f=>f.includes("|")).map(f=>f.split("|"));
      if (route.join(" ") === "issue list" && args.includes("--state") && !aliases.some(a=>a.includes("--state"))) aliases.push(["--state","-s"]);
      operations.push({ args, route, screens, ...(aliases.length ? { aliases } : {}),
        ...(["issue-list","issue-count"].includes(s.behavior) ? { behavior: s.behavior, issues: s.issues } : {}) });
    }
  }
  check(operations.length && operations.length <= 256, "The design target needs 1 to 256 modeled operations.");
  return { help: d.help, operations, skipped };
}
