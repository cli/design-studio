import { isDeepStrictEqual } from "node:util";
import { candidate } from "../../../evals/ghmock/transport.mjs";
import { requestSignature } from "../../../evals/ghmock/request-signature.mjs";
import { checkSyntheticData, defaultRepository, issueListReplies, seedIssues, starterRequest, validateFixture } from "./mock-fixture.mjs";
import { probeTerminal } from "./fixture-terminal.mjs";
import { operationFrames, routeFor } from "./scenario-surface.mjs";
import { harnessFeature } from "./eval-suites.mjs";

const list = "graphql IssueList", capabilities = "graphql SearchType_enumValues", search = "GET /search/issues";
const viewer = "graphql UserCurrent", createRepo = "graphql RepositoryCreate";
const known = new Set([list, capabilities, search, viewer, createRepo]);
const timestamp = "2026-01-01T00:00:00Z";
const searchArgs = state => ["search", "issues", "--state", state, "--limit", "100", "--json", "repository,number,title,state,url"];
const listArgs = state => ["issue", "list", "--state", state, "--limit", "100", "--json", "number,title,state,url"];
const blankFixture = () => ({ repository: defaultRepository, colorLabels: false, responses: {} });

class FixtureGap extends Error {}
function requireData(ok, message) { if (!ok) throw new FixtureGap(message); }

function issueFacts(issues, repository) {
  if (issues === undefined) return seedIssues(repository);
  const seen = new Set();
  requireData(Array.isArray(issues) && issues.length <= 100, "Supply at most 100 synthetic issue records.");
  try { checkSyntheticData(issues); } catch { throw new FixtureGap("Use only bounded, credential-free synthetic issue records."); }
  return issues.map(i => {
    requireData(i && Number.isSafeInteger(i.number) && i.number > 0 && !seen.has(i.number) &&
      typeof i.title === "string" && i.title.trim() && i.title.length <= 256 && ["open", "closed"].includes(i.state),
    "Use unique positive issue numbers, titles and open or closed states.");
    seen.add(i.number);
    return { number: i.number, title: i.title, state: i.state.toUpperCase(), stateReason: null, updatedAt: timestamp,
      url: `https://github.com/${repository}/issues/${i.number}`, labels: { totalCount: 0, nodes: [] } };
  });
}

function searchRow(repository, i, labelIds) {
  const api = `https://api.github.com/repos/${repository}`, url = `${api}/issues/${i.number}`;
  const labels = (i.labels?.nodes ?? []).map(l => {
    if (!labelIds.has(l.name)) labelIds.set(l.name, labelIds.size + 1);
    const id = labelIds.get(l.name);
    return { id, node_id: l.id ?? `Label_${id}`, url: `${api}/labels/${encodeURIComponent(l.name)}`,
      name: l.name, color: l.color, description: l.description ?? null, default: false };
  });
  return { number: i.number, title: i.title, state: i.state.toLowerCase(), id: i.number, node_id: `Issue_${i.number}`,
    url, html_url: `https://github.com/${repository}/issues/${i.number}`, repository_url: api,
    comments_url: `${url}/comments`, events_url: `${url}/events`, labels_url: `${url}/labels{/name}`,
    user: null, assignee: null, milestone: null, labels, comments: 0, locked: false, score: 1, author_association: "NONE",
    created_at: i.createdAt ?? timestamp, updated_at: i.updatedAt ?? timestamp, closed_at: i.state === "CLOSED" ? i.updatedAt ?? timestamp : null };
}

