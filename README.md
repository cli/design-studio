# CLI Design Studio

Design `gh` commands in a GitHub Copilot canvas before implementing them. Import Gherkin, edit terminal frames and output layers, check the design against the CLI Primer, and compare stdout, stderr and exit codes with an existing script contract. Export the result as an editable implementation handoff.

## Open the canvas

Open this checkout as a trusted project in a **canvas-capable GitHub Copilot app** with extensions enabled. Ask Copilot to “Open CLI design studio” and choose **Start tutorial** or an example. The editor, Primer checks and handoff ZIP do not require npm, Go, a GitHub login or a `cli/cli` checkout.

To make the canvas available in other projects, install the **whole fresh checkout** as a local plugin before installing dependencies or building binaries. Then open the canvas in the other project:

```sh
copilot plugin install /absolute/path/to/cli-design-studio
```

The [canvas](.github/extensions/cli-design-studio/README.md) and its [operator skill](.github/extensions/cli-design-studio/skills/cli-design-studio/SKILL.md) are bundled together. Copying just the extension directory omits the eval harness. Use project mode while developing: a local plugin install is a cached copy, not a live link to your edits. Project mode does not depend on support for direct plugin installs.

Designs and their history stay in `$COPILOT_HOME/extensions/cli-design-studio/artifacts/` (normally `~/.copilot/extensions/cli-design-studio/artifacts/`). Opening the standalone canvas with the same Copilot home reuses the library. Nothing imports it into Git. Publishing an issue artifact is a separate, previewed action.

## Evaluate a design or implementation

| Target | What the agent gets |
|---|---|
| **Design** | A pinned `gh` with the proposed commands available. Supporting commands, including `gh api`, use the real CLI against the same local fixture. |
| **Implementation** | An unmodified build of that pin, or an executable you explicitly select. No design commands are injected. |

Use **Evals** in the canvas. A modeled repository is not all of GitHub: missing fixture support is reported rather than sent to a live service. Model access and preparation downloads require separate consent. The fixture never receives your model token.

For manual preparation, use macOS or Linux with Git, Node.js 22.14 or newer, npm and Go compatible with the [pinned CLI](script/upstream.json). Local evals also need working `sandbox-exec` or `bwrap`. Run from this checkout:

```sh
# Read the pinned commit from an existing cli/cli clone; ignore uncommitted changes.
node script/build-cli.mjs --source /path/to/cli
# Alternatively, explicitly allow downloading the public pin and Go dependencies:
node script/build-cli.mjs --allow-downloads

# Optional: replace only the Implementation target with your own trusted build.
node script/build-cli.mjs --candidate /path/to/built/gh

go -C script/ghmock build -o "$PWD/bin/ghmock" .
bin/ghmock schemas update  # first-time download of public schemas
npm --prefix evals ci --ignore-scripts
npm --prefix evals run build
./run-evals --list
```

The builder caches Git objects under `.studio-cache/` and compiles in a disposable directory. Without `--allow-downloads`, it requires a local source or cached pin plus cached Go dependencies. Only the Design build sees a Go overlay. It never writes to the source checkout or patches production `gh`. Candidate selection applies to the Studio directory running the canvas. Use project mode to test a local build from your checkout, rather than a cached plugin copy. See the [eval runbook](evals/running-evals.md) for fixtures, grading and controlled trials.

## Develop

The [canvas entrypoint](.github/extensions/cli-design-studio/extension.mjs) registers the editor and agent actions. The [eval harness](evals/README.md), [`ghmock`](script/ghmock) and [design adapter](evals/designcli) ship in this repository. No changes need to land in `cli/cli`. To update the upstream pin, review the new commit and startup code, update the metadata and digest in [`script/upstream.json`](script/upstream.json), and recheck both targets. Do not refresh the digest merely to bypass a mismatch.

```sh
node script/build-cli.mjs --target test
go -C script/ghmock test ./...
npm --prefix evals test
node --test .github/extensions/cli-design-studio/test/*.test.mjs
```

For browser regressions, follow the [WebKit and Chromium setup](.github/extensions/cli-design-studio/README.md#agent-controls-and-development). Ordinary tests use local fixtures, not a paid model or live GitHub repository. The CLI helpers and eval suite are derived from [GitHub CLI](https://github.com/cli/cli) under the [MIT license](LICENSE).
