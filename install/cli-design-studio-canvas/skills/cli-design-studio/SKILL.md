---
name: cli-design-studio
description: Use when working in the CLI design studio canvas to design a GitHub CLI feature from a brief, GitHub issue, or Gherkin criteria, review Primer or script compatibility, interpret agent evals, teach someone the editor, or hand a design to an implementer. Not for running ordinary `gh` commands.
license: MIT
---

# CLI design studio

Use the canvas the designer uses. Its editor and agent actions operate on the
same local design. A terminal frame is a proposed interaction, not a command
to execute. This skill is for the agent **operating the studio**, not the blind
agent being evaluated.

| What the user wants | Read |
|---|---|
| Decide how a `gh` interaction should look or behave | [Primer for CLI designers](references/primer.md) |
| Start from a feature idea, issue, or Gherkin and author a Primer-grounded spec | [Author a spec](references/authoring.md) |
| Grade a design, acknowledge deviations, check breakage, or diagnose an eval | [Verify the work](references/verification.md) |
| Learn the editor, find a missing pane, or practice a change | [Teach the studio](references/teaching.md) |
| Export a mockup, prepare an implementation handoff, or attach a design to an issue | [Hand off a design](references/handoff.md) |

The worked example has three inputs: [acceptance criteria](examples/handoff.feature),
[public behavior and starting records](examples/handoff-behavior.json), and
[scenario task and expectations](examples/handoff-scenario.json). Read only
the guides needed for the request.

If you're reading this through the canvas rather than a named skill, call
`get_operator_guide` with `topic` set to `primer`, `authoring`, `verification`,
`teaching` or `handoff`. For the example inputs, use `criteriaExample`,
`behaviorExample` and `scenarioExample`.

## Connect and find the right design

1. Call `list_canvas_capabilities` with `{"canvasId":"cli-design-studio"}`. Use
   the returned action names and input schemas. If the canvas is unavailable,
   say so; the skill alone does not provide an editor or a runner.
2. Reuse the open panel's `instanceId` from the canvas context. If there is no
   open panel, call `open_canvas`, for example
   `{"canvasId":"cli-design-studio","instanceId":"handoff-workbench","input":{}}`.
   An optional `designId` opens a known document. The panel handle is **not**
   the document ID.
3. Call `invoke_canvas_action`, for example
   `{"instanceId":"handoff-workbench","actionName":"get_state","input":{}}`.
   The guides refer to actions by `actionName`; their payloads go in `input`.
   Read the result's `id`, `revision`, `design`, `view`, `reviewSummary`,
   `library` and `tutorial`. Pick an existing design by ID with `open_design`.
   Use `new_design` only when a new document is wanted. A question about a
   design needs no edit.

## Author from an idea, issue, or Gherkin

Studio does not mechanically parse Gherkin into scenarios. Instead, read the
user's feature description, linked GitHub issue, Gherkin acceptance criteria,
and relevant `gh` codebase or Primer resources, then author a concrete,
Primer-grounded design directly with `new_design` and `edit_layer`:

1. Create scenarios with clear titles, `criteria`, `task`, `effects`, and any
   required preconditions in `seed` (files on disk, mocked records, git
   branches, permissions, upload assets).
2. Break multi-step interactive flows into ordered frames on the scenario
   timeline (`exit: null` while prompts are pending; final `exit` on the last
   frame).
3. Insert structured Primer preset elements (`values: { kind, props, flag }`)
   so terminal colors, prompt indicators, table alignment, and non-interactive
   tab-separated output follow GitHub CLI Primer automatically.

## Make a change without losing work

Read `design.scenarios[].steps[].elements[]` for stable IDs. A scenario is one
user task; its steps are frames; its elements are output blocks in that frame.
Use `navigate` to select a view without editing (`tab: "scenarios"` for the
full-width scenario spec workbench, `tab: "editor"` for the visual screen
editor, `interactive: true|false`, `stream: "all"|"stdout"|"stderr"`). Use
`edit_layer` for a targeted change.
For a frame, `parent` is the scenario ID; for an output element it is the frame
ID. `target` is the ID being edited. Inserting a custom template returns its
`kind` in `added`; insert that kind into a frame separately.

For versioned actions, pass the **current** `id` and numeric `revision` at the
top level. Use the revision returned by each edit before the next one. On a
revision conflict, read `get_state` again and reconcile the user's changes;
never resend an old full document. Respect locked elements and unsaved browser
edits. Don't edit files in the user's studio library behind the canvas.

After an edit, select the affected frame and inspect `get_preview` in both
Interactive and Non-interactive modes. Use `get_report` to check Primer findings
with actual vs expected diffs, and use `acknowledge_review` to record agreed
intentional deviations or grading false positives. Report what you actually saw,
which revision you checked, and what remains unverified. Keep local editing,
spending model quota, and publishing to GitHub separate.
