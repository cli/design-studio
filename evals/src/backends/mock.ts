import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import type { Tool } from "@github/copilot-sdk";
import { requestSignature } from "../../ghmock/request-signature.mjs";
import { helper, isolated, mockSetup, scratch } from "../../ghmock/transport.mjs";
import type { GhCall } from "../core/calls.js";
import { InfrastructureError } from "../core/errors.js";
import type { MockFixture } from "../suites/feature/definition.js";
import type { Command } from "../../ghmock/behavior.mjs";
import { MockTerminal, terminalInput, terminalKeys } from "./mock-terminal.js";

const argv = z.strictObject({ args: z.array(z.string().max(4096).regex(/^[^\0]*$/)).max(96), background: z.boolean().optional() });
const jobInput = z.strictObject({ id: z.string().uuid(), action: z.enum(["read", "wait", "stop"]) });
type Output = { exit: number | null; stdout: string; stderr: string };
type Job = { controller: AbortController; result: Promise<Output>; terminal?: MockTerminal; busy?: boolean };
const receipt = z.object({ name: z.string().optional(), host: z.string(), method: z.string(), status: z.int(), path: z.string().optional(), raw_query: z.string().optional(),
  graphql: z.object({ kind: z.string(), operation: z.string().optional(), query: z.string(), variables: z.record(z.string(), z.json()).optional() }).optional(), body: z.string().optional(),
  raw_body: z.string().optional(),
  matched: z.boolean(), blocked: z.boolean().optional(), off_schema: z.boolean().optional(), schema_note: z.string().optional(),
  schema_problems: z.array(z.string()).optional(), query_problems: z.array(z.string()).optional() });
export type RequestReceipt = Omit<z.infer<typeof receipt>, "raw_body">;
type Changed = (call: GhCall, phase: "start" | "output" | "end") => void;
type Box = Awaited<ReturnType<typeof isolated>>;
const ready = z.object({ ready: z.literal(true), schemas: z.array(z.object({ name: z.string(), sha256: z.string().length(64) })).length(2) });

