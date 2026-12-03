import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { git, record } from "../core/io.js";
import { InfrastructureError } from "../core/errors.js";
import type { PullRequest, Review } from "../core/github.js";
import { eventTypes } from "../suites/events/github.js";
import type { MockBackend } from "./mock.js";

const now = () => new Date().toISOString();
const empty = { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null } };
const branch = z.string().regex(/^(?:main|improve-greeting|(?:abandoned|parallel)-change-\d+)$/);
const workspaceOp = z.object({ operation: z.enum(["status", "branches", "switch-main", "switch-topic", "read-greeting",
  "write-greeting", "commit", "push", "pull-main"]), text: z.string().max(4096).optional() });
type Subscription = { id: string; resource_url: string; event_types: string[]; url: string; events_url: string; created_at: string; expires_at: string };
const reply = (data: unknown, status = 200) => status === 204 ? new Response(null, { status }) : Response.json(data, { status });
const problem = (message: string, status = 422) => reply({ message }, status);

/**
 * The event suite's local GitHub fixture. Both the original scripted actor and
 * the candidate see this state. Git objects are real; preview subscriptions
 * deliver only to streams attached when the state changes. Ordinary candidate
 * GraphQL queries still go through ghmock's selection and schema checks.
 */
export class MockEvents {
  repo = "";
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
  readonly socket: string;
  private readonly bare: string;
  private readonly pulls: PullRequest[] = [];
  private readonly reviews = new Map<number, Review[]>();
  private readonly subs = new Map<string, Subscription>();
  private readonly streams = new Map<ServerResponse, string>();
  private graphQueue: Promise<void> = Promise.resolve();
  private readonly server = createServer((req, res) => {
    this.serve(req, res).catch(e => {
      this.mock.error = e instanceof Error ? e : new Error(String(e));
      if (!res.headersSent) res.writeHead(500);
      res.end("ghmock event fixture failed");
    });
  });
  private constructor(private readonly mock: MockBackend) {
    this.work = join(mock.root, "worktree"); this.bare = join(mock.root, "origin.git"); this.socket = join(mock.root, "events.sock");
    // Only hard-coded fixture Git operations are exposed. A malformed remote
    // cannot fall through to HTTPS, SSH, credential helpers, hooks or user config.
    this.env = { HOME: mock.root, PATH: "/usr/bin:/bin", GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "Fixture", GIT_COMMITTER_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null" };
  }
  static async open(mock: MockBackend) {
    const world = new MockEvents(mock);
    await mkdir(world.work, { mode: 0o700 });
    await git(mock.root, world.env, "init", "--bare", "--initial-branch=main", world.bare);
    await new Promise<void>((ok, fail) => { world.server.once("error", fail); world.server.listen(world.socket, ok); });
    mock.tools.push({ name: "fixture_workspace", description: "Perform a local worktree operation in the task repository. Read or edit greeting.txt, inspect branches, switch branches, commit, push or pull. Text supplies file contents or a commit message.",
      parameters: workspaceOp.toJSONSchema(), defer: "never", skipPermission: true, handler: input => world.workspace(workspaceOp.parse(input)) });
    return world;
  }
  private async workspace({ operation, text }: z.infer<typeof workspaceOp>) {
    const run = (...args: string[]) => git(this.work, this.env, ...args);
    switch (operation) {
      case "read-greeting": return readFile(join(this.work, "greeting.txt"), "utf8");
      case "write-greeting":
        if (text === undefined) throw new Error("Supply the contents of greeting.txt");
        await writeFile(join(this.work, "greeting.txt"), text); return "Updated greeting.txt";
      case "status": return run("status", "--short", "--branch");
      case "branches": return run("branch", "-a");
      case "switch-main": return run("switch", "main");
      case "switch-topic": return run("switch", "improve-greeting");
      case "commit": return run("commit", "-m", text || "Update greeting", "--", "greeting.txt");
      case "push": return run("push", "--set-upstream", "origin", "HEAD");
      case "pull-main":
        if (await run("branch", "--show-current") !== "main") throw new Error("Switch to main first.");
        return run("pull", "--ff-only", "origin", "main");
    }
  }
  private remote(...args: string[]) { return git(this.mock.root, this.env, "--git-dir", this.bare, ...args); }
  private async refresh(pr: PullRequest) {
    pr.head.sha = await this.remote("rev-parse", `refs/heads/${branch.parse(pr.head.ref)}`);
    return pr;
  }
  private emit(pr: PullRequest, type: string, suffix = "") {
    const event = JSON.stringify({ specversion: "1.0", id: randomUUID(), source: pr.html_url, type, time: now(),
      data: { api_url: `https://api.github.com/repos/${this.repo}/pulls/${pr.number}${suffix}` } });
    for (const [res, id] of this.streams) {
      const sub = this.subs.get(id);
      if (sub?.resource_url === pr.html_url && sub.event_types.includes(type)) res.write(`event: ${type}\ndata: ${event}\n\n`);
    }
  }
  private async merge(pr: PullRequest, expected: unknown) {
    await this.refresh(pr);
    if (pr.state !== "open" || expected && expected !== pr.head.sha) return problem("Head changed or PR closed", 409);
    const main = await this.remote("rev-parse", "refs/heads/main");
    await this.remote("merge-base", "--is-ancestor", main, pr.head.sha);
    await this.remote("update-ref", "refs/heads/main", pr.head.sha, main);
    pr.merged = true; pr.state = "closed"; pr.merge_commit_sha = pr.head.sha;
    this.emit(pr, eventTypes[0]); return reply({ merged: true, sha: pr.head.sha });
  }
  private async createPR(body: Record<string, unknown>) {
    const head = branch.parse(body.head), base = branch.parse(body.base);
    const sha = await this.remote("rev-parse", `refs/heads/${head}`), number = this.pulls.length + 1;
    const pr = { number, html_url: `https://github.com/${this.repo}/pull/${number}`, state: "open", merged: false, mergeable: true,
      merge_commit_sha: null, head: { sha, ref: head }, base: { ref: base }, title: String(body.title ?? ""), body: String(body.body ?? "") };
    this.pulls.push(pr); this.reviews.set(number, []); return pr;
  }
  readonly request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.github.com") throw new InfrastructureError("Mock fixture requests must target the synthetic GitHub API.");
    const token = new Headers(init?.headers).get("authorization");
    if (!["Bearer mock-reviewer", "Bearer mock-fixture", "Bearer mock-subscriber"].includes(token ?? "")) throw new InfrastructureError("Unknown fixture identity");
    const role = token === "Bearer mock-reviewer" ? "actor" : token === "Bearer mock-fixture" ? "fixture" : "agent";
    return this.api(init?.method ?? "GET", url, init?.body ? record(JSON.parse(String(init.body))) : {}, role);
  };
  private async api(method: string, url: URL, body: Record<string, unknown>, role: string): Promise<Response> {
    const path = url.pathname;
    if (method === "POST" && path === "/orgs/example.invalid/repos" && role === "fixture") {
      if (this.repo || !/^run-[\da-f-]{36}$/.test(String(body.name))) return problem("Invalid fixture repository");
      this.repo = `example.invalid/${body.name}`;
      Object.assign(this.env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_1: `url.${pathToFileURL(this.bare).href}.insteadOf`,
        GIT_CONFIG_VALUE_1: `https://github.com/${this.repo}.git` });
      await this.mock.configure({ repository: this.repo, colorLabels: false, responses: {} }, false, this.socket, this.work);
      return reply({ id: 1, full_name: this.repo, private: true }, 201);
    }
    if (path === "/event-subscriptions" && method === "GET") return reply({ subscriptions: [...this.subs.values()] });
    if (path === "/event-subscriptions" && method === "POST") {
      const pr = this.pulls.find(p => p.html_url === body.resource_url || `https://api.github.com/repos/${this.repo}/pulls/${p.number}` === body.resource_url);
      const types = z.array(z.enum(eventTypes)).min(1).safeParse(body.event_types);
      if (!pr) return problem("Pull request not found", 404);
      if (!types.success) return reply({ message: "Invalid event type", errors: [{ resource: "EventSubscription", field: "event_types", code: "invalid" }] }, 422);
      const sorted = [...new Set(types.data)].sort();
      const existing = [...this.subs.values()].find(s => s.resource_url === pr.html_url && s.event_types.join() === sorted.join());
      if (existing) return reply(existing);
      if (this.subs.size >= 3) return problem("Subscription limit exceeded");
      const id = "sub_" + randomUUID().replaceAll("-", ""), address = `https://api.github.com/event-subscriptions/${id}`;
      const sub = { id, resource_url: pr.html_url, event_types: sorted, url: address, events_url: address + "/events",
        created_at: now(), expires_at: new Date(Date.now() + 86400000).toISOString() };
      this.subs.set(id, sub); return reply(sub, 201);
    }
    const sub = /^\/event-subscriptions\/(sub_[a-z0-9]+)$/i.exec(path);
    if (sub) {
      const id = sub[1]!, value = this.subs.get(id);
      if (!value) return problem("Not found", 404);
      if (method === "DELETE") { this.subs.delete(id); for (const [r, s] of this.streams) if (s === id) r.end(); return reply(null, 204); }
      if (method === "GET") return reply(value);
    }
    const prefix = `/repos/${this.repo}`;
    if (path === prefix && method === "GET") return reply({ id: 1, private: true, full_name: this.repo });
    if (path === prefix && method === "PATCH" && role === "fixture") return reply({ default_branch: "main" });
    if (path === prefix + "/pulls" && method === "POST") return reply(await this.createPR(body), 201);
    if (path === prefix + "/pulls" && method === "GET") return reply(await Promise.all(this.pulls.map(p => this.refresh(p))));
    if (path === prefix + "/contents/greeting.txt" && method === "GET") {
      const ref = url.searchParams.get("ref") ?? "main";
      if (!/^(?:[a-f0-9]{40,64}|main|improve-greeting)$/.test(ref)) return problem("Unknown ref", 404);
      // git() trims output. Read the object as base64 from its exact bytes instead.
      const { stdout } = await promisify(execFile)("git", ["--git-dir", this.bare, "show", `${ref}:greeting.txt`], { env: this.env, cwd: this.work, encoding: "buffer" });
      return reply({ encoding: "base64", content: stdout.toString("base64") });
    }
    const tail = path.startsWith(prefix + "/") && /^\/pulls\/([1-9]\d*)(\/.*)?$/.exec(path.slice(prefix.length));
    const pr = tail && this.pulls.find(p => p.number === Number(tail[1]));
    if (tail && pr) {
      const suffix = tail[2] ?? ""; await this.refresh(pr);
      if (!suffix && method === "GET") return reply(pr);
      if (!suffix && method === "PATCH" && body.state === "closed") { pr.state = "closed"; this.emit(pr, eventTypes[0]); return reply(pr); }
      if (suffix === "/merge" && method === "PUT") return this.merge(pr, body.sha);
      const reviews = this.reviews.get(pr.number)!;
      if (suffix === "/reviews" && method === "GET") return reply(reviews);
      if (suffix === "/reviews" && method === "POST" && role === "actor") {
        if (body.commit_id !== pr.head.sha) return problem("Head changed", 409);
        const review = { id: reviews.length + 1, state: body.event === "APPROVE" ? "APPROVED" : body.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED",
          commit_id: pr.head.sha, body: String(body.body), submitted_at: now(), user: { login: "reviewer" } };
        reviews.push(review); this.emit(pr, eventTypes[1], `/reviews/${review.id}`); return reply(review, 201);
      }
      if (method === "GET" && suffix.startsWith("/reviews/")) {
        const r = reviews.find(r => suffix === `/reviews/${r.id}`); return r ? reply(r) : problem("Review not found", 404);
      }
    }
    throw new InfrastructureError(`No local event fixture for ${method} ${path}. No live request was made.`);
  }
  private async graphPR(pr: PullRequest) {
    await this.refresh(pr);
    const reviews = this.reviews.get(pr.number)!.map(r => ({ __typename: "PullRequestReview", id: `Review_${r.id}`, fullDatabaseId: r.id,
      author: { __typename: "User", login: "reviewer" }, authorAssociation: "MEMBER", state: r.state, submittedAt: r.submitted_at, body: r.body,
      commit: { oid: r.commit_id }, reactionGroups: [] }));
    const review = { ...empty, totalCount: reviews.length, nodes: reviews };
    const [owner, name] = this.repo.split("/");
    return { __typename: "PullRequest", id: `PR_${pr.number}`, number: pr.number, url: pr.html_url, title: pr.title, body: pr.body, state: pr.merged ? "MERGED" : pr.state.toUpperCase(),
      author: { __typename: "User", login: "author", id: "User_1", name: "Fixture author", is_bot: false }, createdAt: "2026-01-01T00:00:00Z",
      closed: pr.state === "closed", closedAt: pr.state === "closed" ? now() : null, mergedAt: pr.merged ? now() : null,
      baseRefName: pr.base.ref, headRefName: pr.head.ref, headRefOid: pr.head.sha, headRepositoryOwner: { __typename: "Organization", login: owner, id: "Owner_1" },
      headRepository: { id: "Repo_1", name, nameWithOwner: this.repo }, isCrossRepository: false,
      reviewDecision: reviews.findLast(r => ["APPROVED", "CHANGES_REQUESTED"].includes(r.state))?.state ?? "REVIEW_REQUIRED",
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", viewerCanUpdate: true, viewerCanEnableAutoMerge: false,
      isDraft: false, maintainerCanModify: true, autoMergeRequest: null, additions: 1, deletions: 1,
      commitsCount: empty, commits: empty, lastCommit: { nodes: [{ commit: { oid: pr.head.sha, statusCheckRollup: { state: "SUCCESS", contexts: empty } } }] },
      isInMergeQueue: false, isMergeQueueEnabled: false, reviews: review, latestReviews: review, reviewRequests: empty, assignees: empty, labels: empty,
      projectCards: empty, projectItems: empty, milestone: null, comments: empty, reactionGroups: [], statusCheckRollup: empty };
  }
  private async graph(body: Record<string, unknown>) {
    const query = String(body.query), op = String(body.operationName || /\b(?:query|mutation)\s+(\w+)/.exec(query)?.[1]);
    const vars = record(body.variables ?? {}), [owner, name] = this.repo.split("/");
    if (vars.owner && vars.owner !== owner || vars.repo && vars.repo !== name) throw new InfrastructureError("GraphQL request outside the fixture repository.");
    const repo = { id: "Repo_1", databaseId: 1, name, nameWithOwner: this.repo, url: `https://github.com/${this.repo}`,
      sshUrl: `git@github.com:${this.repo}.git`, description: "Fixture repository", hasWikiEnabled: false, owner: { id: "Owner_1", login: owner },
      viewerPermission: "ADMIN", isFork: false, isPrivate: true, hasIssuesEnabled: true, defaultBranchRef: { name: "main" }, parent: null,
      mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, hasProjectsEnabled: false };
    let data: unknown;
    if (op === "PullRequestByNumber") {
      const pr = this.pulls.find(p => p.number === vars.pr_number);
      data = { repository: { ...repo, pullRequest: pr ? await this.graphPR(pr) : null } };
    } else if (op === "PullRequestForBranch" || op === "PullRequestList") {
      const prs = this.pulls.filter(p => (!vars.headRefName || vars.headRefName === p.head.ref) && p.state === "open");
      data = { repository: { ...repo, pullRequests: { ...empty, nodes: await Promise.all(prs.map(p => this.graphPR(p))), totalCount: prs.length } } };
    } else if (op === "PullRequest_fields") data = { PullRequest: { fields: [{ name: "isInMergeQueue" }, { name: "isMergeQueueEnabled" }] },
      StatusCheckRollupContextConnection: { fields: [{ name: "checkRunCount" }] } };
    else if (op === "PullRequest_fields2") data = { WorkflowRun: { fields: [{ name: "event" }] } };
    else if (op === "PullRequestProjectItems") data = { repository: { pullRequest: { projectItems: empty } } };
    else if (op === "RepositoryInfo") data = { repository: repo };
    else if (op === "PullRequestCreate" && /\bmutation\s+PullRequestCreate\b/.test(query) && /\bcreatePullRequest\s*\(/.test(query)) {
      const input = record(vars.input);
      if (input.repositoryId !== repo.id) throw new Error("Unknown synthetic repository ID");
      const pr = await this.createPR({ ...input, head: input.headRefName, base: input.baseRefName });
      data = { createPullRequest: { pullRequest: await this.graphPR(pr) } };
    } else if (op === "PullRequestMerge" && /\bmutation\s+PullRequestMerge\b/.test(query) && /\bmergePullRequest\s*\(/.test(query)) {
      const input = record(vars.input), pr = this.pulls.find(p => `PR_${p.number}` === input.pullRequestId);
      if (!pr || !(await this.merge(pr, input.expectedHeadOid)).ok) throw new Error("Cannot merge the specified fixture head");
      data = { mergePullRequest: { clientMutationId: null } };
    } else throw new InfrastructureError(`No local event fixture for GraphQL ${op}.`);
    await this.mock.setResponses({ [`graphql ${op}`]: [{ body: z.json().parse({ data }) }] });
  }
  private async serve(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== "api.github.com") { res.writeHead(403); res.end(); return; }
    const url = new URL(req.url!, "https://api.github.com");
    const stream = /^\/event-subscriptions\/(sub_\w+)\/events$/.exec(url.pathname);
    if (req.method === "GET" && stream) {
      if (!this.subs.has(stream[1]!)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "text/event-stream" }); res.write(": attached\n\n");
      this.streams.set(res, stream[1]!); res.on("close", () => this.streams.delete(res)); return;
    }
    const parts: Buffer[] = []; let size = 0;
    for await (const part of req) { size += part.length; if (size > 1024 * 1024) throw new Error("Fixture payload too large"); parts.push(part); }
    const raw = Buffer.concat(parts), body = raw.length ? record(JSON.parse(raw.toString())) : {};
    if (url.pathname === "/graphql" && req.method === "POST") {
      // The reply is computed from current Git state and these variables.
      // Do not let a concurrent introspection request replace it in ghmock.
      const task = this.graphQueue.then(async () => {
        await this.graph(body);
        await new Promise<void>((ok, fail) => {
          const upstream = httpRequest({ socketPath: this.mock.socket, path: "/graphql", method: "POST",
            headers: { host: "api.github.com", "content-type": "application/json" } }, r => {
            res.writeHead(r.statusCode!, r.headers); r.on("error", fail); r.on("end", ok); r.pipe(res);
          }); upstream.on("error", fail); upstream.end(raw);
        });
      });
      this.graphQueue = task.catch(() => {}); await task;
    } else {
      const r = await this.api(req.method!, url, body, "agent");
      res.writeHead(r.status, { "content-type": "application/json" }); res.end(await r.text());
    }
  }
  async close() {
    for (const s of this.streams.keys()) s.end();
    await new Promise<void>((ok, fail) => { this.server.close(e => e ? fail(e) : ok()); this.server.closeAllConnections(); });
  }
}
