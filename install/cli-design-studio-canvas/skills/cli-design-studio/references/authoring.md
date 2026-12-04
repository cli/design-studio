# Author a terminal spec

Start with one sentence: what should the user be able to do, and how would
they know it worked? Read any linked issue, Gherkin acceptance criteria, or
neighboring `gh` commands first. Identify the command family, who uses the
output (a person, a script, or both), preconditions (existing files, records,
branches, or permissions), and the side effect that matters. For an existing
feature, capture its current behavior separately. For an unshipped feature,
label the output as proposed rather than attributing it to a release.

## Worked example: from acceptance criteria to an editable design

These are local studio operations. Do this in a **new** document when the user
wants an example, not in their open design. For a faster tour of an already
built version, choose the `handoff` template instead of performing these steps.

Read [handoff.feature](../examples/handoff.feature) as prose requirements.
Parse [handoff-behavior.json](../examples/handoff-behavior.json) into `behavior`
and [handoff-scenario.json](../examples/handoff-scenario.json) into `scenarioValues`.
The JSON files are action inputs, not standalone designs to import.

In this notation, `act(name, input)` means `invoke_canvas_action` on the open
panel, with `actionName: name`. Use the unwrapped action result.

```js
const draft = await act("new_design", { title: "Repository handoffs", template: "blank" });
const initial = await act("get_state", {});
const [scenario] = initial.design.scenarios;
const [firstFrame] = scenario.steps;

let rev = (await act("edit_layer", {
  id: draft.id, revision: draft.revision, op: "update", layer: "design",
  values: { behaviorModel: behavior }
})).revision;

rev = (await act("edit_layer", {
  id: draft.id, revision: rev, op: "update", layer: "scenario", target: scenario.id,
  values: {
    title: "Creating a handoff assigns a number",
    criteria: "Given one existing handoff\nWhen I create a handoff and look it up by its new number\nThen its saved title is Night garden",
    ...scenarioValues,
  }
})).revision;

rev = (await act("edit_layer", {
  id: draft.id, revision: rev, op: "update", layer: "step", parent: scenario.id, target: firstFrame.id,
  values: { title: "Create the handoff", send: 'gh handoff create --title "Night garden"', exit: 0 }
})).revision;

rev = (await act("edit_layer", {
  id: draft.id, revision: rev, op: "insert", layer: "element", parent: firstFrame.id,
  values: { kind: "text", tty: "18\n", pipe: "18\n", stream: "stdout" }
})).revision;

const secondFrame = await act("edit_layer", {
  id: draft.id, revision: rev, op: "insert", layer: "step", parent: scenario.id,
  values: { title: "Read its title", send: "gh handoff view 18", exit: 0 }
});

rev = (await act("edit_layer", {
  id: draft.id, revision: secondFrame.revision, op: "insert", layer: "element", parent: secondFrame.added,
  values: { kind: "text", tty: "Night garden\n", pipe: "Night garden\n", stream: "stdout" }
})).revision;

await act("navigate", { tab: "editor", scenario: scenario.id, step: firstFrame.id, interactive: false, stream: "stdout" });
const preview = await act("get_preview", {});
```

Expect one scenario with two frames. The first non-interactive stdout preview
has `output: "18\n"` and `exit: 0`; the second has `"Night garden\n"`. Switch
to `stream: "stderr"` to confirm it is empty. The example number comes from the
starting record numbered 17. The **agent's task** asks it to use whatever number
it receives, not to guess 18.

There are three independent parts here:

| Part | Owns | Avoid |
|---|---|---|
| Storyboard | Inputs, example screens, streams, exit codes and effects for people reviewing the design | Treating a plausible mockup as an observation |
| `behaviorModel` & `seed` preconditions | Public command definitions and starting facts (records, files on disk, branches, permissions, assets) | Seeding a successful final state or listing every possible argv spelling |
| Scenario `task` and `outcome` | The blind user goal and private assertions about the write, route and final fields | Putting the desired command, flag or answer in a discovery task |

Use `behaviorModel` once per design. Set `seed` on a scenario whenever that
scenario needs specific preconditions, such as a local image or Markdown file
(`files: { "diagram.png": "synthetic png" }`, `trackedFiles: []`), specific
issues/PRs in `records`, or git branches. A scenario `seed` replaces the design
seed, so include all the facts the scenario needs. Use `behavior: "world"` when
later commands, including `gh api`, must see a write.

## Author or revise other scenarios

- **Criteria:** write clear Given/When/Then acceptance criteria in `criteria`
  (Studio highlights Gherkin keywords automatically). Use it as the human
  contract; translate it into concrete Primer elements and frames rather than
  leaving abstract placeholders.
- **Prompts:** a frame with `exit: null` leaves the command running. The next
  frame's `send` is the answer, not another invocation. `send: ""` presses
  Enter; `send: null` means unspecified. Put the final exit code on the frame
  where the process actually ends. Separate independent tasks into scenarios.
- **Elements:** insert or update `layer: "element"` using the containing frame
  as `parent`. Prefer Primer presets with `values.props`, such as
  `values: { kind: "select", props: { question: "What's next?", options: ["Submit", "Draft", "Cancel"], selected: 0 }, flag: "--draft" }`
  or `values: { kind: "table", props: { columns: ["ID", "TITLE", "LABELS", "UPDATED"], rows: [...] } }`.
  Presets automatically apply GitHub CLI Primer colors in interactive mode and
  clean tab-separated, ISO-timestamp output in non-interactive mode. For a raw
  capture, keep the exact `tty`, `pipe` and `stream` instead.
- **Custom components:** insert `layer: "custom"` with a label, interactive text,
  non-interactive text and stream. Use the returned `added` kind when inserting
  an element. Explain why no preset fits and review or acknowledge the Primer
  finding in the Review tab.
- **Coverage:** consider success, empty results, invalid input, cancellation,
  non-interactive callers, partial writes and unchanged existing behavior.
  Expose prompt-bypass flags in the design. Don't duplicate a scenario just to
  show stdout and stderr; inspect each stream in both Interactive and
  Non-interactive modes on the same frame.

The editable document is the source for Studio exports. To produce `spec.yaml`,
use `export_design` with `format: "zip"` and read the generated file from the
package. It is JSON-form YAML, not an import format for the editor. See
[verification](verification.md) before calling a spec ready.