// Independently recognize the request, not just ghmock's operation name. In
// particular, no unknown search qualifier becomes a plausible empty result.
function recognizedRequest(r, repository) {
  if (r.host !== "api.github.com") return;
  if (r.method === "POST" && r.path === "/graphql" && r.name === createRepo && r.graphql?.kind === "mutation") {
    const input = r.graphql.variables?.input;
    if (typeof input?.name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(input.name) && !looksSecret.test(input.name) &&
      ["PRIVATE", "PUBLIC"].includes(input.visibility) &&
      Object.keys(input).every(k => ["name", "visibility", "description", "hasIssuesEnabled", "hasWikiEnabled"].includes(k)))
      return { name: createRepo, repository: `${repository.split("/")[0]}/${input.name}`, visibility: input.visibility };
    return;
  }
  if (r.method === "POST" && r.path === "/graphql" && r.graphql?.kind === "query") {
    if (r.name === viewer && !Object.keys(r.graphql.variables ?? {}).length) return { name: viewer };
    if (r.name === capabilities && r.graphql.operation === "SearchType_enumValues")
      return { name: capabilities };
    if (r.name !== list || r.graphql.operation !== "IssueList") return;
    const v = r.graphql.variables;
    if (!v || `${v.owner}/${v.repo}` !== repository || !Array.isArray(v.states) || !v.states.length ||
      v.states.some(s => s !== "OPEN" && s !== "CLOSED") || !Number.isInteger(v.limit) || v.limit < 1 || v.limit > 100 ||
      Object.entries(v).some(([k, val]) => val != null && !["owner", "repo", "states", "limit"].includes(k))) return;
    return { name: list, states: v.states, repository, limit: v.limit };
  }
  if (r.method !== "GET" || r.name !== search || r.path !== "/search/issues" || r.body) return;
  const p = new URLSearchParams(r.raw_query), terms = (p.get("q") || "").split(" ");
  const state = terms.find(t => /^state:(open|closed)$/.test(t))?.slice(6), scoped = terms.includes(`repo:${repository}`);
  if (!state || !terms.includes("type:issue") || terms.length !== (scoped ? 3 : 2) ||
    terms.some(t => ![`state:${state}`, "type:issue", `repo:${repository}`].includes(t)) ||
    p.get("page") !== "1" || !/^[1-9]\d{0,2}$/.test(p.get("per_page")) || Number(p.get("per_page")) > 100 ||
    p.has("advanced_search") && p.get("advanced_search") !== "true" ||
    [...p.keys()].some(k => !["q", "page", "per_page", "advanced_search"].includes(k) || p.getAll(k).length !== 1)) return;
  return { name: search, states: [state.toUpperCase()], repository: scoped ? repository : "fixture-wide", page: 1, limit: Number(p.get("per_page")) };
}

function singlePage(replies, key) {
  requireData(replies.length === 1 && (replies[0].status ?? 200) === 200,
    `The saved ${key} is not a single successful page. Supply its companion reply explicitly.`);
  return replies[0].body;
}

function verifySavedPage(replies, scope, repository) {
  const [reply] = replies;
  if (!scope.states || (reply.status ?? 200) !== 200 || reply.body?.errors?.length) return;
  const items = scope.name === list ? reply.body?.data?.repository?.issues?.nodes : reply.body?.items;
  if (!Array.isArray(items)) return; // The backend checks the requested response schema.
  const url = `https://github.com/${repository}/issues/`;
  requireData(items.length <= scope.limit && items.every(i =>
    (!i?.state || scope.states.includes(i.state.toUpperCase())) && (scope.name === list ?
      !i?.url || i.url.startsWith(url) : !i?.pull_request && (scope.repository === "fixture-wide" ||
        i?.repository_url === `https://api.github.com/repos/${repository}`))),
  `The saved ${scope.name} reply contradicts this state, repository or page size. Its values were not replaced.`);
}

// A saved page takes precedence over starter data for that same scope. Do not
// replace missing facts in an authored page with unrelated starter issues.
function savedNodes(replies, key, scope, repository) {
  const problem = `The saved ${key} is not a complete issue page for this filter. Supply the companion reply or complete the saved issue facts.`;
  const body = singlePage(replies, key);
  let nodes;
  if (key === list) {
    const repo = body?.data?.repository, page = repo?.issues;
    requireData(!body?.errors?.length && repo?.hasIssuesEnabled === true && Array.isArray(page?.nodes) &&
      page.totalCount === page.nodes.length && page.pageInfo?.hasNextPage === false, problem);
    nodes = page.nodes;
  } else {
    requireData(Array.isArray(body?.items) && body.total_count === body.items.length && body.incomplete_results === false &&
      body.items.every(i => i?.repository_url === `https://api.github.com/repos/${repository}`), problem);
    nodes = body.items.map(i => ({ number: i?.number, title: i?.title, state: i?.state?.toUpperCase(), url: i?.html_url,
      updatedAt: i?.updated_at, stateReason: i?.state_reason ?? null, labels: { totalCount: i?.labels?.length ?? 0,
        nodes: (i?.labels ?? []).map(l => ({ id: l.node_id, name: l.name, color: l.color, description: l.description ?? null })) } }));
  }
  requireData(nodes.every(i => i && Number.isSafeInteger(i.number) && i.number > 0 && typeof i.title === "string" &&
    scope.states.includes(i.state) && (!i.url || i.url === `https://github.com/${repository}/issues/${i.number}`)), problem);
  return nodes;
}

