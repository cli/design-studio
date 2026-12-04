# Verify the work

First decide which claim you are checking. A rendered screen can establish
what a design says, not what the shipping binary does. A successful command
does not by itself prove a write, and a nonzero exit can be the correct result.

## Local checks first

1. Re-read `get_state`. Confirm the **design ID, revision, scenario, and
   preconditions** (`seed`). Check the frame order, `send`, pending/final
   `exit`, and the intended side effects against the acceptance criteria.
   Hidden elements are omitted from output.
2. Select each relevant frame with `navigate` (`scenario`, `step`,
   `interactive: true|false`, `stream: "all"|"stdout"|"stderr"`).
   Call `get_preview` in Interactive and Non-interactive modes across `all`,
   `stdout`, and `stderr` as applicable. Inspect `output` and `exit`, not just
   `svg`. Verify real tabs, trailing newlines, blank streams, JSON types, and
   no prompt or styling in non-interactive output.
3. Call `get_report`. Every check in `primer.checks` reports `subject`,
   `problem`, `actual`, and `expected` so you can see exactly what failed and
   what Primer expects. Unacknowledged failures and review items light the red
   indicator on the Review tab. Use `acknowledge_review` to record an
   intentional Primer deviation, a grading false positive, or a reviewed item
   with a rationale note (it automatically reopens if the output changes).
4. Read `breakage` separately. No baseline means **unassessed**, not compatible.
   Before a proposed change, `set_baseline` can snapshot the current modeled
   contract; label it as modeled. For a release comparison, supply independently
   observed `frames` in the shape of `get_report.contracts`:
   `scenario`, `step`, `title`, `send`, `stdout`, `stderr`, `exit`. Keep IDs
   stable. Put the version, mode and scope in `source`. Do not replace the
   baseline with the new design to make a diff disappear.

Example: changing a tab to spaces may leave a table looking right but break
`cut -f2`. A diagnostic on stdout may break JSON consumers even with the same
exit code. Report the specific frame, old and new behavior, and affected caller.

## Agent evals

| Question | Appropriate check |
|---|---|
| Can an agent discover and use a proposed interface? | **Design** target with a blind task. For mutations, seed independent facts and use a shared local repository. |
| Does the selected implementation satisfy that same contract? | **Implementation** target against synthetic local data. Use the same task and contract revision. |
| Does the fixture work without model quota? | `check_eval_fixture`. Its readiness only covers what it actually probed. |
| Did this revision regress an agreed expectation? | Set `referenceRevision` to the saved contract revision. `0` means current. Don't change targets or baselines unnoticed. |

Read `get_eval_setup`, then `preview_eval_suite` with the current `id`,
`revision`, explicit `target`, and **one scenario ID** unless all were requested.
Check `trialsPlanned`, blocked rows, the model choice and `maxConcurrency`.
Omitting `scenario` selects all. Previewing is not a grant to spend quota.
If the plan includes model trials, pass the `model` ID the user approves.
`get_eval_setup.defaultModel` suggests the current Copilot session's selection,
or an empty string when unavailable. The dialog lets the user override it.
Auto is a routing choice; use a fixed model for comparisons. Live event trials also require
an explicitly authorized organization; there is no default live destination.
Use `run_eval_suite` only after approval for that scope and model; pass the
previewed `expectedMaxConcurrency`. Let the user grant model access through
the panel. Do not fetch a personal token for the candidate, fixture or actor.
Tool installation/downloads and live GitHub resource access are separate
decisions. An authored design trial does not need live GitHub.

Read `get_eval_suites` for progress. A suite ID is not a trial ID: take
`rows[].units[].run` for `get_eval_scenario`, `get_eval_result` and
`get_eval_log` (`structured: true` for the timeline). Open that trial for the
user with `open_eval_log`, using `tab: "scenario"` for **what was expected**.
Historical expectations come from that run, not today's editable document.
`stop_eval_suite` stops queued work; active trials finish.

## Triage a surprising grade

- **Task:** inspect exit and streams for ordered steps, or the actual mutation
  receipts, resource identity, count and final fields for a state outcome.
  A model saying it uploaded a file is not an upload receipt.
- **Route:** inspect the invocation responsible for the effect, its flags and
  exit. The correct mutation via `gh api` can pass Task but fail adoption.
  Using the intended command with the wrong body can fail Task but pass Route.
- **Semantic review:** compare the final answer and whole trajectory to the
  blind task. Attribute HTTP attempts to their command ID. `noRequests` on a
  step forbids requests by that invocation, not separate discovery reads.
  Unrequested writes or explicitly forbidden retries still matter.
- **Not graded:** missing local capability, unverified cleanup, or account and
  setup errors are not evidence of agent failure. Look for an independent wrong
  write before attributing a failure to the simulator. Do not invent a successful
  API response or substitute live GitHub.

For a disputed failure, replay the **actual argv and inputs**, not only the
ideal storyboard path, against the intended binary and a disposable fixture.
Compare receipts as well as output. Preserve the original run. Label a
deterministic replay, a blind model run, and a re-review of an unchanged
trajectory separately. Report unresolved evidence instead of rerunning until
the agent gets lucky.
