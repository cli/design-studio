import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { candidate, mockSetup } from "../../../../evals/ghmock/transport.mjs";
import { harnessFeature } from "../eval-suites.mjs";
import { checkScenarioFixture } from "../fixture-check.mjs";
import { defaultRepository, exampleFixture } from "../mock-fixture.mjs";
import { newDesign } from "../model.mjs";

const backendURL = new URL("../../../../evals/dist/backends/mock.js", import.meta.url);
const ready = { skip: !existsSync(backendURL) ? "Build the eval package first." : (await mockSetup()).missing.join(" ") || false, timeout: 90000 };
const frame = send => ({ send, exit: 0 });
const scenario = (send, extra) => ({ steps: [frame(send)], ...extra });
const check = s => checkScenarioFixture({}, s);
const getSearch = (fixture, state) => fixture.responses["GET /search/issues"][0].body.items.filter(i => i.state === state).map(i => i.number);

async function useFixture(fixture, run) {
  const { MockBackend } = await import(backendURL);
  const b = await MockBackend.open(candidate, () => {});
  try { await b.configure(fixture); return await run(b); } finally { await b.close(); }
}

test("prepare and enforce the actual list and search requests for open and closed issues", ready, async () => {
  const design = newDesign("Disposable", "issue-list");
  for (const [s, state, numbers] of [[design.scenarios[0], "open", [12, 7]], [design.scenarios[2], "closed", []]]) {
    const r = await checkScenarioFixture(design, s);
    assert.equal(r.status, "ready", r.message);
    const search = r.probes.find(p => p.args.join(" ") === `search issues --state ${state} --limit 100 --json repository,number,title,state,url`);
    assert.deepEqual(search.requests.map(r => [r.name, r.matched]), [["graphql SearchType_enumValues", true], ["GET /search/issues", true]]);
    assert.deepEqual(search.requests[1].states, [state.toUpperCase()]);
    assert.equal(search.requests[1].repository, "fixture-wide");
    const scoped = r.probes.find(p => p.args.includes("--repo"));
    assert.deepEqual(scoped.requests.at(-1).repository, defaultRepository);
    const spec = harnessFeature(design, s, { preparedFixture: r.fixture });
    assert.deepEqual(spec.steps[0].request, s.mockFixture.expectRequests[0]);
    await useFixture(spec.fixture, async b => {
      const out = await b.command(search.args);
      assert.equal(out.exit, 0);
      assert.deepEqual(JSON.parse(out.stdout).map(i => i.number), numbers);
      const wrong = [...search.args];
      wrong[3] = state === "open" ? "closed" : "open";
      await assert.rejects(b.command(wrong), /request signature does not match the verified fixture/);
      await assert.rejects(b.finishCommands(), /request signature/, "a wrong filter must invalidate the trial, not produce a score");
    });
    await useFixture(spec.fixture, async b => {
      await assert.rejects(b.command(["issue", "list", "--state", state === "open" ? "closed" : "open"]), /request signature/);
    });
  }
});

test("use the independent issue world, never the storyboard, and distinguish an absent proposal from missing fixture data", ready, async () => {
  const design = newDesign("Shared", "handoff");
  const shared = await checkScenarioFixture(design, design.scenarios[0]);
  assert.equal(shared.status, "ready", shared.message);
  assert.equal(shared.probes[0].exit, 0);
  assert.deepEqual(shared.fixture.responses, {});
  const s = scenario("gh issue fixture-readiness-proposal --state open", { behavior: "issue-count", issues: [
    { number: 31, title: "Independent row", state: "open" }, { number: 22, title: "Not returned", state: "closed" }],
  task: "9999 is the answer", mockFixture: { repository: "example.invalid/plot", colorLabels: true, responses: {} } });
  Object.assign(s.steps[0], { elements: [{ pipe: "9999\n", tty: "9999\n" }] });
  const r = await check(s);
  assert.equal(r.status, "ready", r.message);
  assert.ok(r.probes[0].unimplemented);
  assert.equal(r.fixture.colorLabels, true);
  assert.equal(r.fixture.repository, "example.invalid/plot");
  assert.deepEqual(getSearch(r.fixture, "open"), [31]);
  assert.doesNotMatch(JSON.stringify(r.fixture), /9999/);
  assert.deepEqual(s.mockFixture.responses, {}, "checking must not edit a saved design");
});

