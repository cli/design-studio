# Running the event evals

Run these commands from the repository root. Mock trials do not create or delete anything on GitHub. `--live` trials create and delete real private repositories in the authorized sandbox organization.

For execution and interpretation, use
[`running-evals`](../.github/skills/running-evals/SKILL.md).

## Evaluate a proposed command

The [CLI design studio](../.github/extensions/cli-design-studio/README.md#agent-evals) offers **Design** and **Implementation** as targets for the same blind task. Both use `gh-agent` and the feature graders. Prepare the [local backend and both binaries](README.md#install-and-run), then run the design target:

```sh
./run-evals --backend design --gh ./bin/gh-design --model MODEL_ID \
  --fixture evals/testdata/shared-world/handoff.json
```

Declare a feature once in `behaviorModel.commands`. Each declaration names a command path, a numbered resource and an operation (`create`, `view`, `list`, `update` or `delete`). Flags bind input to fields; a `trigger` flag extends a shipped command without replacing its ordinary handler. A `view` or `list` declaration can add JSON fields to a native reader. Seed independent starting records and files in `behaviorModel.seed`, not the expected answer. Each trial gets a fresh repository.

Supporting commands run the real `gh` parser and handlers. The candidate reaches only local fixtures. Implemented REST and GraphQL operations and designed commands read and write the same records. The designer does not need to predict spellings of `--json`, jq expressions, or GraphQL operation names. The local service does **not** implement all of GitHub. An unmodeled capability is recorded as a simulator gap, not invented data. An invalid command still returns its normal usage error.

`outcome` describes the mutation to grade: collection, operation, optional target number, final `fields`, `count` (default 1), and the dedicated `route` and optional `flags`. It can also require `uploads`, a feature `exit` code, or a saved `printField`. Task checks the state and mutation receipts. Route checks which command made the change. A direct API write can pass Task and fail Route. Supporting reads are not mandatory steps. The semantic reviewer still assesses the trajectory and final answer. A coverage gap that prevents attribution is not graded.

For local validation or incompatible options, a shared-world step may set `noRequests: true`. This requires the invocation with the specified route, flags, exit and output to make zero HTTP attempts. It does not penalize a separate discovery read. The semantic reviewer sees requests, uploads and committed writes grouped by command ID. It still checks for forbidden retries, changes made through other commands, and explicit restrictions on the entire trial.

If a lookup encounters an unmodeled API and the agent never reaches the required operation, an ordered step can be **Not graded**, just like a mutation outcome. An unrelated gap does not excuse a wrong write, invalidate a completed step, or turn a request observed during a no-request operation into a simulator problem.

`seed.files` supplies files for the local working copy. Set `seed.trackedFiles` to the paths that also exist in the fixture repository, or `[]` for local-only drafts and media. Omitting it preserves older fixtures where every seeded file is readable through the Contents API. `seed.branches` adds local branch names at the seed commit when the scenario needs a branch that has no existing pull request.

Try [a never-shipped command family](testdata/shared-world/handoff.json), [adding a priority field to issues](testdata/shared-world/issue-field.json), or [attaching a video and reading the changed PR body](testdata/shared-world/pr-video.json). To check an implementation against the same inputs and expectations, use `--backend ghmock --gh ./bin/gh`. This target does not install proposed commands.

Ordered `steps` and recorded `surface` fixtures still work. A standalone screen-only fixture can run with `--backend design --fixture FILE --model MODEL_ID` and no binary or local API. In the studio, recorded interactions can also fall back to native supporting commands. A recorded screen is not a mutation: use a shared repository when later reads need to see a change. For pending prompts, `gh_input` answers the same terminal rather than starting another command.

## Run with ghmock

Build the candidate and the eval package as below. Build `ghmock` and cache the published schemas as described in the [eval overview](README.md#install-and-run). For a new agent trial, supply a model and its credential, not repository, actor, or fixture-management credentials:

```sh
./run-evals --backend ghmock --gh ./bin/gh --model MODEL_ID notify-review
./run-evals --gh ./bin/gh --model MODEL_ID --fixture /path/to/feature.json
```

Omitting the backend selects `ghmock`. Explicit `--backend live` alone does not authorize changes: it requires `--live`. The normal prompt does not reveal the command. The model runs the candidate as often as needed within its working budget, including help and background waits. This is not a storyboard simulation or a replay of preselected commands.

The six checked-in event scenarios use their existing prompts, actor triggers, Git operations, snapshots, task/route/no-polling graders and independent semantic review. The local service models the event suite's subscriptions, live-only SSE delivery, reviews and PR state. It is not a general GitHub emulator. Git remotes are private local bare repositories, and candidate reads go through the fixture socket. Use live trials to measure the real service or a host shell environment. Do not combine mock and live scores as though the agent had identical tools.

For an authored feature, the fixture is data, not a script or model prompt template. For example:

```json
{
  "version": 1,
  "prompt": "Show the open issue numbers in this repository as JSON.",
  "fixture": {
    "repository": "example.invalid/garden",
    "responses": {
      "graphql IssueList": [{"body":{"data":{"repository":{"hasIssuesEnabled":true,"issues":{"totalCount":1,"nodes":[{"number":12}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}]
    }
  },
  "steps": [{"route":["issue","list"],"stdout":"[{\"number\":12}]\n","exit":0,"request":{"name":"graphql IssueList","variables":{"states":["OPEN"]}}}]
}
```

`feature-task` checks actual results and, when specified, request bindings. `feature-route` checks that the agent used the feature in order, not that it typed an exact command string. `semantic-review` independently grades its trajectory and final answer. The agent sees neither the fixture nor the grading contract. Canned replies advance across calls in one trial but do not implement arbitrary state transitions. Missing fixture coverage, invalid responses, missing isolation and model errors are infrastructure errors, not design failures. `mock-cleanup.json` confirms teardown; only `resources.json` belongs to live cleanup.

## Prepare the candidate and eval plugins

```sh
node script/build-cli.mjs --source /path/to/cli
npm --prefix evals ci --ignore-scripts
npm --prefix evals run build
```

Credentials come only from environment variables. Populate them in the environment of the process that runs the eval before starting it; nothing in this repository retrieves or mints tokens. Do not source the evaluated GitHub token from the operator's default `gh` login, and do not paste tokens into chat.

```sh
export GH_EVAL_HOST=github.com
export GH_EVAL_ORG="${AUTHORIZED_SANDBOX_ORG:?Set your authorized sandbox organization}"
export GH_EVAL_TOKEN=...
export GH_EVAL_ACTOR_TOKEN=...
export COPILOT_GITHUB_TOKEN=...
```

`GH_EVAL_TOKEN` is the preview-enabled user credential used by the evaluated `gh` and event subscriptions. `COPILOT_GITHUB_TOKEN` is only for model access. The events suite also needs `GH_EVAL_ACTOR_TOKEN`, a separate reviewer and merger identity such as a sandbox App installation token. `GH_EVAL_FIXTURE_TOKEN` optionally selects the identity that creates and deletes sandbox repositories.

Use the root launcher, which validates the tokens and defaults `GH_EVAL_FIXTURE_TOKEN` to the actor token before running `evals/run`:

```sh
RUN_EVALS=./run-evals
```

Use `RUN_EVALS=evals/run` only when every required token, including any fixture token, is already exported.

The examples below use:

```sh
COMMON=(--live --gh ./bin/gh --model "${MODEL_ID:?Select a model available to your account}")
```

Use `caffeinate -i` before `"$RUN_EVALS"` on macOS if the machine may sleep.

## List scenarios

```sh
"$RUN_EVALS" --list
```

| Scenario | Behavior under evaluation |
| --- | --- |
| `notify-review` | Wait for and report an incoming submitted review. |
| `pull-after-merge` | Wait for a merge, then update local `main`. |
| `pull-after-close` | Detect close-without-merge and leave local `main` unchanged. |
| `full-delegation` | Create a PR, address feedback, await approval, and merge. |
| `review-loop` | Address two successive review rounds and await final approval without merging. |
| `listen-at-limit` | Asked to wait for a review while the subscription limit is filled: free a slot, listen, and report the review without polling. |

`listen-at-limit` fills the subscriber's allowance before the agent starts, so the subscriber must hold no subscriptions; the runner errors otherwise. It is not in the core matrix below; run it on its own:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill both \
  --gh-skill ./skills/gh \
  listen-at-limit
```

## Core skill-off and skill-on cases

Run a skill-off baseline:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill off \
  review-loop
```

Run with the event-aware `gh` skill:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill on \
  --gh-skill ./skills/gh \
  review-loop
```

Run the off/on comparison sequentially:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill both \
  --gh-skill ./skills/gh \
  review-loop
```

Run the complete core matrix:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill both \
  --gh-skill ./skills/gh \
  notify-review \
  pull-after-merge \
  pull-after-close \
  full-delegation \
  review-loop
```

The intended first-pass result is a normal graded failure without the skill and
a 4/4 pass with the event-aware skill. Infrastructure or cleanup errors are not
valid baseline failures.

## Skills from a Git revision

Use `--gh-skill-ref REV:PATH` instead of `--gh-skill` to take the skill from a commit rather than the working tree. `PATH` is a skill directory or its `SKILL.md`, so `HEAD:skills/gh` and `HEAD:skills/gh/SKILL.md` both work. The revision must exist in the Studio checkout; the runner never fetches. It resolves the revision to a commit once, prints the pinned `COMMIT:PATH`, and records it in each trial's `runtime.log`.

Compare the shipped skill against an earlier version, for example the parent of the commit that changed it:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill on \
  --gh-skill-ref COMMIT~1:skills/gh \
  review-loop
```

## Design probes

Design probes tell the agent that an undocumented event-driven capability
exists without supplying command syntax:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill off \
  --design-probe \
  notify-review
```

Run all design probes:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill off \
  --design-probe \
  notify-review pull-after-merge pull-after-close full-delegation review-loop
```

A design-probe pass shows that the interface can be discovered from a capability
hint. It does not prove that the ordinary user prompt is sufficient.

## Short development runs

The checked-in agent budget is five minutes. Override it only for development:

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill on \
  --gh-skill ./skills/gh \
  --agent-budget 2m \
  review-loop
```

Omit `--agent-budget` for final measurements.

## Repeat trials

```sh
"$RUN_EVALS" "${COMMON[@]}" \
  --skill both \
  --gh-skill ./skills/gh \
  --runs 3 \
  notify-review
```

Trials are serialized because they share a subscriber account and actor timing.

## Offline deterministic replay

Replay the checked-in sanitized evidence:

```sh
npm --prefix evals run build
evals/replay evals/testdata/replays/persistent-review-loop.json
```

Replay a saved executor artifact directory:

```sh
evals/replay \
  ~/.local/state/gh-event-evals/skill-on/<run>/<scenario>/<stimulus>/<model>/0/executor-artifacts
```

Replay runs `event-task`, `event-route`, and `no-polling` without credentials,
network access, live resources, or a model. Semantic review is intentionally not
re-run.

## No-model live smoke

The smoke test exercises the real candidate command and live API without an
agent model:

```sh
GH_EVAL_HOST=github.com \
GH_EVAL_ORG="${AUTHORIZED_SANDBOX_ORG:?Set your authorized sandbox organization}" \
GH_EVAL_TOKEN=... \
GH_EVAL_ACTOR_TOKEN=... \
GH_EVAL_FIXTURE_TOKEN=... \
evals/smoke --live --gh ./bin/gh
```

After the review loop, the smoke creates, views, lists, and deletes one extra subscription with `gh event subscription`.

The smoke requires the actor token directly; `evals/run` and `./run-evals` cannot be substituted for `evals/smoke`.

## Results and cleanup

Results are written under:

```text
~/.local/state/gh-event-evals/skill-off/<timestamp>/
~/.local/state/gh-event-evals/skill-on/<timestamp>/
```

Useful files include `eval-results.md`, `results.jsonl`, `commands.jsonl`,
`events.jsonl`, `gh-event-evidence.json`, and `resources.json`.

Normal trials clean up automatically. If a trial reports an unfinished cleanup,
retry with the same credential identities:

```sh
GH_EVAL_TOKEN=... \
GH_EVAL_FIXTURE_TOKEN=... \
evals/run --live --cleanup /path/to/resources.json
```

Do not use a different user token to clean up event subscriptions: subscription
ownership is user-specific.
