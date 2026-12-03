import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { helper, type isolated } from "../../ghmock/transport.mjs";
import { InfrastructureError } from "../core/errors.js";

export const terminalInput = z.strictObject({
  id: z.string().uuid(),
  text: z.string().max(1024).regex(/^[^\x00-\x1f\x7f-\x9f]*$/u, "Supply one answer without control characters."),
});
const keys: Record<string, string> = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", enter: "\r" };

/** Literal answers submit one line. An explicit navigation sequence submits only if it ends in {enter}. */
export function terminalKeys(text: string): string {
  if (!/^(?:\{(?:up|down|left|right|enter)\})+$/i.test(text)) return text + "\r";
  if (!/^(?:\{(?:up|down|left|right)\})*(?:\{enter\})?$/i.test(text)) throw new Error("Use at most one {enter}, at the end of the answer.");
  return text.toLowerCase().replace(/\{(\w+)\}/g, (_, key: string) => keys[key]!);
}

type Box = Awaited<ReturnType<typeof isolated>>;
type Control = { screen: string } | { accepted: number };

/** Supervises one PTY bridge. Only its merged candidate bytes go into the command's stdout evidence. */
export class MockTerminal {
  private child?: ChildProcessWithoutNullStreams;
  private reply?: { resolve: (value: Control) => void; reject: (error: Error) => void };
  closed = false;
  finalScreen?: string;

  async run(box: Box, args: string[], signal: AbortSignal, output: (text: string) => void): Promise<number | null> {
    signal.throwIfAborted();
    const child = this.child = spawn(helper, ["terminal", "--", box.executable, ...box.prefix, ...args],
      { cwd: box.cwd, env: box.env, stdio: ["pipe", "pipe", "pipe"] });
    const abort = () => { child.stdin.end(); child.kill("SIGTERM"); };
    signal.addEventListener("abort", abort, { once: true });
    let exit: number | undefined, diagnostics = "";
    child.stdin.on("error", () => {}); // A final answer can race the command exiting; close settles the pending request.
    child.stdout.setEncoding("utf8").on("data", output);
    createInterface({ input: child.stderr }).on("line", (line: string) => {
      try {
        const event = JSON.parse(line);
        if (typeof event.exit === "number") {
          exit = event.exit;
          if (typeof event.screen === "string") this.finalScreen = event.screen;
        }
        if (typeof event.accepted === "number" || typeof event.screen === "string" && event.exit === undefined) {
          this.reply?.resolve(event); this.reply = undefined;
        }
      } catch { diagnostics = (diagnostics + line + "\n").slice(-2000); }
    });
    try {
      const code = await new Promise<number | null>((ok, fail) => { child.once("error", fail); child.once("close", ok); });
      if (code === null && signal.aborted) return null;
      if (code !== 0 || exit === undefined) throw new InfrastructureError(`ghmock terminal bridge failed (${code}): ${diagnostics.trim()}`);
      return exit < 0 ? null : exit;
    } finally {
      this.closed = true; this.child = undefined;
      this.reply?.reject(new Error("Terminal has closed.")); this.reply = undefined;
      signal.removeEventListener("abort", abort);
    }
  }

  private control(line: string): Promise<Control> {
    const child = this.child;
    if (!child?.stdin.writable || this.closed) throw new Error("Terminal is not running.");
    const pipe = child.stdin;
    if (this.reply) throw new InfrastructureError("Overlapping terminal control requests.");
    let timer: NodeJS.Timeout;
    return new Promise<Control>((resolve, reject) => {
      const reply = this.reply = { resolve, reject };
      timer = setTimeout(() => {
        this.reply = undefined; child.kill("SIGTERM"); pipe.end();
        reject(new InfrastructureError("Terminal control acknowledgement timed out."));
      }, 2000);
      pipe.write(line + "\n", error => {
        // EPIPE means the peer is exiting. Let close settle this together with
        // the real exit status instead of losing a normally completed command.
        if (error && (error as NodeJS.ErrnoException).code !== "EPIPE" && this.reply === reply) {
          this.reply = undefined; reject(new InfrastructureError(`Terminal control failed: ${error.message}`));
        }
      });
    }).finally(() => clearTimeout(timer));
  }
  async input(keys: string): Promise<number> {
    const result = await this.control("keys " + Buffer.from(keys).toString("base64"));
    if (!("accepted" in result)) throw new InfrastructureError("No terminal input acknowledgement.");
    return result.accepted;
  }
  async screen(): Promise<string | undefined> {
    if (this.closed || !this.child?.stdin.writable) return;
    try {
      const result = await this.control("screen");
      if (!("screen" in result)) throw new InfrastructureError("No terminal screen acknowledgement.");
      return result.screen;
    } catch (e) { if (!this.closed) throw e; }
  }
}
