# Hand off a design

Use the smallest artifact that answers the request. For visual-only sharing,
use SVG, PNG or MP4. HTML, JSON and the implementation ZIP include the whole
editable design: hidden layers, baselines, fixture responses and seeded file
contents. Hiding a layer does not redact it. Export locally first.
`export_design` takes `id`, `revision` and
`format`; its result includes a local `path`, a panel `download` and `bytes`.
Do not treat a panel download URL as a public or permanent link.

| Requested artifact | Format and scope |
|---|---|
| Editable source, acceptance criteria, or self-contained review | `json`, `feature`, or `html`: whole design |
| Machine contracts and terminal spec for implementation | `zip`: whole design, including `spec.yaml` and `contracts.json` |
| A frame or one scenario's playback | `svg` or `png`: supply the frame's `scenario`, `step` and `mode`. `mp4`: select the scenario. PNG needs local Chrome/Chromium; MP4 also needs FFmpeg. |

## What the receiving agent should read

1. Start with `README.md` and `acceptance.feature` for intent and expected
   effects. `design.json` is the editable source of truth for this revision.
2. Use `storyboard.json`, `spec.yaml` and the referenced files in `frames/`
   for ordered inputs and expected screens. The YAML is written in JSON form.
   In it, `send: "\n"` is Enter and absence of `exit_code` is a pending frame.
   Do not execute design input as a shell script.
3. Use `contracts.json` for exact piped stdout, stderr and exits, including
   empty streams and final newlines. `review.json` gives the mechanical Primer
   findings and baseline comparison. Check provenance: a mockup is not an
   observed run of the implementation.
4. Identify unresolved decisions or unverified platforms. Test the implementation
   against the agreed revision and independent starting facts. Do not treat
   the proposed behavior model as the product implementation.

After exporting, check that `design.json` in the ZIP has the expected ID and
revision. Inspect at least one `contracts.json` frame and its corresponding
spec step. To reopen a ZIP or exported issue HTML use `import_handoff`; for
editable JSON use `import_design`. When a local revision diverges, import as
a copy if requested rather than overwriting either design. The importer does
not rebuild the design from `spec.yaml`. Trial logs and cleanup receipts are
not included in exports.

## Issue artifacts are a separate operation

Only when requested, use `prepare_issue` with the current version and the
full HTTPS issue URL. Review the destination, visibility and exact HTML,
including the embedded editable design, fixture data and links. Keep private
sources and credentials out of anything public. A preview is not permission
to publish. After the user approves that destination and content, use
`save_to_issue` with the preview's token, the same version and `approved: true`.
For a `PUBLIC` preview, also set `publicSourceReviewed: true` only after the
user approves making **the full editable source** public on that specific issue.
Approval to share a visual mockup is not approval to share hidden layers or
fixture contents. Use a frame snapshot instead if that was the request.
If anything changes, preview again. If a write is unconfirmed, inspect the
destination before doing anything else; do not retry an uncertain create.
