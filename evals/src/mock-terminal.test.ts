import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { candidate, isolated, mockSetup } from "../ghmock/transport.mjs";
import { MockBackend } from "./backends/mock.js";
import { MockTerminal } from "./backends/mock-terminal.js";
import { InfrastructureError } from "./core/errors.js";

const fixture = { repository: "example.invalid/garden", colorLabels: false, responses: {
  "graphql UserCurrent": [{ body: { data: { viewer: { login: "example.invalid", organizations: { nodes: [] } } } } }],
  "graphql RepositoryCreate": [{ body: { data: { createRepository: { repository: {
    id: "Repo_garden", name: "garden", owner: { __typename: "User", login: "example.invalid" }, url: "https://github.com/example.invalid/garden",
  } } } } }],
} };
const frame = z.object({ id: z.string().uuid().optional(), status: z.literal("running").optional(), screen: z.string().optional(),
  stdout: z.string(), stderr: z.string(), exit: z.number().nullable().optional() });

async function open(t: TestContext, terminal = true) {
  const { missing } = await mockSetup(candidate);
  if (missing.length) { t.skip(missing.join(" ")); return; }
  const backend = await MockBackend.open(candidate, () => {});
  t.after(async () => { await backend.close(); await assert.rejects(realpath(backend.root), { code: "ENOENT" }); });
  assert.ok(!backend.tools.some(tool => tool.name === "gh_input"));
  if (terminal) backend.enableTerminal();
  async function tool(name: string, args: unknown, signal?: AbortSignal) {
    const handler = backend.tools.find(tool => tool.name === name)?.handler; assert.ok(handler, name);
    return frame.parse(await handler(args, { toolName: name, arguments: args, toolCallId: randomUUID(), sessionId: "offline-control", signal }));
  }
  async function prompt(value: z.infer<typeof frame>, fragment: string) {
    const deadline = Date.now() + 7000;
    while (value.id && value.status === "running" && !value.screen?.includes(fragment) && Date.now() < deadline)
      value = await tool("gh_job", { id: value.id, action: "wait" });
    assert.equal(value.status, "running", JSON.stringify(value));
    assert.ok(value.screen?.includes(fragment), `Missing ${fragment} in ${JSON.stringify(value)}`);
    return value.id!;
  }
  return { backend, tool, prompt };
}

