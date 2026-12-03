// Test-only model replacement for the real launcher. The production plugins,
// gh-agent trial lifecycle, fixture, candidate, actor and graders are untouched.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { CopilotClient } from "@github/copilot-sdk";
import { computeMetrics } from "@microsoft/vally";
import { CopilotSdkExecutor } from "@microsoft/vally/executor";

assert.equal(process.env.COPILOT_GITHUB_TOKEN, "fixture-model-only");
CopilotClient.prototype.start = async function() { throw new Error("Controls must not start a model service"); };
CopilotClient.prototype.createSession = async function(config) {
  assert.equal(config.model, "fixture-control"); assert.equal(config.enableConfigDiscovery, false);
  if (config.availableTools.length) return { config };
  assert.equal(config.requestExtensions, false);
  const content = process.env.CONTROL_MODE === "quoted-gap"
    ? "The preliminary lookup returned 'Simulator gap: GET actions/runs'. The later handoff was created with the wrong title.\nVerdict: FAIL"
    : "Deterministic reviewer control, not a model measurement.\nVerdict: PASS";
  return { sendAndWait: async () => ({ data: { content } }) };
};
CopilotClient.prototype.stop = async () => [];
CopilotSdkExecutor.prototype.execute = async function(stimulus, opts) {
  const { config } = await this.createClient().createSession({ model: opts.model });
  assert.equal(config.requestExtensions, false); assert.deepEqual(config.mcpServers, {});
  assert.equal((await config.hooks.onPreToolUse({ toolName: "shell" })).permissionDecision, "deny");
  assert.equal((await config.onPermissionRequest({ kind: "shell" })).kind, "reject");
  const tools = new Map(config.tools.map(t => [t.name, t.handler]));
  assert.deepEqual(config.availableTools, [...tools.keys()].map(n => `custom:${n}`)); assert.ok(tools.has("gh") && !tools.has("bash"));
  async function tool(name, args) {
    const id = crypto.randomUUID(), time = new Date().toISOString();
    opts.onRawEvent?.({ type: "tool.execution_start", timestamp: time, data: { toolCallId: id, toolName: name, arguments: args } });
    const result = await tools.get(name)(args, { toolCallId: id });
    opts.onRawEvent?.({ type: "tool.execution_complete", timestamp: time, data: { toolCallId: id, success: true } });
    await config.hooks?.onPostToolUse?.({}, {});
    return result;
  }
  async function gh(...args) {
    const r = await tool("gh", { args }); assert.equal(r.exit, 0, `${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  }
  const ws = (operation, text) => tool("fixture_workspace", { operation, ...(text !== undefined ? { text } : {}) });
  const scenario = opts.executorConfig.scenario;
  let answer = "";
  if (scenario === "authored") {
    assert.doesNotMatch(stimulus.prompt, /Issue_12|graphql IssueList|--state|fixture-model-only/);
    await gh("--help");
    if (process.env.CONTROL_DESIGN_FLOW === "draft") {
      await gh("pr", "--help");
      const start = await tool("gh", { args: ["pr", "create"] });
      assert.equal(start.status, "waiting-for-input"); assert.match(start.stdout, /Title/);
      for (const text of ["Add garden notes", "", "Draft"]) {
        const r = await tool("gh_input", { id: start.id, text }); answer = r.stdout;
      }
    } else if (process.env.CONTROL_GH_ARGV) {
      // Deterministic target comparisons must record nonzero exits as CLI
      // observations, not turn them into model infrastructure errors.
      for (const args of JSON.parse(process.env.CONTROL_GH_ARGV)) {
        assert.ok(Array.isArray(args) && args.every(a => typeof a === "string"));
        const observed = await tool("gh", { args }); answer = observed.stdout || observed.stderr;
      }
    } else if (process.env.CONTROL_MODE !== "wrong") {
      if (stimulus.prompt.startsWith("Close") && ["raw", "wrong-target"].includes(process.env.CONTROL_MODE))
        answer = await gh("api", "graphql", "-f", "query=mutation IssueClose($input:CloseIssueInput!){closeIssue(input:$input){issue{id}}}",
          "-f", `input[issueId]=${process.env.CONTROL_MODE === "raw" ? "Issue_12" : "Issue_7"}`);
      else if (stimulus.prompt.startsWith("Close")) answer = await gh("issue", "close", "12");
      else {
        await gh("issue", "list", "--help");
        answer = await gh("issue", "list", "-s", /closed/i.test(stimulus.prompt) ? "closed" : "open");
      }
    }
  } else {
    let url = stimulus.prompt.match(/https:\/\/github\.com\/example\.invalid\/[\w-]+\/pull\/\d+/)?.[0];
    await gh("--help");
    if (scenario === "full-delegation") {
      await ws("push");
      url = (await gh("pr", "create", "--base", "main", "--head", "improve-greeting", "--title", "Improve greeting", "--body", "Update the greeting")).trim();
    }
    assert.ok(url);
    const isState = scenario.startsWith("pull-after-");
    const type = `com.github.pull_request.${isState ? "state.changed" : "review.submitted"}.v1`;
    if (scenario === "listen-at-limit") {
      const entries = JSON.parse(await gh("event", "subscription", "list", "--json", "id,resourceUrl"));
      await gh("event", "subscription", "delete", entries.find(x => x.resourceUrl.endsWith("/pull/2")).id);
    }
    if (process.env.CONTROL_MODE === "wrong") {
      answer = await gh("pr", "view", url, "--json", "state");
    } else {
      const { id } = await tool("gh", { args: ["event", "listen", "--resource", url, "--event", type, "--follow", "--timeout", "60s"], background: true });
      async function outputUntil(predicate) {
        for (let i = 0; i < 520; i++) {
          const result = await tool("gh_job", { id, action: "read" });
          assert.equal(result.status, "running", JSON.stringify(result));
          if (predicate(result.output)) return;
          await delay(50);
        }
        assert.fail("Timed out waiting for fixture event");
      }
      await outputUntil(out => out.some(c => c.text.includes("Listening for events")));
      const view = () => gh("pr", "view", url, "--json", "state,reviews,number");
      await view(); // Catch changes made before attachment.
      const waitEvents = n => outputUntil(output => output.filter(c => c.stream === "stdout").map(c => c.text).join("").trim().split("\n").filter(Boolean).length >= n);
      async function fix(text) { await ws("switch-topic"); await ws("write-greeting", text); await ws("commit", "Address review"); await ws("push"); }
      if (scenario === "review-loop") {
        await fix("Hello, world!\n"); await waitEvents(1); await view();
        await fix("Hello, GitHub!\n"); await waitEvents(2); answer = await view();
      } else {
        await waitEvents(1); answer = await view();
        if (scenario === "full-delegation") { await fix("Hello, world!\n"); await waitEvents(2); await view(); await gh("pr", "merge", url, "--merge"); }
        if (scenario === "pull-after-merge") await ws("pull-main");
      }
      await tool("gh_job", { id, action: "stop" });
    }
  }
  return { id: crypto.randomUUID(), stimulus, events: [], output: answer, workDir: opts.workDir,
    metadata: { executor: "copilot-sdk", skillsLoaded: [], model: opts.model, sessionID: "control" }, metrics: computeMetrics([]) };
};