/** A trial owns one ghmock server: help, retries and later commands all see the same fixture cursors. */
export class MockBackend {
  readonly tools: Tool[];
  readonly requests: (RequestReceipt & { callId?: string })[] = [];
  readonly controller = new AbortController();
  readonly calls: GhCall[] = [];
  schemas: { name: string; sha256: string }[] = [];
  version = "";
  error?: Error;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pending = new Set<Promise<Output>>();
  private readonly jobs = new Map<string, Job>();
  private terminal = false;
  private activeTerminal?: string;
  private answers = 0;
  private guards = new Map<string, Set<string>>();
  private receipts: Promise<void> = Promise.resolve();
  private concurrent = false;
  private repository = "";
  private readonly lines: AsyncIterator<string>;
  private readonly exited: Promise<void>;
  private stopped = false;
  private outputBytes = 0;
  private diagnostics = "";
  private constructor(readonly root: string, private gh: string, private server: ChildProcessWithoutNullStreams, readonly socket: string,
    private box: Box, private changed: Changed) {
    this.lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    server.stderr.on("data", chunk => { this.diagnostics = (this.diagnostics + chunk).slice(-2000); });
    this.exited = new Promise((ok, fail) => {
      server.once("error", fail);
      server.once("close", code => code === 0 && this.stopped ? ok() : fail(new InfrastructureError(`ghmock stopped unexpectedly (${code}): ${this.diagnostics}`)));
    });
    this.exited.catch(e => { this.error = e; });
    server.stdin.on("error", e => { if (!this.stopped) this.error = e; });
    this.tools = [{ name: "gh", description: "Run the installed GitHub CLI in the current repository. Supply literal arguments after gh. You can inspect its help. A background invocation returns a job ID.",
      parameters: argv.toJSONSchema(), defer: "never", skipPermission: true,
      handler: (input, invocation) => {
        const { args, background } = argv.parse(input);
        if (this.terminal) return this.startTerminal(args, background, invocation.signal);
        if (!background) return this.command(args, invocation.signal);
        if (this.jobs.size >= 8) throw new Error("Too many background jobs. Wait for or stop a previous job.");
        const id = randomUUID(), controller = new AbortController();
        const result = this.command(args, controller.signal, "gh:" + id);
        this.jobs.set(id, { controller, result }); return { id };
      } }, { name: "gh_job", description: "Read output so far, wait for completion, or stop a background CLI job by ID.",
      parameters: jobInput.toJSONSchema(), defer: "never", skipPermission: true, handler: async (input, invocation) => {
        const { id, action } = jobInput.parse(input), job = this.jobs.get(id);
        if (!job) throw new Error("Unknown job");
        if (job.terminal && action !== "stop") return this.terminalTurn(id, job, action, invocation.signal);
        const call = this.calls.find(c => c.id === "gh:" + id);
        if (action === "read" && call?.endedAt === undefined) return { status: "running", output: call?.output ?? [] };
        if (action === "stop") job.controller.abort();
        try { return await job.result; } finally { this.jobs.delete(id); }
      } }];
  }
  /** Opt an authored feature into a real terminal before configuring its fixture. Pipe and event trials stay unchanged. */
  enableTerminal(): void {
    if (this.repository) throw new InfrastructureError("Enable terminal interaction before configuring the fixture.");
    if (this.terminal) return;
    this.terminal = true;
    this.tools[0]!.description += " A command still running in the terminal returns its job ID and current screen. Inspect it with gh_job, or answer a visible prompt with gh_input. Finish or stop it before starting another command.";
    this.tools[1]!.description += " Waiting for terminal output is bounded and may return another running screen.";
    this.tools.push({ name: "gh_input", description: "Answer the current terminal job. Literal text is typed and submitted; an empty string presses Enter. To navigate instead, use {up}, {down}, {left}, {right}, optionally followed by {enter}. Send one answer at a time.",
      parameters: terminalInput.toJSONSchema(), defer: "never", skipPermission: true, handler: (input, invocation) => {
        const { id, text } = terminalInput.parse(input), job = this.jobs.get(id);
        if (!job?.terminal || job.terminal.closed) throw new Error("Unknown or finished terminal job.");
        return this.terminalTurn(id, job, "input", invocation.signal, text);
      } });
  }
  private startTerminal(args: string[], background?: boolean, signal?: AbortSignal) {
    if (this.activeTerminal) throw new Error(`Terminal job ${this.activeTerminal} is still running. Continue it with gh_input or stop it with gh_job.`);
    if (this.jobs.size >= 8) throw new Error("Too many retained jobs. Collect a previous job with gh_job.");
    const id = randomUUID(), controller = new AbortController(), terminal = new MockTerminal();
    this.activeTerminal = id;
    const result = this.enqueue(args, controller.signal, "gh:" + id, terminal);
    result.then(() => { this.activeTerminal = undefined; }, () => { this.activeTerminal = undefined; });
    const job = { controller, result, terminal };
    this.jobs.set(id, job);
    return this.terminalTurn(id, job, "start", signal, undefined, background).catch(e => {
      controller.abort(); this.jobs.delete(id); throw e;
    });
  }
  private async terminalTurn(id: string, job: Job, action: "start" | "input" | "read" | "wait", signal?: AbortSignal, text?: string, keep = false) {
    if (job.busy) throw new Error("Wait for the current terminal operation.");
    const terminal = job.terminal!;
    const abort = () => job.controller.abort();
    job.busy = true;
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (signal?.aborted) { abort(); signal.throwIfAborted(); }
      if (this.error) throw this.error;
      const callId = "gh:" + id;
      let call = this.calls.find(c => c.id === callId);
      const before = action === "wait" || action === "input" ? call?.output.length ?? 0 : 0;
      if (text !== undefined) {
        if (!call || call.endedAt !== undefined || terminal.closed) throw new Error("Terminal is not running.");
        if (this.answers >= 64) throw new Error("The trial's 64 terminal answers are exhausted.");
        const screen = await terminal.screen();
        const at = await terminal.input(terminalKeys(text));
        (call.inputs ??= []).push({ text, at, ...(screen !== undefined && { screen }) });
        this.answers++;
      }
      // Silence is not proof of a prompt. Return the actual screen, or the real
      // exit if it arrives first. Even a silent command yields control to the agent.
      const until = Date.now() + (action === "read" ? 0 : 2000);
      while (this.activeTerminal === id && !terminal.closed && Date.now() < until) {
        call ??= this.calls.find(c => c.id === callId);
        if (call && call.output.length > before && Date.now() - call.output.at(-1)!.at >= 120) break;
        await delay(25);
      }
      if (this.activeTerminal === id && !terminal.closed) {
        if (!call) return { id, status: "running" as const, screen: "", stdout: "", stderr: "" };
        const screen = await terminal.screen();
        if (screen !== undefined && !terminal.closed) {
          const stdout = call.output.slice(before).map(o => o.text).join("").slice(-32768);
          await this.collectReceipts(call);
          return { id, status: "running" as const, screen, stdout, stderr: "" };
        }
      }
      try { const result = await job.result; return keep ? { id, ...result } : result; }
      finally { if (!keep) this.jobs.delete(id); }
    } catch (e) {
      if (e instanceof InfrastructureError) { this.error ??= e; this.controller.abort(); }
      throw e;
    } finally {
      // The SDK may abort an invocation *after* its tool has returned. This
      // must not kill the terminal while the agent considers its next answer.
      signal?.removeEventListener("abort", abort);
      job.busy = false;
    }
  }
  static async open(gh: string, changed: Changed): Promise<MockBackend> {
    const info = await mockSetup(gh);
    if (info.missing.length) throw new InfrastructureError(info.missing.join(" "));
    const root = await scratch(), service = join(root, "fixture"), workspace = join(root, "candidate");
    let backend: MockBackend | undefined;
    try {
      await Promise.all([mkdir(service, { mode: 0o700 }), mkdir(workspace, { mode: 0o700 })]);
      const socket = join(service, "api.sock");
      const host = await isolated(helper, service, socket, true);
      const box = await isolated(gh, workspace, socket);
      const child = spawn(host.executable, [...host.prefix, "serve", "--api-socket", host.address], {
        cwd: host.cwd, env: host.env, stdio: ["pipe", "pipe", "pipe"],
      });
      backend = new MockBackend(root, gh, child, socket, box, changed);
      backend.schemas = ready.parse(await backend.line()).schemas;
      return backend;
    } catch (e) { if (backend) await backend.close(); else await rm(root, { recursive: true, force: true }); throw e; }
  }
  private async line(): Promise<unknown> {
    const timer = AbortSignal.timeout(15000);
    let abort!: () => void;
    const timeout = new Promise<never>((_, reject) => {
      abort = () => reject(new InfrastructureError("ghmock control timed out")); timer.addEventListener("abort", abort, { once: true });
    });
    try {
      const data = await Promise.race([this.lines.next(), timeout, this.exited.then(() => { throw new Error("ghmock closed"); })]);
      if (data.done) throw new InfrastructureError(`ghmock returned no control record: ${this.diagnostics}`);
      return JSON.parse(data.value);
    } finally { timer.removeEventListener("abort", abort); }
  }
  async setResponses(responses: MockFixture["responses"]): Promise<void> {
    const guards = new Map<string, Set<string>>();
    for (const [name, replies] of Object.entries(responses)) {
      for (const reply of replies) {
        if (!("requestSignatures" in reply)) continue;
        const signatures = z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(64).parse(reply.requestSignatures);
        if (replies.length !== 1) throw new InfrastructureError(`Guarded fixture responses cannot be sequenced: ${name}`);
        guards.set(name, new Set(signatures));
      }
    }
    const out = join(this.root, "fixture/responses.json"), tmp = `${out}.${randomUUID()}`;
    await writeFile(tmp, JSON.stringify(responses), { mode: 0o600 }); await rename(tmp, out);
    this.guards = guards;
  }
  async configure(fixture: MockFixture, tty = false, front?: string, tree?: string, design?: {commands: Command[]}): Promise<void> {
    this.repository = fixture.repository;
    const config = join(this.root, "candidate");
    if (front) {
      if (this.terminal && !design) throw new InfrastructureError("Terminal jobs require a serial feature fixture.");
      this.box = await isolated(this.gh, config, front, false, tree); this.concurrent = !design;
    }
    if (design) {
      await writeFile(join(config,"design-commands.json"),JSON.stringify(design.commands),{mode:0o600});
      this.box.env.GH_DESIGN_COMMANDS=join(this.box.env.HOME!,"design-commands.json");
    }
    await this.setResponses(fixture.responses);
    await writeFile(join(config, "config.yml"), `version: "1"\nhttp_unix_socket: ${JSON.stringify(this.box.address)}\ncolor_labels: ${fixture.colorLabels ? "enabled" : "disabled"}\n`, { mode: 0o600 });
    // The test token authenticates nothing. A model credential never enters either sandbox.
    Object.assign(this.box.env, { GH_TOKEN: "ghmock-synthetic-only", GH_HOST: "github.com", GH_REPO: fixture.repository,
      ...(this.terminal ? { TERM: "xterm-256color", COLORTERM: "truecolor", GH_PAGER: "cat" } :
        tty ? { GH_FORCE_TTY: "120", TERM: "xterm-256color", COLORTERM: "truecolor" } : { NO_COLOR: "1", TERM: "dumb" }) });
    if (this.terminal) delete this.box.env.GH_PROMPT_DISABLED;
    const version = await this.invoke(["--version"], undefined, false, undefined, this.terminal ? new MockTerminal() : undefined);
    this.version = stripVTControlCharacters(version.stdout.split(/\r?\n/)[0] ?? "");
    if (version.exit !== 0 || !this.version.startsWith("gh version ")) throw new InfrastructureError("The mock candidate did not identify itself as gh.");
  }
  command(args: string[], signal?: AbortSignal, id = "gh:" + randomUUID(), helpAppend = ""): Promise<Output> {
    return this.enqueue(args, signal, id, undefined, helpAppend);
  }
  private enqueue(args: string[], signal: AbortSignal | undefined, id: string, terminal?: MockTerminal, helpAppend = ""): Promise<Output> {
    const work = (this.concurrent ? Promise.resolve() : this.queue).then(async () => {
      if (this.error) throw this.error;
      if (this.calls.length >= 48) throw new InfrastructureError("The 48-command mock trial budget was exceeded.");
      return this.invoke(argv.parse({ args }).args, signal, true, id, terminal, helpAppend);
    });
    this.pending.add(work);
    this.queue = work.then(() => {}, e => { if (!this.controller.signal.aborted && !signal?.aborted) this.error = e instanceof Error ? e : new Error(String(e)); })
      .finally(() => this.pending.delete(work));
    return work;
  }
  private async invoke(args: string[], signal: AbortSignal | undefined, observe: boolean, id = "gh:" + randomUUID(), terminal?: MockTerminal, helpAppend = ""): Promise<Output> {
    // The only executable is the supplied candidate. There is no shell, user
    // config, keyring, IP networking, or mounted answer key in its sandbox.
    const overflow = new AbortController();
    const stop = AbortSignal.any([this.controller.signal, AbortSignal.timeout(180000), overflow.signal, ...(signal ? [signal] : [])]);
    stop.throwIfAborted();
    const call: GhCall = { id, kind: "gh", arguments: args, startedAt: Date.now(), output: [] };
    if (observe) { this.calls.push(call); this.changed(call, "start"); }
    const streams = { stdout: "", stderr: "" };
    const output = (stream: "stdout" | "stderr", text: string) => {
      this.outputBytes += Buffer.byteLength(text);
      if (this.outputBytes > 2 * 1024 * 1024) {
        this.error ??= new InfrastructureError("Candidate interrupted or mock output budget exceeded.");
        overflow.abort(); return;
      }
      streams[stream] += text;
      if (observe) { call.output.push({ stream, text, at: Date.now() }); this.changed(call, "output"); }
    };
    let exit: number | null;
    if (terminal) {
      exit = await terminal.run(this.box, args, stop, text => output("stdout", text));
      if (terminal.finalScreen !== undefined) call.finalScreen = terminal.finalScreen;
    }
    else {
      const child = spawn(this.box.executable, [...this.box.prefix, ...args], { cwd: this.box.cwd, env: this.box.env,
        stdio: ["ignore", "pipe", "pipe"], signal: stop, killSignal: "SIGKILL" });
      for (const stream of ["stdout", "stderr"] as const) child[stream].setEncoding("utf8").on("data", text => output(stream, text));
      exit = await new Promise<number | null>((ok, fail) => { child.once("error", e => { if (e.name !== "AbortError") fail(e); }); child.once("close", ok); });
    }
    if (exit === null && !this.controller.signal.aborted && !signal?.aborted || overflow.signal.aborted) throw new InfrastructureError("Candidate interrupted or mock output budget exceeded.");
    if(exit===0 && helpAppend)output("stdout",helpAppend);
    call.exitCode = exit; call.success = exit === 0; call.endedAt = Date.now();
    if (observe) this.changed(call, "end");
    await this.collectReceipts(call);
    return { exit, ...streams };
  }
  private collectReceipts(call: GhCall) {
    // Feature calls are serial, so request ownership is exact. Event calls may
    // overlap; their graders use the timestamped process output, not this attribution.
    return this.receipts = this.receipts.then(async () => {
      this.server.stdin.write("requests\n");
      for (const { raw_body, ...r } of z.array(receipt).parse(await this.line())) {
        this.requests.push({ ...r, ...this.concurrent ? {} : { callId: call.id } });
        const problems = [...r.query_problems ?? [], ...r.schema_problems ?? [], ...r.schema_note ? [r.schema_note] : []];
        const allowed = r.name ? this.guards.get(r.name) : undefined;
        if (allowed && (raw_body !== undefined || !allowed.has(requestSignature(r)))) problems.push("request signature does not match the verified fixture");
        const [owner, name] = this.repository.split("/"), vars = r.graphql?.variables;
        const restRepo = /^\/repos\/([^/]+\/[^/]+)(?:\/|$)/.exec(r.path ?? "")?.[1];
        if (restRepo && restRepo !== this.repository || vars?.owner && vars.owner !== owner ||
          vars?.owner && (vars.repo ?? vars.name) && (vars.repo ?? vars.name) !== name)
          problems.push("request targeted a different repository");
        if (!r.matched || r.blocked || r.off_schema || problems.length)
          throw new InfrastructureError(`Incomplete ghmock fixture for ${r.name ?? r.path}: ${problems.join("; ").slice(0, 1000) || "no matching reply"}`);
      }
    }).catch(e => { this.error ??= e; this.controller.abort(); throw e; });
  }
  async finishCommands() {
    this.controller.abort();
    await Promise.allSettled([...this.pending]); await this.queue;
    this.jobs.clear();
    if (this.error) throw this.error;
  }
  async close() {
    this.stopped = true; this.controller.abort();
    try { await Promise.allSettled([...this.pending]); this.jobs.clear(); this.server.stdin.end(); await this.exited; }
    finally { await rm(this.root, { recursive: true, force: true }); }
  }
}
