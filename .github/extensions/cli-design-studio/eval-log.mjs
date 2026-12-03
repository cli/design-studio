import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { writePrivateJson as writeEvalJson } from "./store.mjs";
import { redactCredentials } from "./trial-access.mjs";

export { writeEvalJson };

const maxBytes = 64 * 1024, maxLine = 8192, maxLines = 400;
export const readSavedLog = async dir => JSON.parse(await readFile(join(dir, "runner-log.json"), "utf8"));
export const safeLogText = (text, secrets) => redactCredentials(stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""), secrets)
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]");

// Keep partial lines private until they can be redacted, even when a token or
// UTF-8 character is split across pipe chunks. A very long line is discarded
// as a unit rather than publishing a prefix of a credential.
export async function captureEvalLog(dir, secrets) {
  const path = join(dir, "runner-log.json"), lines = [], sizes = [];
  let bytes = 0, sequence = 0, timer, pending = Promise.resolve(), saveError, stderrTail = "";
  const contents = () => ({ sequence, omitted: sequence - lines.length, lines: [...lines] });
  const snapshot = () => ({ ...contents(), ...(saveError ? { warning: "The live log could not be saved to disk." } : {}) });
  function save() {
    const data = contents();
    const write = pending.then(() => writeEvalJson(path, data));
    // Keep writes ordered, but let the final flush retry a failed checkpoint.
    pending = write.then(() => { saveError = undefined; }, err => { saveError = err; });
    return write;
  }
  function append(stream, text) {
    const clean = safeLogText(text, secrets);
    const line = `${new Date().toISOString()} [${stream}] ${clean}`, size = Buffer.byteLength(line) + 1;
    if (stream === "stderr") stderrTail = (stderrTail + clean + "\n").slice(-4096);
    lines.push(line); sizes.push(size); bytes += size; sequence++;
    while (bytes > maxBytes || lines.length > maxLines) { bytes -= sizes.shift(); lines.shift(); }
    if (!timer && !saveError) timer = setTimeout(() => {
      timer = undefined;
      save();
    }, 250);
  }
  function pipe(stream) {
    let tail = "", oversized = false;
    const line = () => { if (oversized || tail) append(stream, oversized ? "[Long line omitted]" : tail); tail = ""; oversized = false; };
    return { chunk(text) {
      const parts = text.split(/[\r\n]/);
      for (let i = 0; i < parts.length; i++) {
        if (!oversized) {
          if (Buffer.byteLength(tail) + Buffer.byteLength(parts[i]) > maxLine) { oversized = true; tail = ""; }
          else tail += parts[i];
        }
        if (i < parts.length - 1) line();
      }
    }, line };
  }
  const pipes = { stdout: pipe("stdout"), stderr: pipe("stderr") };
  await save();
  return {
    attach(child) {
      for (const [stream, p] of Object.entries(pipes)) child[stream].setEncoding("utf8").on("data", p.chunk);
    },
    snapshot,
    async finish() { for (const p of Object.values(pipes)) p.line(); clearTimeout(timer); await save(); },
    diagnostic() { return stderrTail.trimEnd(); },
  };
}