function repliesFor(scope, facts, fixture, saved, witnessed) {
  if (scope.name === capabilities) return [{ body: { data: { SearchType: { enumValues: [{ name: "ISSUE" }, { name: "ISSUE_ADVANCED" }] } } } }];
  const [login] = fixture.repository.split("/");
  if (scope.name === viewer) return [{ body: { data: { viewer: { id: "User_fixture", login, organizations: { nodes: [] } } } } }];
  if (scope.name === createRepo) {
    const [, name] = scope.repository.split("/");
    return [{ body: { data: { createRepository: { repository: {
      id: `Repo_${name}`, name, owner: { __typename: "User", login }, url: `https://github.com/${scope.repository}`,
    } } } } }];
  }
  const peer = scope.name === list ? search : list;
  let rows = facts.filter(i => scope.states.includes(i.state));
  if (Object.hasOwn(saved, peer)) {
    requireData(witnessed.get(peer)?.some(s => isDeepStrictEqual(s.states, scope.states)),
      `The saved ${peer} has not been verified for this filter; cannot infer ${scope.name}.`);
    rows = savedNodes(saved[peer], peer, scope, fixture.repository);
  }
  requireData(rows.length <= scope.limit, `This ${scope.name} would require pagination. Supply a fixture for the requested page.`);
  const labelIds = new Map();
  return scope.name === list ? issueListReplies(rows) : [{ body: { total_count: rows.length, incomplete_results: false,
    search_type: "lexical", items: rows.map(i => searchRow(fixture.repository, i, labelIds)) } }];
}

const fieldName = /^[a-zA-Z][a-zA-Z0-9]{0,32}(?:,[a-zA-Z][a-zA-Z0-9]{0,32}){0,23}$/;
const routeWord = /^[a-z][a-z0-9-]{0,39}$/;
const looksSecret = /\b(?:gh[pousr]_|github_pat_|-----BEGIN)/i;
function classify(args, repository) {
  const route = routeFor(args);
  if (args.length === 1 && ["--help", "--version"].includes(args[0])) return { args };
  requireData(route.length > 0 && route.every(a => routeWord.test(a) && !looksSecret.test(a)), "Use a bounded literal gh command to check this fixture.");
  if (args.at(-1) === "--help" && args.slice(0, -1).length <= 3 && args.slice(0, -1).every(a => routeWord.test(a) && !looksSecret.test(a)))
    return { args };
  const name = route.join(" "), input = args.slice(route.length);
  // Unknown commands are checked through --help, never by executing their arbitrary arguments.
  if (!["issue list", "issue count", "search issues", "repo view", "issue view", "issue close"].includes(name))
    return { args: [...route, "--help"], availability: true };
  if (["issue view", "issue close"].includes(name))
    requireData(/^[1-9]\d{0,8}$/.test(input.shift() ?? ""), "Use a literal issue number for this reference probe.");
  let state = name === "search issues" ? undefined : "open", qualified = false;
  const seen = new Set();
  for (let i = 0; i < input.length; i++) {
    const [option, inline, ...extra] = input[i].split("=");
    const key = ({ "-R": "--repo", "-s": "--state", "-L": "--limit" })[option] ?? option;
    const value = inline ?? input[++i];
    requireData(!extra.length && !seen.has(key) && typeof value === "string" && !looksSecret.test(value) && (
      key === "--repo" && value === repository ||
      key === "--json" && fieldName.test(value) && name !== "issue close" ||
      key === "--label" && ["issue list", "search issues"].includes(name) && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value) ||
      key === "--limit" && ["issue list", "search issues"].includes(name) && /^[1-9]\d{0,2}$/.test(value) && +value <= 100 ||
      key === "--state" && ["issue list", "issue count", "search issues"].includes(name) &&
        (["open", "closed"].includes(value) || name !== "search issues" && value === "all")
    ), "Unsupported argument or filter in the reference probe. Use state, a bounded limit, JSON fields, or this synthetic repository.");
    if (key === "--state") state = value;
    if (key === "--label") qualified = true;
    seen.add(key);
  }
  if (name === "search issues") requireData(state || qualified, "The search probe needs an explicit open or closed state.");
  return { args, ...(name === "issue count" ? { proposed: true } : {}),
    ...(!qualified && ["issue list", "issue count", "search issues"].includes(name) ? { state, primary: name === "search issues" ? search : list } : {}) };
}

