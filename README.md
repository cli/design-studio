# CLI Design Studio

Design `gh` commands in the GitHub Copilot desktop app. Preview prompts and piped output, then let an agent try a command before you implement it.

**[Install in Copilot](#install-in-the-copilot-app)** · [Editor guide](.github/extensions/cli-design-studio/README.md)

<picture>
  <source media="(max-width: 600px)" srcset="docs/screenshots/editor-mobile.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.webp">
  <img src="docs/screenshots/editor-light.webp" width="1280" alt="Studio previews gh issue list with six fictional garden issues and color-coded labels.">
</picture>

## Install in the Copilot app

1. **Customize → + Add → Manage marketplaces…**: add `cli/design-studio` as the **Marketplace source**.
2. **+ Add → Plugin…**: enter `cli-design-studio@design-studio` in **Name** and click **Install**.
3. In a new session, ask Copilot to **open CLI Design Studio**.

## Try it

Choose **New design → Interactive draft pull request**. Select **Choose how to submit**, edit an option in **Properties**, and save. Press **Play** to preview `gh pr create` without opening a pull request.

![A draft pull request storyboard with Draft selected in the terminal and in Properties. The four frames appear in the timeline below.](docs/screenshots/draft-prompt.webp)

Start blank or [import Gherkin](.github/extensions/cli-design-studio/skills/cli-design-studio/references/authoring.md). Drag elements onto a frame and compare **Terminal**, **stdout**, and **stderr**.

<details>
<summary>Catch a change that breaks scripts</summary>

**Review** checks a design against the [CLI Primer](https://github.com/cli/cli/blob/trunk/docs/primer/README.md) and compares output with a baseline. Here, `12` became `"12"` on stdout. Both are valid JSON; only one is a number.

![The compatibility report shows the number field changing from a JSON number to a string, with before and after stdout.](docs/screenshots/stdout-diff.webp)

</details>

<details>
<summary>Test whether an agent finds the command</summary>

**Evals** tests a proposed command or its implementation. In this [scripted local example](evals/testdata/controls/model.mjs), `gh api` created the requested handoff. **Task passed**, but **Route failed**: the proposed `gh handoff create` was never used.

![Run details show Task passed and Route failed, with the API write and readback in the command timeline.](docs/screenshots/eval-route.webp)

</details>

Share an SVG or PNG for a visual review. [Export a handoff ZIP](.github/extensions/cli-design-studio/README.md#save-and-hand-off) for the full editable design, including hidden layers and fixtures.

[Canvas-only install](docs/development.md#canvas-only-install) · [Eval runbook](evals/running-evals.md) · [Development](docs/development.md) · [MIT license](LICENSE)
