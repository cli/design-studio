import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Tool } from "@github/copilot-sdk";
import type { GhCall } from "../core/calls.js";
import { InfrastructureError } from "../core/errors.js";
import type { DesignSurface } from "../suites/feature/definition.js";
import type { MockBackend } from "./mock.js";

type Operation = DesignSurface["operations"][number];
type Job = { call: GhCall; possible: Operation[]; index: number; cursor: number };
const argv = z.strictObject({ args: z.array(z.string().max(4096)).max(96), background: z.boolean().optional() });
const input = z.strictObject({ id: z.string().uuid(), text: z.string().max(4096) });
function tokens(args: string[]) {
  const stop=args.indexOf("--");
  return [...(stop<0?args:args.slice(0,stop)).flatMap(a => a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a]),
    ...(stop<0?[]:args.slice(stop))];
}
function signature(args: string[], ops: Operation[]) {
  const aliases = new Map(ops.flatMap(o=>(o.aliases ?? []).flatMap(g=>g.map(a=>[a,g[0]!] as const))));
  const canonical = (a: string) => aliases.get(a) ?? a;
  const pairs = [], positional = [], words = tokens(args).map(canonical);
  const valued = new Set(ops.flatMap(o => tokens(o.args).filter((w, i, all) => w.startsWith("-") && all[i + 1] && !all[i + 1]!.startsWith("-")).map(canonical)));
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if(w==="--"){positional.push(...tokens(args).slice(i+1));break;}
    if (w.startsWith("-")) pairs.push([w, valued.has(w) ? words[++i] ?? null : null]);
    else positional.push(w);
  }
  return JSON.stringify([positional, pairs.sort(([a], [b]) => String(a).localeCompare(String(b)))]);
}