function probePlan(scenario, fixture) {
  let groups;
  try { groups = operationFrames(scenario); } catch { throw new FixtureGap("Use literal gh commands without shell operators and finish each operation with an exit code."); }
  requireData(groups.length > 0 && groups.length <= 8, "Fixture readiness supports up to eight reference operations at a time.");
  const feature = groups.map(({ args, frames }) => {
    requireData(Number.isInteger(frames.at(-1)?.exit), "Give the final frame a numeric exit code.");
    const p = classify(args, fixture.repository);
    if (frames.length > 1) {
      const inputs = frames.slice(1).map(f => f.send);
      requireData(inputs.length <= 16 && inputs.every(v => typeof v === "string" && v.length <= 1024 && !/[\x00-\x1f\x7f-\x9f]/u.test(v)),
        "A terminal fixture check supports up to 16 single-line answers of at most 1024 characters.");
      try { checkSyntheticData(inputs); } catch { throw new FixtureGap("Use only credential-free synthetic terminal inputs."); }
      if (["repo create", "pr create", "issue create"].includes(args.join(" ")) || !p.availability)
        return { ...p, args, role: "feature", availability: false, inputs };
      return { args: [...routeFor(args), "--help"], role: "availability", availability: true, interactive: true };
    }
    if (p.availability && ["issue-count", "issue-list"].includes(scenario.behavior)) {
      // We never run the proposed argv. Its declared issue behavior still has
      // a safe, useful discovery alternative on the current implementation.
      const stateFlag = args.findIndex(a => a === "--state" || a === "-s" || a.startsWith("--state="));
      const state = stateFlag < 0 ? "open" : args[stateFlag].split("=")[1] ?? args[stateFlag + 1];
      if (["open", "closed"].includes(state)) Object.assign(p, { primary: list, state });
    }
    return { ...p, role: p.availability ? "availability" : "feature" };
  });
  const before = [], after = [], seen = new Set(feature.map(p => JSON.stringify(p.args)));
  function add(where, args) {
    const key = JSON.stringify(args);
    if (!seen.has(key)) { seen.add(key); where.push({ args, role: "discovery" }); }
  }
  for (const p of feature.filter(p => p.primary && p.state !== "all")) {
    const discovery = searchArgs(p.state);
    if (p.primary === list && fixture.responses[search] && !fixture.responses[list]) add(before, discovery);
    if (p.primary === search && fixture.responses[list] && !fixture.responses[search]) add(before, listArgs(p.state));
    add(after, ["issue", "list", "--state", p.state]);
    add(after, ["issue", "list", "--state", p.state, "--json", "number"]);
    add(after, listArgs(p.state));
    add(after, discovery);
    add(after, [...discovery, "--repo", fixture.repository]);
    const defaultPage = ["search", "issues", "--state", p.state, "--json", "number"];
    add(after, defaultPage);
    add(after, [...defaultPage, "--repo", fixture.repository]);
  }
  const plan = [...before, ...feature, ...after];
  requireData(plan.length <= 16, "This scenario exceeds the 16-probe fixture readiness limit.");
  return plan;
}

function requestName(r) {
  return typeof r.name === "string" && !looksSecret.test(r.name) && (
    /^graphql [A-Za-z_]\w{0,79}$/.test(r.name) || /^(GET|HEAD|POST|DELETE|PUT|PATCH) \/[A-Za-z0-9./_-]{1,140}$/.test(r.name)
  ) ? r.name : "unrecognized API request";
}

function unimplemented(out, args) {
  const route = routeFor(args);
  if (out.exit !== 0 && /unknown (?:command|help topic)\b/i.test(out.stderr)) return true;
  // Cobra can print the parent's help (even with exit 0) for an unknown child.
  const usage = /^\s*USAGE\n\s+gh ([^\n]+)/m.exec(out.stdout + out.stderr)?.[1];
  return route.length > 1 && usage?.startsWith(`${route.slice(0, -1).join(" ")} <command>`);
}

