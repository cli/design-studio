const repoPattern = /^example\.invalid\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function requireFixture(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}
export function checkSyntheticData(value) {
  const json = JSON.stringify(value);
  requireFixture(json.length <= 128 * 1024 && !/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [\w ]*PRIVATE KEY-----)/.test(json),
    "Use at most 128 Ki characters of synthetic fixture data without credentials.");
}
export function validateFixture(fixture) {
  requireFixture(object(fixture) && Object.keys(fixture).every(k => ["repository", "colorLabels", "responses", "expectRequests"].includes(k)),
    "Use repository, colorLabels, responses, and optional per-frame expectRequests in a mock fixture.");
  requireFixture(typeof fixture.repository === "string" && repoPattern.test(fixture.repository), "Use a synthetic repository under example.invalid/.");
  requireFixture(typeof fixture.colorLabels === "boolean" && object(fixture.responses), "Set colorLabels and supply a responses object.");
  checkSyntheticData(fixture);
  let count = 0;
  for (const [name, replies] of Object.entries(fixture.responses)) {
    requireFixture(/^(?:graphql [A-Za-z_]\w*|(?:GET|POST|DELETE|PUT|PATCH|HEAD) \/[\w./%-]+)$/.test(name),
      "Name each fixture by GraphQL operation or HTTP method and API path.");
    requireFixture(Array.isArray(replies) && replies.length, "Each request needs a nonempty array of JSON replies.");
    count += replies.length;
    for (const r of replies) {
      requireFixture(object(r) && Object.keys(r).every(k => ["body", "status", "requestSignatures"].includes(k)) && Object.hasOwn(r, "body") &&
        (r.status === undefined || Number.isInteger(r.status) && r.status >= 200 && r.status <= 599), "Each reply requires body and may include a final HTTP status.");
      if (r.requestSignatures !== undefined) requireFixture(replies.length === 1 && Array.isArray(r.requestSignatures) &&
        r.requestSignatures.length > 0 && r.requestSignatures.length <= 64 && r.requestSignatures.every(s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)),
        "A request-bound fixture uses a single reply with up to 64 verified SHA-256 request signatures.");
    }
  }
  requireFixture(count <= 24, "Use at most 24 fixture replies for a command trial.");
  if (fixture.expectRequests !== undefined) requireFixture(Array.isArray(fixture.expectRequests) && fixture.expectRequests.length <= 64 &&
    fixture.expectRequests.every(r => r === null || object(r) && Object.keys(r).every(k => ["name", "variables"].includes(k)) &&
      typeof r.name === "string" && Object.hasOwn(fixture.responses, r.name) && (r.variables === undefined || object(r.variables))),
    "Each expected request must name a configured response and may specify GraphQL variables. Use null for a frame with no request assertion.");
  return fixture;
}

export const defaultRepository = "example.invalid/garden";

// Repository facts, independent of the screens, prompts and grading contract.
export function seedIssues(repository) {
  return [
    [12, "Update seed list", "enhancement", "a2eeef", "2026-11-30T06:00:00Z"],
    [7, "Document crop rotation", "documentation", "0075ca", "2026-11-23T06:00:00Z"],
  ].map(([number, title, name, color, updatedAt]) => ({
    number, title, updatedAt, url: `https://github.com/${repository}/issues/${number}`, state: "OPEN", stateReason: null,
    labels: { totalCount: 1, nodes: [{ id: `Label_${number}`, name, color, description: name }] },
  }));
}

export function issueListReplies(nodes) {
  return [{ body: { data: { repository: { hasIssuesEnabled: true,
    issues: { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null } } } } } }];
}

// Preserve the request contract of the original unsaved issue-list starter.
export function starterRequest(send) {
  const match = /^gh issue list(?: --state (open|closed))?$/.exec(send ?? "");
  if (match) return { name: "graphql IssueList", variables: { owner: "example.invalid", repo: "garden",
    states: [(match[1] ?? "open").toUpperCase()] } };
}

export function exampleFixture(send, colorLabels = false) {
  const repository = defaultRepository, responses = {};
  const request = starterRequest(send);
  if (request) responses[request.name] = issueListReplies(seedIssues(repository).filter(i => request.variables.states.includes(i.state)));
  return { repository, colorLabels, responses, ...(request ? { expectRequests: [request] } : {}) };
}
export const fixtureFor = (scenario, frame) => scenario.mockFixture ?? exampleFixture(frame.send, scenario.title === "Open issues with label colors");
