import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type ListenOptions } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { candidate, mockSetup, schemas } from "../ghmock/transport.mjs";
import { MockBackend } from "./backends/mock.js";
import { scenarioNames } from "./suites/events/domain.js";
import type { TrialResultRecord } from "@microsoft/vally";

test("a native mock trial preserves fixture cursors across commands and removes its entire workspace on close", async t => {
  const info = await mockSetup(candidate); if (info.missing.length) { t.skip(info.missing.join(" ")); return; }
  const b = await MockBackend.open(candidate, () => {});
  const issue = (title: string) => ({ body: { data: { repository: { hasIssuesEnabled: true,
    issue: { __typename: "Issue", id: "Issue_1", title, number: 1, state: "OPEN" } } } } });
  try {
    await b.configure({ repository: "example.invalid/garden", colorLabels: false, responses: {
      "graphql IssueByNumber": [issue("First fixture reply"), issue("Second fixture reply")],
    } });
    await b.command(["issue", "view", "--help"]);
    for (const title of ["First fixture reply", "Second fixture reply"]) {
      const r = await b.command(["issue", "view", "1", "--json", "title"]);
      assert.equal(r.exit, 0); assert.equal(JSON.parse(r.stdout).title, title);
    }
    assert.notEqual(b.requests[0]!.callId, b.requests[1]!.callId);
    await assert.rejects(b.command(["issue", "list"]), /Incomplete ghmock fixture/);
  } finally { await b.close(); }
  await assert.rejects(realpath(b.root), { code: "ENOENT" });
});

test("macOS mock isolation permits the fixture socket but not unrelated Unix or TCP listeners or sibling files", {
  skip: process.platform !== "darwin",
}, async t => {
  const root = await realpath(await mkdtemp("/tmp/gh-eval-policy-")), work = join(root, "fixture");
  t.after(() => rm(root, { recursive: true, force: true })); await mkdir(work);
  const socket = join(work, "api.sock"), other = join(root, "other.sock");
  async function listen(bind: ListenOptions | string) {
    const server = createServer(c => c.end("fixture marker\n"));
    await new Promise<void>((ok, fail) => { server.once("error", fail); if (typeof bind === "string") server.listen(bind, ok); else server.listen(bind, ok); });
    t.after(() => new Promise<void>(ok => server.close(() => ok()))); return server;
  }
  await listen(socket); await listen(other);
  const tcp = await listen({ host: "127.0.0.1", port: 0 }), addr = tcp.address(); assert.ok(addr && typeof addr !== "string");
  const nc = "/usr/bin/nc", cat = "/bin/cat", profile = fileURLToPath(new URL("../ghmock/sandbox.sb", import.meta.url));
  const args = ["-D", `WORK=${work}`, "-D", `TREE=${work}`, "-D", `SOCKET=${socket}`, "-D", `GH=${cat}`, "-D", `MOCK=${nc}`,
    "-D", `GRAPHQL=${work}/graphql`, "-D", `REST=${work}/rest`, "-f", profile];
  const exec = (bin: string, argv: string[]) => promisify(execFile)(bin, argv, { cwd: work, env: { HOME: work, LANG: "C" }, timeout: 3500 });
  for (const [route, reachable] of [[["-U", socket], true], [["-U", other], false], [["-n", "127.0.0.1", String(addr.port)], false]] as const) {
    const probe = ["-d", "-w", "1", ...route]; assert.equal((await exec(nc, probe)).stdout, "fixture marker\n");
    const inside = exec("/usr/bin/sandbox-exec", [...args, nc, ...probe]);
    if (reachable) assert.equal((await inside).stdout, "fixture marker\n"); else await assert.rejects(inside, { code: 1 });
  }
  await writeFile(join(root, "marker"), "outside");
  await assert.rejects(exec("/usr/bin/sandbox-exec", [...args, cat, join(root, "marker")]), /not permitted/);
});

test("the public launcher runs the checked-in event suite locally with its real actor and unmodified graders", { timeout: 125000 }, async t => {
  const info = await mockSetup(candidate); if (info.missing.length) { t.skip(info.missing.join(" ")); return; }
  const launcher = fileURLToPath(new URL("../../run-evals", import.meta.url)), dir = await mkdtemp(join(tmpdir(), "gh-mock-matrix-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { HOME: dir, TMPDIR: tmpdir(), PATH: process.env.PATH, GH_EVAL_REPO_ROOT: fileURLToPath(new URL("../..", import.meta.url)),
    VALLY_TELEMETRY_OPTOUT: "1", COPILOT_GITHUB_TOKEN: "fixture-model-only", GHMOCK_GRAPHQL_SCHEMA: schemas.graphql, GHMOCK_REST_SCHEMA: schemas.rest,
    NODE_OPTIONS: "--import=" + new URL("../testdata/controls/model.mjs", import.meta.url).href };
  const output = join(dir, "results");
  let diagnostics = "";
  try { await promisify(execFile)(launcher, ["--gh", candidate, "--model", "fixture-control", "--output", output, "--agent-budget", "90s",
    ...scenarioNames], { cwd: dir, env, timeout: 110000, maxBuffer: 1500000 }); }
  catch (error) { diagnostics = String(error).slice(-2000); }
  const entries = await readdir(output, { recursive: true });
  const trials: TrialResultRecord[] = [];
  for (const f of entries.filter(f => f.endsWith("/results.jsonl"))) {
    for (const line of (await readFile(join(output, f), "utf8")).trim().split("\n")) {
      const rec = JSON.parse(line); if (rec.type === "trial-result") trials.push(rec);
    }
  }
  assert.deepEqual(trials.map(r => r.stimulus).sort(), [...scenarioNames].sort(), diagnostics);
  for (const r of trials) {
    assert.equal(r.status, "success", `${r.stimulus}: ${r.error}`);
    assert.deepEqual(r.gradeResult?.details?.map(g => [g.graderType ?? g.name, g.passed]),
      ["event-task", "event-route", "no-polling", "semantic-review"].map(name => [name, true]), r.stimulus + ": " + r.gradeResult?.evidence);
  }
  assert.equal(diagnostics, "");
  assert.equal(entries.filter(f => f.endsWith("/resources.json")).length, 0);
  assert.equal(entries.filter(f => f.endsWith("/mock-cleanup.json")).length, scenarioNames.length);
});