// Replaying the whole plan on a fresh service preserves saved fixture cursors
// and doesn't mistake the failed attempt's cache or cursor for trial state.
async function exercise(Backend, plan, fixture, saved, facts, generated, probes, deadline) {
  const backend = await Backend.open(candidate, () => {});
  const signatures = new Map(), witnessed = new Map();
  try {
    const terminal = plan.some(p => p.inputs?.length);
    if (terminal) {
      requireData(typeof backend.enableTerminal === "function", "Rebuild the local eval package before checking terminal interactions.");
      backend.enableTerminal();
    }
    await backend.configure(fixture);
    for (const p of plan) {
      const { args, role } = p, row = { role, args, transport: terminal ? "pty" : "pipe", requests: [] };
      probes.push(row);
      const start = backend.requests.length;
      const timeout = Math.min(terminal ? 20000 : 8000, deadline - Date.now());
      requireData(timeout > 0, "The sandboxed fixture check timed out.");
      let out, failed = false;
      try {
        const signal = AbortSignal.timeout(timeout);
        out = terminal ? await probeTerminal(backend, args, p.inputs ?? [], signal, row) : await backend.command(args, signal);
      } catch { failed = true; }
      for (const r of backend.requests.slice(start)) {
        const name = requestName(r), scope = recognizedRequest(r, fixture.repository);
        const evidence = { ...(scope ?? { name }), matched: r.matched, status: r.status };
        row.requests.push(evidence);
        requireData(!r.blocked && !r.query_problems?.length && !r.off_schema, `The ${name} request was blocked or failed schema validation.`);
        if (!r.matched) {
          requireData(scope && !Object.hasOwn(fixture.responses, name), `No verified fixture reply for ${name}.`);
          fixture.responses[name] = repliesFor(scope, facts, fixture, saved, witnessed);
          generated.add(name);
          return false;
        }
        requireData(!r.schema_note && !r.schema_problems?.length, `The configured ${name} reply failed schema validation.`);
        if (scope) {
          const prior = witnessed.get(name) ?? [];
          requireData(name !== createRepo || !prior.length, "Repeated repository creation needs a stateful fixture, not a second canned acknowledgement.");
          if (generated.has(name)) requireData(isDeepStrictEqual(fixture.responses[name], repliesFor(scope, facts, fixture, saved, witnessed)),
            `Different filters need different ${name} replies. A single canned response cannot serve both.`);
          else if (scope.states) {
            requireData(prior.every(s => isDeepStrictEqual(s.states, scope.states)),
              `The saved ${name} is name-matched; it cannot safely cover different state filters in one trial.`);
            verifySavedPage(saved[name], scope, fixture.repository);
          }
          prior.push(scope); witnessed.set(name, prior);
        }
        if (known.has(name)) {
          requireData(fixture.responses[name].length === 1, `Cannot bind an order-dependent ${name} response sequence to free exploration.`);
          const sig = requestSignature(r), allowed = fixture.responses[name][0].requestSignatures;
          requireData(scope || allowed?.includes(sig), `No verified synthetic data for this ${name} filter. A name match alone is insufficient.`);
          requireData(allowed === undefined || allowed.includes(sig), `The ${name} request differs from the saved verified filter.`);
          const set = signatures.get(name) ?? new Set();
          set.add(sig); signatures.set(name, set);
          Object.assign(evidence, { source: generated.has(name) ? "prepared" : "saved", signature: sig });
        }
      }
      if (out?.gap) throw new FixtureGap(out.gap);
      requireData(!failed && Number.isInteger(out?.exit), "The isolated command did not finish. Check the local candidate, sandbox and prepared eval tools.");
      row.exit = out.exit;
      const absent = !row.requests.length && unimplemented(out, args);
      if (absent && (p.availability || p.proposed)) { row.unimplemented = true; continue; }
      if (out.endedEarly) { row.endedBeforeAllInputs = true; continue; }
      if (p.interactive) throw new FixtureGap("Command help checked only. This interactive operation needs a verified input-and-request path; no prompt was launched.");
      if (p.availability) throw new FixtureGap("Command help checked only. This implemented command is outside the bounded fixture probes.");
      requireData(out.exit === 0 || row.requests.some(r => r.matched), `The candidate exited ${out.exit} before a fixture request could be verified.`);
    }
    for (const [name, hashes] of signatures) fixture.responses[name][0].requestSignatures ??= [...hashes];
    return true;
  } finally { await backend.close(); }
}