test("saved facts override the scenario world for companion searches, without replacing the saved fixture", ready, async () => {
  const fixture = exampleFixture("gh issue list --state open", true);
  fixture.responses["graphql IssueList"][0].body.data.repository.issues.nodes[0].title = "Authored override";
  const before = structuredClone(fixture);
  const r = await check(scenario("gh issue list --state open", { mockFixture: fixture, issues: [] }));
  assert.equal(r.status, "ready", r.message);
  assert.deepEqual(r.fixture.expectRequests, before.expectRequests);
  assert.deepEqual(r.fixture.responses["graphql IssueList"][0].body, before.responses["graphql IssueList"][0].body);
  assert.equal(r.fixture.responses["GET /search/issues"][0].body.items[0].title, "Authored override");
  assert.deepEqual(fixture, before);
  const wrong = await check(scenario("gh issue list --state closed", { mockFixture: fixture }));
  assert.equal(wrong.status, "needs-fixture"); assert.match(wrong.message, /contradicts this state/);
});

test("report missing, incomplete and conflicting actual requests before a model is needed", ready, async () => {
  const view = await check(scenario("gh issue view 12 --json title"));
  assert.equal(view.status, "needs-fixture"); assert.equal(view.fixture, null);
  assert.deepEqual(view.probes[0].requests, [{ name: "graphql IssueByNumber", matched: false, status: 200 }]);
  const label = await check(scenario("gh search issues --label bug --json number"));
  assert.equal(label.status, "needs-fixture"); assert.match(label.message, /GET \/search\/issues/);
  const badSaved = await check(scenario("gh issue view 12 --json title", {
    mockFixture: { repository: defaultRepository, colorLabels: false,
      responses: { "graphql IssueByNumber": [{ body: { data: { repository: { issue: {} } } } }] } },
  }));
  assert.equal(badSaved.status, "needs-fixture"); assert.match(badSaved.message, /IssueByNumber.*schema/);
  const conflict = await check({ steps: ["open", "closed"].map(state => frame(`gh issue list --state ${state}`)) });
  assert.equal(conflict.status, "needs-fixture"); assert.match(conflict.message, /Different filters.*IssueList/);
});

test("prepare a complete native PTY interaction and fail closed on missing interactive API data", ready, async () => {
  const answers = ["", "new-garden", "Opaque fixture description", "{down}{enter}", "", "", "", "{enter}", "n"];
  const steps = ["gh repo create", ...answers].map((send, i) => ({ send, exit: i === answers.length ? 0 : null }));
  const r = await check({ steps });
  assert.equal(r.status, "ready", r.message); assert.match(r.message, /canned acknowledgement/);
  assert.equal(r.probes.length, 1);
  const [probe] = r.probes;
  assert.equal(probe.transport, "pty"); assert.equal(probe.exit, 0); assert.equal(probe.inputsSent, answers.length);
  assert.deepEqual(probe.requests.map(r => [r.name, r.matched]), [["graphql UserCurrent", true], ["graphql RepositoryCreate", true]]);
  assert.equal(probe.requests.at(-1).visibility, "PRIVATE");
  assert.equal(probe.requests.at(-1).repository, "example.invalid/new-garden");
  assert.deepEqual(r.fixture.responses["graphql RepositoryCreate"][0].requestSignatures, [probe.requests.at(-1).signature]);
  assert.doesNotMatch(JSON.stringify(r), /Opaque fixture description/);

  const interactive = await check({ steps: [{ send: "gh pr create", exit: null }, frame("Some answer")] });
  assert.equal(interactive.status, "needs-fixture"); assert.match(interactive.message, /graphql RepositoryInfo/);
  assert.equal(interactive.probes[0].transport, "pty");
  assert.deepEqual(interactive.probes[0].requests.map(r => [r.name, r.matched]), [["graphql RepositoryInfo", false]]);
});

test("do not run shell syntax or reveal rejected fixture or input secrets", async () => {
  const secret = "ghp_" + "Z".repeat(32);
  for (const s of [scenario("gh issue list | anything"), scenario(`gh issue list --repo ${secret}`),
    scenario("gh issue list", { issues: [{ number: 7, state: "open", title: secret }] }),
    scenario("gh issue list", { mockFixture: { repository: defaultRepository, colorLabels: false,
      responses: { "GET /user": [{ body: secret }] } } })]) {
    const r = await check(s);
    assert.equal(r.status, "needs-fixture"); assert.equal(r.fixture, null);
    assert.deepEqual(r.probes, []); assert.ok(!JSON.stringify(r).includes(secret));
  }
});
