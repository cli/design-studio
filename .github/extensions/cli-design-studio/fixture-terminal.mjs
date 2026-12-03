import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

// Use the very same gh/gh_input tools as the implementation agent. Never
// return screen text or answers to the UI: either can echo fixture input.
export async function probeTerminal(backend, args, answers, signal, evidence) {
  const tool = async (name, input) => {
    signal.throwIfAborted();
    return backend.tools.find(t => t.name === name).handler(input, {
      sessionId: "studio-fixture-check", toolName: name, arguments: input, toolCallId: randomUUID(), signal,
    });
  };
  const wait = turn => tool("gh_job", { id: turn.id, action: "wait" });
  evidence.inputsPlanned = answers.length;
  evidence.inputsSent = 0;
  let turn = await tool("gh", { args });
  const job = turn.id;
  for (const answer of answers) {
    // The bridge may return control even for a silent process. Don't write an
    // answer just because its PID exists; look for a freshly rendered gh prompt.
    for (let i = 0; i < 2 && turn.status === "running" && !promptShown(turn); i++) turn = await wait(turn);
    if (turn.status !== "running") {
      if (/unable to find git|not a git repository/i.test(turn.stdout))
        return { ...turn, gap: "The real command needs a Git executable or checkout before it can prompt; the API fixture alone is insufficient." };
      return { ...turn, endedEarly: true };
    }
    if (turn.id !== job || !promptShown(turn)) return { gap: "No new CLI prompt was observed; no answer was sent to the waiting process." };
    try { turn = await tool("gh_input", { id: job, text: answer }); }
    finally { evidence.inputsSent = backend.calls.find(c => c.id === `gh:${job}`)?.inputs?.length ?? 0; }
  }
  for (let i = 0; i < 2 && turn.status === "running"; i++) turn = await wait(turn);
  if (turn.status === "running") return { gap: "The real command is still waiting after the authored inputs; the interaction is not verified." };
  return turn;
}

function promptShown(turn) {
  return typeof turn.screen === "string" && turn.screen.trim() && typeof turn.stdout === "string" &&
    /(?:^|[\r\n])\s*\?\s+\S/.test(stripVTControlCharacters(turn.stdout));
}