/** Evaluates only the authored public command surface. No shell, API, credentials, or reference goals are accessible. */
export class DesignBackend {
  readonly tools: Tool[];
  private readonly jobs = new Map<string, Job>();
  private surface?: DesignSurface;
  private native?: MockBackend;
  private commands = 0;
  private bytes = 0;
  constructor(private changed: (c: GhCall, phase: "start" | "output" | "end") => void) {
    this.tools = [
      { name: "gh", description: "Run the GitHub CLI. Supply literal arguments after gh. You can inspect help. A waiting prompt returns an id.",
        parameters: argv.toJSONSchema(), defer: "never", skipPermission: true, handler: (args,invocation) => this.run(argv.parse(args).args, invocation?.signal) },
      { name: "gh_input", description: "Answer an open CLI prompt by id. Supply text (empty means Enter), an option label, or {up}/{down}/{enter} keys.",
        parameters: input.toJSONSchema(), defer: "never", skipPermission: true, handler: args => { const { id, text } = input.parse(args); return this.answer(id, text); } },
    ];
  }
  configure(surface: DesignSurface, native?:MockBackend) { this.surface = surface; this.native=native; }
  private emit(c: GhCall, stdout: string, stderr: string, exit: number | null) {
    for (const [stream, text] of [["stdout", stdout], ["stderr", stderr]] as const) if (text) {
      this.bytes += Buffer.byteLength(text);
      if (this.bytes > 2 * 1024 * 1024) throw new InfrastructureError("Design terminal output budget exceeded.");
      c.output.push({ stream, text, at: Date.now() }); this.changed(c, "output");
    }
    if (exit !== null) { c.exitCode = exit; c.success = exit === 0; c.endedAt = Date.now(); this.changed(c, "end"); }
    return { exit, stdout, stderr };
  }
  private async run(args: string[],signal?:AbortSignal) {
    if (!this.surface || ++this.commands > 48) throw new InfrastructureError("Design CLI unavailable or command budget exceeded.");
    const { operations, help } = this.surface, id = randomUUID();
    const route = operations.filter(o => o.route.every((w, i) => args[i] === w));
    const candidates = route.filter(o => signature(o.args, route) === signature(args, route));
    const helpAt=args.indexOf("--"),helpArgs=helpAt<0?args:args.slice(0,helpAt);
    const helping=!args.length || args[0]==="help" || helpArgs.includes("--help") || helpArgs.includes("-h");
    const topic=helpArgs.filter(a=>a!=="help"&&a!=="--help"&&a!=="-h");
    if(this.native && !candidates.length && !route.some(o=>o.behavior) &&
      (!helping || !operations.some(o=>topic.every((w,i)=>w===o.route[i]))))return this.native.command(args,signal);
    if(this.native && helping && !topic.length) {
      // The public help must advertise unshipped recorded routes as well as native commands.
      return this.native.command(args,signal,undefined,`\nDesigned commands:\n${[...new Set(operations.map(o=>"  gh "+o.route.join(" ")))].join("\n")}\n`);
    }
    const c: GhCall = { kind: "gh", id: "gh:" + id, arguments: args, startedAt: Date.now(), output: [], inputs: [] };
    this.changed(c, "start");
    if (args.length === 1 && ["--version","version"].includes(args[0]!)) return this.emit(c, "gh version design-studio (modeled interface)\n", "", 0);
    if (helping) {
      const path = topic;
      const matches = operations.filter(o => path.every((w, i) => o.route[i] === w));
      if (!matches.length) return this.emit(c, "", "Unknown help topic. See `gh --help`.\n", 1);
      const names = [...new Set(matches.flatMap(o => o.route[path.length] ?? []))];
      const flags = [...new Set(matches.flatMap(o => [...tokens(o.args).filter(w => w.startsWith("-")), ...(o.aliases ?? []).flat()]))];
      return this.emit(c, `Usage: gh ${path.join(" ")}${names.length ? " <command>" : ""} [flags]\n` +
        (names.length ? `\nCommands:\n  ${names.join("\n  ")}\n` : "") + (flags.length ? `\nFlags:\n  ${flags.join("\n  ")}\n` : "") +
        (help.trim() ? `\n${help.trim()}\n` : ""), "", 0);
    }
    const data = route.find(o => o.behavior);
    if (data?.behavior && data.issues) {
      let state = "open", fields: string[] | undefined;
      const tail = tokens(args.slice(data.route.length));
      for (let i = 0; i < tail.length; i++) {
        const w = tail[i];
        if (w === "--state" || w === "-s") state = tail[++i] ?? "";
        else if (w === "--json" && data.behavior === "issue-list") fields = (tail[++i] ?? "").split(",");
        else return this.emit(c, "", `Unsupported argument: ${w}\n`, 1);
      }
      if (!["open","closed","all"].includes(state)) return this.emit(c, "", "Choose open, closed, or all.\n", 1);
      const rows = data.issues.filter(i => state === "all" || i.state === state);
      if (data.behavior === "issue-count") return this.emit(c, `${rows.length}\n`, "", 0);
      if (fields?.some(f => !["number","title","state"].includes(f))) return this.emit(c, "", "Choose number, title, or state.\n", 1);
      const text = fields ? JSON.stringify(rows.map(i => Object.fromEntries(fields.map(f => [f, f === "state" ? i.state.toUpperCase() : f === "number" ? i.number : i.title])))) + "\n"
        : rows.map(i => `${i.number}\t${i.state.toUpperCase()}\t${i.title}\n`).join("");
      return this.emit(c, text, "", 0);
    }
    if (!candidates.length) return this.emit(c, "", "Unknown command, flag, or value in this design. See `gh --help`.\n", 1);
    const first = candidates[0]!.screens[0]!, result = this.emit(c, first.stdout, first.stderr, first.exit);
    if (first.exit !== null) return result;
    this.jobs.set(id, { call: c, possible: candidates, index: 0, cursor: first.cursor ?? 0 });
    return { ...result, id, status: "waiting-for-input" };
  }
  private answer(id: string, text: string) {
    const j = this.jobs.get(id);
    if (!j) throw new Error("No running terminal with that id.");
    const before = j.possible[0]!.screens[j.index]!;
    if (j.call.inputs!.length >= 128) throw new InfrastructureError("Design terminal input budget exceeded.");
    j.call.inputs!.push({ text, at: Date.now() });
    let answer = text;
    if (before.choices?.length && /^(?:\{(?:up|down|enter)\})+$/i.test(text)) {
      const keys = text.toLowerCase().match(/\{(up|down|enter)\}/g)!;
      for (const key of keys) {
        if (key === "{enter}") break;
        j.cursor = (j.cursor + (key === "{up}" ? -1 : 1) + before.choices.length) % before.choices.length;
      }
      if (!keys.includes("{enter}")) return { ...this.emit(j.call, before.choices[j.cursor] + "\n", "", null), id, status: "waiting-for-input" };
      answer = before.choices[j.cursor]!;
    } else if (before.choices?.length && (!text || text === "{enter}")) answer = before.choices[j.cursor]!;
    const matches = j.possible.filter(o => {
      const expected = o.screens[j.index + 1]?.answer;
      return expected !== undefined && (expected === text || Boolean(before.choices?.length && expected.toLowerCase() === answer.toLowerCase()));
    });
    if (!matches.length) return { ...this.emit(j.call, "", "No modeled transition for that input.\n", null), id, status: "waiting-for-input" };
    const frame = matches[0]!.screens[++j.index]!; j.possible = matches; j.cursor = frame.cursor ?? 0;
    const result = this.emit(j.call, frame.stdout, frame.stderr, frame.exit);
    if (frame.exit !== null) { this.jobs.delete(id); return result; }
    return { ...result, id, status: "waiting-for-input" };
  }
  close() { for (const j of this.jobs.values()) this.emit(j.call, "", "", 130); this.jobs.clear(); }
}