/** Verify bounded implementation paths without a model, live API, design-supplied executable or grading output. */
export async function checkScenarioFixture(design, scenario) {
  let probes = [];
  try {
    let fixture;
    try { fixture = structuredClone(validateFixture(scenario.mockFixture ?? blankFixture())); }
    catch { throw new FixtureGap("Use a valid, credential-free synthetic mock fixture."); }
    requireData(!fixture.expectRequests || fixture.expectRequests.length <= scenario.steps?.length, "The fixture has more request assertions than frames.");
    if (scenario.behavior === "world") {
      const { behaviorModel } = harnessFeature(design, scenario, { preparedFixture: fixture });
      const [{ MockBackend }, { DesignWorld }] = await Promise.all([
        import("../../../evals/dist/backends/mock.js"), import("../../../evals/dist/backends/design-world.js"),
      ]);
      const mock = await MockBackend.open(candidate, () => {});
      try {
        const world = await DesignWorld.open(mock, fixture, behaviorModel, false, false, false);
        try {
          const args = ["repo","view","--json","nameWithOwner","--jq",".nameWithOwner"];
          const result = await mock.command(args);
          probes.push({ args, exit: result.exit, transport:"pipe", requests: [...mock.requests,...world.requests].map(({name,matched,status})=>({name,matched,status})) });
          requireData(result.exit === 0 && result.stdout.trimEnd() === fixture.repository, "The selected CLI could not read this shared fixture repository.");
          return { status:"ready", message:"The selected CLI read the shared local repository. No feature behavior or model was run.", probes, fixture };
        } finally { await world.close(); }
      } finally { await mock.close(); }
    }
    const saved = { ...fixture.responses }, facts = issueFacts(scenario.issues, fixture.repository);
    const plan = probePlan(scenario, fixture), generated = new Set();
    let Backend, schema;
    try {
      [{ MockBackend: Backend }, { fixtureSchema: schema }] = await Promise.all([
        import("../../../evals/dist/backends/mock.js"), import("../../../evals/dist/suites/feature/definition.js"),
      ]);
    }
    catch { throw new FixtureGap("Build the local eval package before checking fixtures."); }
    const deadline = Date.now() + 45000;
    for (let i = 0; i <= known.size; i++) {
      probes = [];
      validateFixture(fixture);
      if (!await exercise(Backend, plan, fixture, saved, facts, generated, probes, deadline)) continue;
      if (!scenario.mockFixture) {
        const expected = scenario.steps.map(f => starterRequest(f.send) ?? null);
        if (expected.some(Boolean)) fixture.expectRequests = expected;
      }
      validateFixture(fixture);
      const { repository, colorLabels, responses } = fixture;
      requireData(schema.safeParse({ repository, colorLabels, responses }).success,
        "Rebuild the local eval package. Its feature loader cannot admit the verified fixture replies.");
      const absent = probes.some(p => p.unimplemented);
      return { status: "ready", message: `${absent ? "A reference command is not implemented; its usage can be graded. " : ""}` +
        `${probes.some(p => p.endedBeforeAllInputs) ? "The command exited before all authored inputs; only the observed portion was checked. " : ""}` +
        `Checked ${probes.length} ${probes[0].transport.toUpperCase()} probe(s) on the isolated implementation. Only recorded requests and filters were verified; output was not graded.` +
        (probes.some(p => p.requests.some(r => r.name === createRepo)) ? " Repository creation is a canned acknowledgement, not a persisted repository." : ""),
      probes, fixture };
    }
    throw new FixtureGap("Fixture preparation reached its retry limit.");
  } catch (e) {
    // Neither candidate output, saved bodies, raw variables nor backend diagnostics belong in the UI.
    return { status: "needs-fixture", message: e instanceof FixtureGap ? e.message :
      "Could not verify the local fixture. Check the sandbox, worktree binaries, schema cache and eval build.", probes, fixture: null };
  }
}
