# CLI Design Studio

Design `gh` commands in a GitHub Copilot canvas before implementing them. Import Gherkin, edit terminal frames and output layers, check the design against the CLI Primer, and compare stdout, stderr and exit codes with an existing script contract. Export the result as an editable implementation handoff.

## Install in the Copilot app

### Whole plugin: canvas and named skill

1. In **Customize**, choose **+ Add → Manage marketplaces…**. Enter `cli/design-studio` in **Marketplace source** and click **Add**.
2. Choose **+ Add → Plugin…**. Enter `cli-design-studio@design-studio` in **Name** and click **Install**.
3. Start a new session and ask Copilot to **open CLI Design Studio**. Both the canvas and the `cli-design-studio` operator skill are available.

If you already installed the canvas separately, disable that copy under **Installed** so that only one Studio provider is active. Both use the same private design library.

### Canvas only

1. On GitHub, select a release tag or full commit and open the [canvas install folder](install/cli-design-studio-canvas). Copy the **folder URL**, not the repository URL or a link to `extension.mjs`.
2. In the GitHub Copilot desktop app, open **Install canvas extension**, paste the URL and choose **Install**. The canvas is available across workspaces on this device.
3. Ask Copilot to **open CLI Design Studio**. Approve the extension launch if prompted. Choose **Start tutorial** or open an example. The canvas advertises itself before launch so Copilot can find it again after a restart.

The folder URL has the form `https://github.com/cli/design-studio/tree/COMMIT/install/cli-design-studio-canvas`. Use the commit you reviewed. Do not install `.github/extensions/cli-design-studio` from the dialog: that is the development entrypoint. The editor, Primer checks and handoff export require no npm install, Go toolchain, `cli/cli` checkout or model quota.

The [operator guide](install/cli-design-studio-canvas/skills/cli-design-studio/SKILL.md), its five topic guides and the worked example ship with the canvas. An agent can read them with `get_operator_guide` on the open panel, without installing a skill. A folder install does not register a named skill at startup. For that optional feature, use Copilot's skill manager: `copilot skill add "${COPILOT_HOME:-$HOME/.copilot}/extensions/cli-design-studio-canvas/skills"`. A whole-plugin install declares the skill in `plugin.json` instead.

## Private data

Studio stores design revisions, exports and trial evidence under `$COPILOT_HOME/cli-design-studio/artifacts/`. Its installed runner and build cache live separately under `$COPILOT_HOME/cli-design-studio/runtime/`. `COPILOT_HOME` defaults to `~/.copilot`. Updating or sharing the install folder does not include either directory.

Studio starts its own library on first use and reopens it on later visits. It does not import or delete designs from earlier test installations.

ZIP, editable JSON and issue HTML contain the **whole design**, including hidden layers, baselines, fixture responses and seeded file contents. For a visual-only handoff, export SVG, PNG or MP4 instead. Publishing to an issue requires a separate preview and approval. A public destination also requires explicit approval to disclose the full editable source.

## Evaluate a design or implementation

| Target | What the agent gets |
|---|---|
| **Design** | A pinned `gh` with the proposed commands available. Supporting commands, including `gh api`, use the real CLI against the same local fixture. |
| **Implementation** | An unmodified build of that pin, or an executable you explicitly select. No design commands are injected. |

Open **Evals**. Each run confirmation starts with the model selected in your current Copilot session. Keep it or enter another ID available to your eval account. If the host cannot report a usable ID, the field is empty. The runner records the selection you approve; **Auto** is a routing choice, not a fixed model.

Missing fixture support is reported rather than sent to a live service. Model access and preparation downloads require separate consent. The fixture never receives your model token. Live event trials require an explicitly named, authorized organization; there is no default live destination.

For manual preparation, use macOS or Linux with Git, Node.js 22.14 or newer, npm and Go compatible with the [pinned CLI](script/upstream.json). Local evals also need working `sandbox-exec` or `bwrap`. Use this checkout in project mode. For a device install, run the following command and `cd` to the directory it prints instead:

```sh
node "${COPILOT_HOME:-$HOME/.copilot}/extensions/cli-design-studio-canvas/runtime.mjs" --path
```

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

The builder caches Git objects under `.studio-cache/` and compiles in a disposable directory. Without `--allow-downloads`, it requires a local source or cached pin plus cached Go dependencies. Only the Design build sees a Go overlay. It never writes to the upstream source checkout or patches production `gh`. See the [eval runbook](evals/running-evals.md) for fixtures, grading and controlled trials.

## Develop

Open this checkout as a trusted Copilot project to develop against the [editor sources](.github/extensions/cli-design-studio). Enable only one Studio provider in a session. The [eval harness](evals/README.md), [`ghmock`](script/ghmock) and [design adapter](evals/designcli) ship here; no production `gh` changes are required.

After changing runtime code or the operator skill, run `node script/package-canvas.mjs`. Review the generated install folder with the source changes. The packager reads tracked source paths, never a user installation. [`sources.json`](install/cli-design-studio-canvas/sources.json) lists the included paths and SHA-256 digests. Each text part contains base64-encoded, zlib-compressed JSON `[path, source]` pairs, not a binary or installed dependency. The loader verifies and restores the sources in the private runtime directory.

`node script/package-canvas.mjs --check` compares every decoded byte with the source and rejects stale activation manifests, stale guide files or unexpected files in the release folder. The [package check](.github/workflows/check-canvas.yml) also exercises a folder-only installation without credentials. Publish the **complete** folder at the reviewed revision. For clients supporting local plugin installation, the root `plugin.json` points to the same folder and skill. Install that plugin only from a clean checkout.

To update the upstream pin, review the new commit and startup code, update [`script/upstream.json`](script/upstream.json), and recheck both targets. Do not refresh the startup digest merely to bypass a mismatch.

```sh
node script/build-cli.mjs --target test
go -C script/ghmock test ./...
npm --prefix evals test
node --test .github/extensions/cli-design-studio/test/*.test.mjs
```

For browser regressions, follow the [WebKit and Chromium setup](.github/extensions/cli-design-studio/README.md#agent-controls-and-development). Ordinary tests use local fixtures, not a paid model or live GitHub repository. The CLI helpers and eval suite are derived from [GitHub CLI](https://github.com/cli/cli) under the [MIT license](LICENSE).