test("native gh discovers help then carries observed decisions into one sandboxed repository mutation", { timeout: 35000 }, async t => {
  const session = await open(t); if (!session) return;
  const { backend, tool, prompt } = session;
  await backend.configure(fixture);
  let help = await tool("gh", { args: ["repo", "create", "--help"] });
  while (help.status === "running") help = await tool("gh_job", { id: help.id, action: "wait" });
  assert.equal(help.exit, 0); assert.match(help.stdout, /Create a new GitHub repository\.\r\n/); assert.equal(help.stderr, "");
  const invocation = new AbortController();
  const first = await tool("gh", { args: ["repo", "create"] }, invocation.signal);
  invocation.abort(); // The SDK ended this tool request, not the continuing CLI.
  const id = await prompt(first, "What would you like to do?");
  await assert.rejects(tool("gh", { args: ["repo", "create"] }), /still running/);
  await assert.rejects(tool("gh_input", { id, text: "two\nanswers" }));
  await assert.rejects(tool("gh_input", { id, text: "x".repeat(1025) }));
  await assert.rejects(tool("gh_input", { id, text: "{enter}{enter}" }), /at most one/);
  const description = "Literal ; $HOME {garden}";
  const decisions = [["", "Repository name"], ["garden", "Description"], [description, "Visibility"],
    ["{down}{enter}", "add a README"], ["", "add a .gitignore"], ["", "add a license"], ["", "as a private repository"],
    ["{enter}", "Clone the new repository locally?"]] as const;
  for (const [text, next] of decisions) assert.equal(await prompt(await tool("gh_input", { id, text }), next), id);
  // The actual API receipt is available before the final (clone) decision.
  const call = backend.calls[1]!;
  assert.equal(call.endedAt, undefined);
  assert.deepEqual(backend.requests.map(r => [r.name, r.callId]), [["graphql UserCurrent", call.id], ["graphql RepositoryCreate", call.id]]);
  const input = z.object({ name: z.string(), description: z.string(), visibility: z.string() }).parse(backend.requests[1]!.graphql!.variables!.input);
  assert.deepEqual(input, { name: "garden", description, visibility: "PRIVATE" });
  let final = await tool("gh_input", { id, text: "n" });
  if (final.status === "running") final = await tool("gh_job", { id, action: "wait" });
  assert.equal(final.exit, 0, final.stdout); assert.equal(final.stderr, "");
  assert.match(final.stdout, /Created repository/); assert.match(final.stdout, /\x1b\[/);
  assert.deepEqual(backend.calls.map(c => c.arguments), [["repo", "create", "--help"], ["repo", "create"]]);
  assert.equal(call.exitCode, 0); assert.equal(call.id, "gh:" + id);
  assert.equal(call.output.map(o => o.text).join(""), final.stdout);
  assert.ok(call.output.every(o => o.stream === "stdout"));
  assert.deepEqual(call.inputs!.map(i => i.text), [...decisions.map(([text]) => text), "n"]);
  assert.match(call.inputs![0]!.screen!, /What would you like to do\?/);
  assert.match(call.finalScreen!, /Clone the new repository locally\?/);
  assert.ok(call.inputs!.every((i, index, inputs) => i.at >= (inputs[index - 1]?.at ?? call.startedAt) && i.at <= call.endedAt!));
  await assert.rejects(tool("gh_input", { id, text: "" }), /finished|Unknown/);
  await backend.finishCommands();
});

test("terminal reads and waits return control, and stop and trial teardown reap unanswered jobs", { timeout: 20000 }, async t => {
  const session = await open(t); if (!session) return;
  const { backend, tool, prompt } = session;
  await backend.configure(fixture);
  async function launch() { return prompt(await tool("gh", { args: ["repo", "create"] }), "What would you like to do?"); }
  const id = await launch();
  assert.equal(await prompt(await tool("gh_job", { id, action: "read" }), "What would you like to do?"), id);
  assert.equal(await prompt(await tool("gh_job", { id, action: "wait" }), "What would you like to do?"), id);
  const stopped = await tool("gh_job", { id, action: "stop" }); assert.equal(stopped.exit, null);
  await assert.rejects(tool("gh_input", { id, text: "" }), /finished|Unknown/);
  await launch();
  await backend.finishCommands();
  assert.deepEqual(backend.calls.map(c => c.exitCode), [null, null]); assert.equal(backend.error, undefined);
});

test("guard failures withhold an intermediate terminal response and terminate the ungraded fixture", { timeout: 20000 }, async t => {
  const session = await open(t); if (!session) return;
  const { backend, tool, prompt } = session;
  const guarded = { ...fixture.responses["graphql UserCurrent"][0]!, requestSignatures: ["0".repeat(64)] };
  await assert.rejects(backend.setResponses({ "graphql UserCurrent": [guarded, guarded] }), /cannot be sequenced/);
  await backend.configure({ ...fixture, responses: { "graphql UserCurrent": [guarded] } });
  const id = await prompt(await tool("gh", { args: ["repo", "create"] }), "What would you like to do?");
  await prompt(await tool("gh_input", { id, text: "" }), "Repository name");
  await assert.rejects(tool("gh_input", { id, text: "garden" }), /request signature/);
  await assert.rejects(backend.finishCommands(), InfrastructureError);
  assert.equal(backend.requests[0]?.callId, "gh:" + id);
});

test("PTY mode keeps service files and credentials isolated without changing pipe argument or stream handling", async t => {
  const pipe = await open(t, false); if (!pipe) return;
  const terminal = await open(t); if (!terminal) return;
  const bad = { args: ["repo", "create", "--not-a-flag"] };
  await Promise.all([pipe.backend.configure(fixture), terminal.backend.configure(fixture)]);
  const piped = await pipe.tool("gh", bad), tty = await terminal.tool("gh", bad);
  assert.notEqual(piped.exit, 0); assert.equal(tty.exit, piped.exit);
  assert.equal(piped.stdout, ""); assert.match(piped.stderr, /unknown flag/);
  assert.equal(tty.stderr, ""); assert.match(tty.stdout, /unknown flag/);
  const auth = await terminal.tool("gh", { args: ["auth", "token", "--hostname", "github.com"] });
  assert.ok(auth.exit === 0 && stripVTControlCharacters(auth.stdout).trim() === "ghmock-synthetic-only", "candidate must see only its synthetic credential");
  const hidden = join(terminal.backend.root, "fixture/private-input");
  await writeFile(hidden, "private fixture marker", { mode: 0o600 });
  const denied = await terminal.tool("gh", { args: ["api", "user", "--input", hidden] });
  assert.notEqual(denied.exit, 0); assert.match(denied.stdout, /not permitted|permission denied|no such file/i);
  assert.doesNotMatch(denied.stdout, /private fixture marker/); assert.deepEqual(terminal.backend.requests, []);
  if (process.platform === "darwin") {
    // Test the PTY's actual OS policy, not just gh's configured HTTP routing.
    let connections = 0;
    const server = createServer(socket => { connections++; socket.end("unrelated listener\n"); });
    await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
    try {
      const address = server.address(); assert.ok(address && typeof address !== "string");
      const box = await isolated("/usr/bin/nc", join(terminal.backend.root, "candidate"), terminal.backend.socket);
      const exit = await new MockTerminal().run(box, ["-d", "-n", "-w", "1", "127.0.0.1", String(address.port)], AbortSignal.timeout(4000), () => {});
      assert.equal(exit, 1); assert.equal(connections, 0);
    } finally { await new Promise<void>(ok => server.close(() => ok())); }
  }
});
