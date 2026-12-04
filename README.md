# CLI Design Studio

Design `gh` commands in the GitHub Copilot desktop app. Define scenario contracts, preview interactive prompts and non-interactive streams, review Primer diffs live, and let an agent try a command before you implement it.

**[Install in Copilot](#install-in-the-copilot-app)** · [Editor guide](.github/extensions/cli-design-studio/README.md)

<picture>
  <source media="(max-width: 600px)" srcset="docs/screenshots/editor-mobile.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.webp">
  <img src="docs/screenshots/editor-light.webp" width="1280" alt="CLI Design Studio Visual editor previewing gh issue list with Primer-colored issue numbers, labels, Elements panel, and stream/mode controls.">
</picture>

## Install in the Copilot app

1. **Customize → + Add → Manage marketplaces…**: add `cli/design-studio` as the **Marketplace source**.
2. **+ Add → Plugin…**: enter `cli-design-studio@design-studio` in **Name** and click **Install**.
3. In a new session, ask Copilot to **open CLI Design Studio**.

## Try it

Studio opens with a **GitHub issues** starter covering three `gh issue` workflows: creating an issue with flags, creating an issue interactively across a four-frame timeline, and listing open issues.

Open the **Visual** tab, pick **Create an issue interactively**, select **Choose how to submit**, and edit an option in **Properties**. Press **Play** to step through the prompt sequence, or switch between **All**, **stdout**, and **stderr** in **Interactive** or **Non-interactive** mode.

![The Visual tab showing an interactive gh issue create storyboard with a Primer-styled radio prompt, fixed icon-only tool rail, Elements panel, and four frames in the timeline below.](docs/screenshots/draft-prompt.webp)

Start blank or ask Copilot to author a Primer-grounded design from a feature brief, GitHub issue, or Gherkin acceptance criteria. Preset elements in the **Element toolbox** render with `gh` Primer colors out of the box and emit clean tab-separated, exact-timestamp output in non-interactive mode.

<details>
<summary>Author scenario expectations and preconditions</summary>

The dedicated **Scenarios** tab separates scenario contracts from screen mockups. Write Gherkin **Acceptance criteria**, define the **Blind agent task** and **Expected side effects** separately, and declare **Preconditions** (local files on disk, mocked records, git branches, and repository permissions) in one place.

![The dedicated Scenarios workbench showing Gherkin acceptance criteria, blind agent task, expected side effects, Preconditions with files on disk and mocked records, and a timeline frame strip.](docs/screenshots/scenarios-editor.webp)

</details>

<details>
<summary>Catch Primer issues and script breakages live</summary>

**Review** runs continuously as you edit and lights an unread red dot on the **Review** tab whenever unacknowledged issues appear. Each Primer finding shows what was graded, an **Actual vs Expected (Primer)** diff, and an **Acknowledge** flow for intentional deviations or grading false positives. **Compatibility with existing scripts** compares non-interactive output against a saved baseline (here, `142` changed from a JSON number to `"142"`).

![The Review tab with an unread red indicator, Primer Actual vs Expected diff cards with Acknowledge actions, and a script compatibility diff catching a JSON number turning into a string.](docs/screenshots/stdout-diff.webp)

</details>

<details>
<summary>Test whether an agent finds the command</summary>

**Evals** runs a proposed command or implementation against each scenario and shows **Preconditions** alongside expectations in run details. Use the top-right **History** and **Settings** icons to inspect past runs or access agent-managed fixtures and repository scenarios. In this [scripted local example](evals/testdata/controls/model.mjs), `gh api` created the requested handoff: **Task passed**, while **Route failed** because the proposed `gh handoff create` was never used.

![Run details showing Task passed and Route failed, with the API write and readback in the command timeline.](docs/screenshots/eval-route.webp)

</details>

Share an SVG or PNG for visual review. [Export a handoff ZIP](.github/extensions/cli-design-studio/README.md#save-and-hand-off) for the full editable design, including hidden elements, preconditions, and fixtures.

[Canvas-only install](docs/development.md#canvas-only-install) · [Eval runbook](evals/running-evals.md) · [Development](docs/development.md) · [MIT license](LICENSE)
