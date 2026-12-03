# Author a terminal spec

Start with one sentence: what should the user be able to do, and how would
they know it worked? Identify the existing command family, who uses the output
(a person, a script, or both), and the side effect that matters. For an existing
feature, capture its current behavior separately. For an unshipped feature,
label the output as proposed rather than attributing it to a release.

## Worked example: from Gherkin to an editable design

These are local studio operations. Do this in a **new** document when the user
wants an example, not in their open design. For a faster tour of an already
built version, choose the `handoff` template instead of performing these steps.

Read [handoff.feature](../examples/handoff.feature) as text into `source`.
Parse [handoff-behavior.json](../examples/handoff-behavior.json) into `behavior`
and [handoff-scenario.json](../examples/handoff-scenario.json) into `scenarioValues`.
The JSON files are action inputs, not standalone designs to import.

In this notation, `act(name, input)` means `invoke_canvas_action` on the open
panel, with `actionName: name`. Use the unwrapped action result. The names
`source`, `behavior` and `scenarioValues` stand for the file contents, not
paths sent to the canvas.

```js
const draft = await act("new_design", { title: "Repository handoffs", template: "blank" });
const imported = await act("import_gherkin", { id: draft.id, revision: draft.revision, source });
const modeled = await act("edit_layer", {
  id: draft.id, revision: imported.revision, op: "update", layer: "design",
  values: { behaviorModel: behavior }
});
await act("edit_layer", {
  id: draft.id, revision: modeled.revision, op: "update", layer: "scenario",
  target: imported.added, values: scenarioValues
});
const state = await act("get_state", {});
const scenario = state.design.scenarios.find(s => s.id === imported.added);
await act("navigate", { tab: "editor", scenario: scenario.id, step: scenario.steps[0].id, mode: "stdout" });
const preview = await act("get_preview", {});
```

The blank placeholder is replaced on import. Expect one scenario with two
frames. The first preview has `output: "18\n"` and `exit: 0`; the second has
`"Night garden\n"`. Switch to `stderr` to confirm it is empty. The example
number comes from the starting record numbered 17. The **agent's task** asks
it to use whatever number it receives, not to guess 18.

There are three independent parts here:

| Part | Owns | Avoid |
|---|---|---|
| Storyboard | Inputs, example screens, streams, exit codes and effects for people reviewing the design | Treating a plausible mockup as an observation |
| `behaviorModel` | Public command definitions and initial facts shared by commands in one trial | Seeding a successful final state or listing every possible argv spelling |
| Scenario `task` and `outcome` | The blind user goal and private assertions about the write, route and final fields | Putting the desired command, flag or answer in a discovery task |

Use the model once per design. A scenario `seed` can override its starting facts;
it replaces the seed, so include all the facts the scenario needs. An existing
command can be extended with a `trigger` flag; unrelated invocations should keep
their normal behavior. Use `behavior: "world"` when later commands, including
`gh api`, must see a write. Recorded screens are useful visual contracts but do
not persist a mutation. The Implementation target does not install proposed
commands.

## Author or revise other scenarios

- **Gherkin:** write one action-and-effect title per task. `Given` establishes
  facts, `When` supplies an action, `Then` describes observable output or effects.
  Use the English keyword casing in `.feature` files. Quote exact expected text
  or use a doc string for multiline output; an outcome without literal wording
  may still need a concrete layer. Verify the resulting frames after import.
- **Prompts:** a frame with `exit: null` leaves the command running. The next
  frame's `send` is the answer, not another invocation. `send: ""` presses
  Enter; `send: null` means unspecified. Put the final exit code on the frame
  where the process actually ends. Separate independent tasks into scenarios.
- **Layers:** insert or update `layer: "element"` using the containing frame
  as `parent`. For a radio select, for example, use
  `values: {kind: "select", props: {question: "Choose a mode", options: ["Ready", "Draft"], selected: 0}, flag: "--mode"}`.
  `props` generates both outputs. For a raw capture, keep the exact `tty`,
  `pipe` and `stream` instead; don't rewrite it as a preset unless all bytes match.
- **Custom components:** insert `layer: "custom"` with a label, TTY text,
  pipe text and stream. Use the returned `added` kind when inserting an element.
  Explain why no preset fits and leave it for manual Primer review.
- **Coverage:** consider success, empty results, invalid input, cancellation,
  non-interactive callers, partial writes and unchanged existing behavior.
  Expose prompt-bypass flags in the design. Don't duplicate a scenario just to
  show stdout and stderr; inspect each stream on the same frame.

The editable document is the source for Studio exports. To produce `spec.yaml`,
use `export_design` with `format: "zip"` and read the generated file from the
package. It is JSON-form YAML, not an import format for the editor. See
[verification](verification.md) before calling a spec ready.
