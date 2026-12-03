# Primer for CLI designers

Use this offline checklist when choosing a command, shaping a frame, or
explaining a review finding. The source of design guidance is the
[GitHub CLI Primer](https://github.com/cli/cli/blob/trunk/docs/primer/README.md).
In a `cli/cli` checkout, read the corresponding files under `docs/primer/`.
For an existing command, its observed output is evidence of compatibility;
Primer is not permission to change that output.

## Start with the task

Use GitHub's name for the object and an unambiguous verb for the action.
For example, `gh pr close` means close the PR, not delete it. Use flags to
modify an action. Compare the proposed spelling, defaults and help with a
neighboring command. Explain the cost of a new spelling rather than assuming
a shorter one is always better. Prefer sentence case and offer a way to stay
in the terminal. Give a relevant URL or browser option where it makes sense.
[Principles and design process](https://github.com/cli/cli/blob/trunk/docs/primer/getting-started/README.md#principles)

## Choose the output for each audience

| Design decision | In a terminal | In a pipe |
|---|---|---|
| List results | Give context; align columns to the available width. | No decorative heading. For tabular output, use literal tabs, full values, explicit states and exact timestamps. |
| Indicate state | Reinforce the word or symbol with color. Check that the meaning survives with color off. | Keep the meaning in the data. No ANSI styling, spinner, or cursor motion. |
| Ask for input | Pick a short text, editor, confirm, radio or multi-select prompt. Show the default. | Specify the flag alternative, or the actual missing-input diagnostic and exit code. Do not wait for a prompt. |
| Empty result | Say what is empty in this context. | Preserve the command's empty-output contract, including the distinction between zero bytes, a newline and `[]`. |
| Error or partial success | Explain what failed and what was already written. | Keep diagnostics on stderr. Preserve any meaningful stdout, final newline and exit status, even on failure. |

For JSON, compare field names, types and structure, not the appearance of the
terminal table. A quoted `"7"` is not the number `7`. A readable TTY is not
proof that a script can consume stdout.
[Language, color and scriptability](https://github.com/cli/cli/blob/trunk/docs/primer/foundations/README.md)

## Map the decision to a layer

- **Prompts:** a confirmation needs a clear question, the default in capitals
  (`y/N` or `Y/n`), and a flag that avoids interaction. Name choices explicitly.
  Add a separate scenario for cancellation if it changes the exit or effects.
- **Headers, lists and detail:** show the relevant repository or object before
  a long result. Use whitespace and weight for hierarchy. In a detail view,
  separate metadata from body text and end with the item's URL.
- **Progress and feedback:** explain what is in progress. Do not use a check
  mark, a color, or a spinner as the only evidence of success. Keep transient
  status out of machine output.
- **Help:** use `<value>` for a placeholder, `[value]` for an optional argument
  and `...` for repetition. Give one realistic example; confirm the flags
  against the proposed or implemented command, whichever you are reviewing.

Look up a layer's `kind`, `ref` and editable defaults in `get_state.palette`.
Use `values.props` for a structured layer. Keep faithful raw captures raw.
A custom element is a proposal outside the preset library, not an automatic
Primer pass. Cite the applicable rule or record the tradeoff for review.
[Component patterns and examples](https://github.com/cli/cli/blob/trunk/docs/primer/components/README.md)
