# Teach the studio

Find out whether the person wants directions, a guided practice run, or an
agent demonstration. If they only asked what something does, answer without
changing the panel. For guided practice, give **one action and one visible
result at a time**. Let the learner perform it unless they ask you to drive.

## First lesson: from a choice to a script

Use **Help → Interactive tutorial**. It switches to a disposable practice
design, not the person's real document. Starting from the UI can suspend a
property draft; before switching by agent action, have the user save or keep
their unsaved work. The server cannot see what someone has only typed locally.
To offer the tutorial use `tutorial` with `{"op":"offer"}`; to start a requested
demonstration use `{"op":"start"}`.

| What to invite the learner to do | What they should notice |
|---|---|
| In **Storyboard**, choose **Create a draft**; click **Choose mode** in its timeline. | A scenario owns one task. Frames belong to that scenario, not the whole design. |
| Drag **Radio select** from the toolbox onto the frame, or click it. Add `Draft` to its options in **Properties** and save. | One structured element produces a Primer-styled prompt. Editing a frame does not run `gh`. |
| Select that element in **Elements**, hide it with the eye, then undo. | The prompt disappears and returns without rebuilding the frame. |
| Choose **Type**, select **Output** on the artboard, change its text and apply. | Typing previews an edit; applying saves it. The Move tool selects and reorders instead. |
| Play the scenario. When it finishes, switch to **Non-interactive**. | An answer continues a pending prompt. Interactive and non-interactive modes are distinct from stream filters (`All`, `stdout`, `stderr`). |
| Open **Review**, then **Export** and export the practice ZIP. | Findings show actual vs expected Primer output and point back to elements. The ZIP is editable and local; it is not an issue publication. |

For coaching, check `get_state.tutorial`: `status`, `step`, `index`, `total`
and, after insertion, `layer`. Follow the current on-screen instruction.
Ordinary actions such as `navigate`, `edit_layer` and `undo` advance the
lesson. There is no "mark every step complete" action. `tutorial` with
`{"op":"finish"}` requires `step: "complete"`; `{"op":"exit"}` leaves early.
On exit, verify the original design ID and revision. Practice cannot publish,
configure model access or run trials.

## When someone is stuck

| Symptom | Smallest useful intervention |
|---|---|
| "I can't find the timeline/toolbox/Properties." | Use **Window** to show the named pane. A folded pane still has a header; a hidden one does not. Don't reset the user's whole layout. |
| "I can't move or edit this." | Check for an unsaved property draft or a locked layer. Let the user decide whether to save, discard or unlock. For keyboard access use click-to-add and Move up/down. |
| "Why did my prompt disappear in stdout?" | Show the same frame in TTY and stdout. A terminal-only prompt with zero piped bytes is intentional. Point to its non-interactive flag. |
| "What was the agent supposed to do?" | Open the trial's **View details → Scenario**, then compare its saved expectation with **Summary** and **Evidence**. Don't rewrite the design during the explanation. |

Finish by asking the learner to identify the next frame, the script output,
or the evidence of a write on their own. Avoid making a real design, spending
model quota or publishing an artifact just to demonstrate the controls.
