import { check, makeElement, makeScenario, makeStep, palette } from "./model.mjs";

// Accept planning Markdown as well as a .feature file. Keep unrenderable
// outcomes as criteria, not invented terminal output.
export function importGherkin(source) {
  check(typeof source === "string" && source.length <= 64000, "Provide up to 64,000 characters of Gherkin.");
  const blocks = [...source.matchAll(/^\s*(`{3,}|~{3,})gherkin[^\n]*\n([\s\S]*?)^\s*\1\s*$/gmi)];
  const lines = (blocks.length ? blocks.map(b => b[2]).join("\n") : source).replaceAll("\r\n", "\n").split("\n");
  const result = [];
  let background = [], ruleBackground = [], inRule = false, scenario, section, examples;
  const fields = line => {
    check(line.endsWith("|"), "A Gherkin data row must end with |.");
    const cells = []; let cell = "";
    for (let i = 1; i < line.length; i++) {
      if (line[i] === "|") { cells.push(cell.trim()); cell = ""; }
      else if (line[i] === "\\" && ["|", "\\", "n"].includes(line[i + 1])) {
        const c = line[++i]; cell += c === "n" ? "\n" : c;
      } else cell += line[i];
    }
    return cells;
  };
  function finish() {
    if (!scenario) return;
    const { title, entries, sets, outline } = scenario;
    check(!outline || sets.length && sets.every(rows => rows.length > 1), `Scenario Outline "${title}" needs a populated Examples table.`);
    const cases = outline ? sets.flatMap(([names, ...rows]) => rows.map(values => {
      check(names.every(Boolean) && new Set(names).size === names.length && values.length === names.length, "Invalid Examples table headings or row width.");
      return new Map(names.map((name, i) => [name, values[i]]));
    })) : [null];
    for (const [i, values] of cases.entries()) {
      check(result.length < 64, "Import at most 64 scenarios at once.");
      const replace = s => values ? s.replace(/<([^>]+)>/g, (all, k) => values.get(k) ?? all) : s;
      const s = makeScenario(replace(title) + (outline ? ` (${i + 1})` : ""));
      s.steps = [];
      const steps = [...background, ...ruleBackground, ...entries].map(e => ({
        ...e, body: replace(e.body), literal: e.literal === undefined ? undefined : replace(e.literal), table: e.table?.map(replace),
      }));
      s.criteria = steps.map(e => `${e.word} ${e.body}` + (e.literal === undefined ? "" :
        `\n  """\n${e.literal.split("\n").map(line => "  " + line).join("\n")}\n  """`) + (e.table ? "\n" + e.table.map(row => "  " + row).join("\n") : "")).join("\n");
      let phase, frame;
      for (const e of steps) {
        if (!["And", "But", "*"].includes(e.word)) phase = e.word;
        if (phase === "Given" && /\b(?:non-interactive|piped|not a tty)\b/i.test(e.body)) s.mode = "pipe";
        if (phase === "When") {
          const cmd = /`(gh(?:\s[^`]*)?)`|"((?:gh\s)[^"]*)"|'((?:gh\s)[^']*)'|(?:^|\brun\s+)(gh\s.+)$/i.exec(e.body);
          const typed = /\b(?:type|enter|send)\s+(?:`([^`]*)`|"([^"]*)"|'([^']*)')/i.exec(e.body);
          frame = makeStep(e.body.slice(0, 160));
          frame.send = cmd ? (cmd[1] ?? cmd[2] ?? cmd[3] ?? cmd[4])
            : typed ? (typed[1] ?? typed[2] ?? typed[3]) : /\b(?:press|hit)\s+enter\b/i.test(e.body) ? "" : null;
          frame.exit = null;
          s.steps.push(frame);
        } else if (phase === "Then") {
          check(frame, `"${s.title}" has an outcome before an action.`);
          const code = /\b(?:exit(?:s)?(?:\s+(?:code|status|with))*\s*(?:is|of|:)?\s*)`?(\d+)\b/i.exec(e.body);
          if (code) { frame.exit = Number(code[1]); continue; }
          const table = e.table?.map(row => fields(row).join("\t")).join("\n");
          const literal = /\b(?:not|never|doesn't|shouldn't|without)\b/i.test(e.body) ? undefined
            : e.literal ?? table ?? /"([^"]*)"|`([^`]*)`/.exec(e.body)?.slice(1).find(x => x !== undefined);
          const stderr = /\bstderr\b/i.test(e.body);
          const kind = table !== undefined ? "table" : /\bempty\b/i.test(e.body) && literal === undefined ? "empty"
            : stderr || /\berror\b/i.test(e.body) ? "error" : /\btable|list of\b/i.test(e.body) ? "table"
              : /\bprompt\b/i.test(e.body) ? "input" : "text";
          const el = makeElement(palette.find(p => p.kind === kind));
          el.criterion = `${e.word} ${e.body}`;
          el.tty = literal === undefined ? "" : literal + "\n";
          el.pipe = /\b(?:stdout|stderr)\b/i.test(e.body) ? el.tty : "";
          if (/\bstdout\b/i.test(e.body)) el.stream = "stdout";
          else if (stderr) el.stream = "stderr";
          el.flag = "";
          frame.elements.push(el);
        }
      }
      check(s.steps.length && steps.some(e => e.word === "Then"), `"${s.title}" needs a When and a Then.`);
      result.push(s);
    }
    scenario = undefined;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^[#@]/.test(line)) continue;
    if (/^Feature:/.test(line)) { finish(); background = []; ruleBackground = []; inRule = false; section = examples = undefined; continue; }
    if (/^Rule:/.test(line)) { finish(); ruleBackground = []; inRule = true; section = examples = undefined; continue; }
    if (/^Background:/.test(line)) { finish(); section = inRule ? ruleBackground : background; examples = undefined; continue; }
    const heading = /^(?:Scenario|Example)( Outline| Template)?:\s*(.+)$/.exec(line);
    if (heading) {
      finish(); scenario = { title: heading[2], entries: [], sets: [], outline: Boolean(heading[1]) };
      section = scenario.entries; examples = undefined; continue;
    }
    if (/^Examples:/.test(line)) {
      check(scenario?.outline, `Examples must belong to a Scenario Outline (line ${i + 1}).`);
      examples = []; scenario.sets.push(examples); continue;
    }
    if (examples && line.startsWith("|")) { examples.push(fields(line)); continue; }
    if (!section) continue;
    const match = /^(Given|When|Then|And|But|\*)\s+(.+)$/.exec(line);
    check(match, `Unsupported Gherkin at line ${i + 1}: ${line.slice(0, 80)}`);
    const entry = { word: match[1], body: match[2] };
    const delimiter = /^(\s*)("""|```)(?:[\w-]*)\s*$/.exec(lines[i + 1] ?? "");
    if (delimiter) {
      const content = []; i += 2;
      while (i < lines.length && lines[i].trim() !== delimiter[2]) {
        content.push(lines[i].startsWith(delimiter[1]) ? lines[i].slice(delimiter[1].length) : lines[i]); i++;
      }
      check(i < lines.length, "Unterminated Gherkin doc string."); entry.literal = content.join("\n");
    } else if (lines[i + 1]?.trim().startsWith("|")) {
      entry.table = [];
      let n;
      while (lines[i + 1]?.trim().startsWith("|")) {
        const row = lines[++i].trim(), cells = fields(row); n ??= cells.length;
        check(cells.length === n, `Inconsistent table width at line ${i + 1}.`); entry.table.push(row);
      }
    }
    section.push(entry);
  }
  finish(); check(result.length, "No Gherkin scenarios found."); return result;
}
