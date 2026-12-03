import { escape as e } from "./terminal.mjs";
import { graderLabel, graderName } from "./eval-help.mjs";

const states = { queued: "Queued", running: "Running", passed: "Passed", failed: "Failed", blocked: "Not graded",
  error: "Not graded", cancelled: "Stopped", unconfirmed: "Unconfirmed", none: "Not run" };
const methods = { harness: "Agent eval", replay: "Previous CLI replay", storyboard: "Previous storyboard simulation" };
const noun = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mark = s => `<span class="eval-state" data-grade="${e(s)}">${e(states[s] ?? s)}</span>`;
const when = iso => e(new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }));
const canInspect = u => u?.run && (u.hasLog || u.status !== "running");
const detailsButton = (u, title) => canInspect(u) ? `<button type="button" data-eval-details="${e(u.run)}" aria-label="View details for ${e(title)}">View details</button>` : "";
function outcome(u) {
  const grades = u.graders ?? [];
  let brief = "";
  if (grades.length) {
    const failed = grades.filter(g => g.passed === false);
    const passed = grades.filter(g => g.passed === true).length;
    brief = passed === grades.length ? `${passed > 1 ? "All " : ""}${noun(passed,"grader")} passed.` : `${passed} of ${noun(grades.length,"grader")} passed.`;
    if (failed.length) brief += " Failed: " + failed.map(g => {
      const name = g.graderType ?? g.name;
      return graderLabel(name, "", graderName(name));
    }).join(", ") + ".";
  }
  const reason = u.status !== "passed" && typeof u.message === "string" && u.message.trim();
  // Preflight and older checks can have a diagnostic but no saved trial to open.
  const inlineReason = reason && !canInspect(u) && (brief || reason.includes("\n") || reason.length > 160);
  if (!brief && reason && !inlineReason) {
    const first = reason.split("\n")[0];
    brief = e(first.length > 160 ? first.slice(0,157) + "…" : first);
  }
  return `${brief ? `<p class="eval-outcome"${u.run ? ` data-check-run="${e(u.run)}"` : ""}>${brief}</p>` : ""}
    ${inlineReason ? `<details class="eval-reason"><summary>Reason</summary><pre>${e(reason)}</pre></details>` : ""}`;
}
function counts(s) {
  const c = s.counts;
  return [`${c.passed} passed`, `${c.failed} failed`, ...["blocked", "cancelled", "unconfirmed", "running", "queued"]
    .filter(k => c[k]).map(k => `${c[k]} ${states[k].toLowerCase()}`)].join(" · ");
}
export function evalScreen(state, suites, trials, setup) {
  const { design, revision, view } = state;
  const target = view.evalTarget ?? "design", reference = view.evalBase ?? 0;
  const matching = suites.filter(s => s.revision === revision && s.method === "harness" && (s.target ?? "implementation") === target && (s.referenceRevision ?? 0) === reference);
  const latest = matching[0], active = suites.find(s => s.status === "running"), busy = setup.busy;
  const recent = new Map();
  for (const s of matching) for (const row of s.rows) if (!recent.has(row.scenario)) recent.set(row.scenario, { row, suite: s });
  const scenarios = design.scenarios.map(s => ({id:s.id,title:s.title,frames:s.steps.length}));
  for (const {row} of recent.values()) if (!scenarios.some(s=>s.id === row.scenario)) scenarios.push({id:row.scenario,title:row.title,frames:row.frames,removed:true});
  const totals = {};
  for (const s of scenarios) { const status = recent.get(s.id)?.row.status ?? "none"; totals[status] = (totals[status] ?? 0) + 1; }
  const summary = [`${totals.passed ?? 0} of ${scenarios.length} passed`, `${totals.failed ?? 0} failed`,
    ...["blocked", "cancelled", "unconfirmed", "running", "queued", "none"].filter(k => totals[k]).map(k => `${totals[k]} ${states[k].toLowerCase()}`)].join(" · ");
  const lock = busy ? 'disabled title="Another eval is running"' : "";
  const chosen = design.scenarios.find(s => s.id === view.scenario), frame = chosen.steps.find(f => f.id === view.step);
  const scope = s => s.scope === "all" ? "All scenarios" : s.rows[0].title;
  return `<div class="eval-workspace"><section aria-labelledby="eval-title"><div class="eval-title"><div><h2 id="eval-title">Scenario evals</h2>
    <p class="hint">Revision ${revision} · ${noun(design.scenarios.length, "scenario")}</p></div>
    <button class="primary" data-act="eval-all" ${lock}>Run all scenarios</button></div>
    <div class="eval-target"><label>Run against <select id="eval-target"><option value="design"${target === "design" ? " selected" : ""}>Design</option><option value="implementation"${target === "implementation" ? " selected" : ""}>Implementation</option></select></label>
    <label>Scenario expectations <select id="eval-base"><option value="0">Current revision</option>${(state.evalHistory ?? []).map(r => `<option value="${r.revision}"${r.revision === reference ? " selected" : ""}>Freeze at r${r.revision} · ${e(r.label)}</option>`).join("")}</select></label></div>
    <p class="eval-description">${target === "design" ? "Can an agent discover the proposed interface? Designed commands and existing CLI commands can share one local repository. No live GitHub repository is used." : "Can an agent use the implementation? It gets the selected GitHub CLI with local fixture data, without the proposed commands installed."} Each scenario has one eval.</p></section>
    <section aria-labelledby="results-title"><div class="eval-title"><h3 id="results-title">Scenario results</h3>
    ${active ? `<button data-eval-stop="${e(active.id)}"${active.counts.queued ? "" : " disabled"}>Stop queued trials</button>` : ""}</div>
    <p class="eval-summary" role="status">${latest ? `<strong>${e(summary)}</strong><br><span class="hint">Latest run: ${e(scope(latest))} · ${e(latest.phase)} · ${when(latest.started)}</span>`
      : "No agent evals for this revision yet."}</p>
    ${busy && !active ? '<p class="hint">Another eval is running in this studio.</p>' : ""}
    ${active?.phase === "Preparing runner" ? '<p class="hint">Run details appear as each scenario starts.</p>' : ""}
    ${trials.filter(t => t.status === "running" && t.hasLog).map(t => `<p>${e(t.scenario)} ${detailsButton({...t,run:t.id},t.scenario)}</p>`).join("")}
    <div class="eval-rows">${scenarios.map(s => {
      const { suite, row } = recent.get(s.id) ?? {};
      const unit = row?.units[0], live = unit?.status === "running" && canInspect(unit);
      return `<div class="eval-item"><details data-disclosure="scenario-${e(s.id)}"><summary>
        <span class="eval-identity"><strong>${e(s.title)}</strong><small>${noun(s.frames, "frame")}${s.removed ? " · Removed from design" : ""}${reference && row ? ` · Expectations r${row.contractRevision}` : ""}</small></span>${mark(row?.status ?? "none")}</summary>
        <div class="eval-detail">${unit ? `<p class="hint">Last run ${when(suite.started)}</p>${outcome(unit)}` : "<p>Run this scenario to see its grade.</p>"}
        <div class="eval-actions">${live ? "" : detailsButton(unit,s.title)}${s.removed ? "" : `<button class="plain" data-eval-edit="${e(s.id)}">Edit scenario</button>`}</div></div></details>
        ${live ? `<span class="eval-one">${detailsButton(unit,s.title)}</span>` :
          `<button class="eval-one" data-eval-one="${e(s.id)}" aria-label="Run ${e(s.title)}" ${lock}>Run</button>`}</div>`;
    }).join("")}</div></section>
    <details class="eval-fold" data-disclosure="history"><summary>Run history${suites.length || trials.length ? ` (${suites.length + trials.length})` : ""}</summary>
    ${suites.map(s => `<details class="eval-history" data-disclosure="run-${e(s.id)}"><summary>${e(scope(s))} · ${s.method === "harness" ? s.target === "design" ? "Design" : "Implementation" : e(methods[s.method])} · r${s.revision} · ${when(s.started)}</summary>
      <p>${e(counts(s))}</p><p class="hint">${s.method === "harness" ? `${s.target === "design" ? "Design" : "Implementation"} · ` : ""}${s.referenceRevision ? `Contracts frozen at r${s.referenceRevision} · ` : ""}${s.model ? `Model: ${e(s.model)}` : "No model"}${s.maxConcurrency ? ` · Concurrency limit: ${s.maxConcurrency}` : ""}</p>
      ${s.rows.map(r => `<h3>${e(r.title)} ${mark(r.status)}</h3>${r.units.map(u =>
        `${s.method === "harness" ? "" : `<p>${e(u.title)}${u.mode ? ` · ${u.mode === "tty" ? "Terminal" : "Pipe"}` : ""}${r.units.length>1 ? ` · ${mark(u.status)}` : ""}</p>`}
        ${outcome(u)}${detailsButton(u,r.title)}`).join("")}`).join("")}</details>`).join("")}
    ${trials.map(t => `<details class="eval-history" data-disclosure="trial-${e(t.id)}"><summary>${e(t.kind || "Trial")} · ${e(t.scenario)} · ${e(states[t.status] ?? t.status)} · r${t.revision}</summary>
      ${outcome({...t,run:t.id,message:t.error || t.verdict?.evidence})}${detailsButton({...t,run:t.id},t.scenario)}</details>`).join("")}
    ${suites.length || trials.length ? "" : "<p>No runs yet.</p>"}</details>
    <details class="eval-fold" data-disclosure="options"><summary>Run options</summary>
    <div class="eval-settings"><div><h3>Model account</h3><p>${setup.access.modelEnabled ? setup.access.modelSource === "gh" ? "Using your GitHub CLI login for model calls." : "Using a separate model credential." : "Your first agent run will offer to use your GitHub CLI login."}</p></div>
    <div><button data-act="model-account">${setup.access.modelEnabled ? "Change account" : "Choose account"}</button>${setup.access.modelEnabled ? ' <button data-act="model-off">Disable model access</button>' : ""}</div>
    <div><label for="eval-concurrency">Max eval concurrency</label><p id="concurrency-hint">Maximum scenarios running at once in the next local run. Live GitHub trials run one at a time.</p></div>
    <form id="concurrency-form"><input id="eval-concurrency" name="maxConcurrency" type="number" min="1" step="1" required value="${setup.maxConcurrency}" aria-describedby="concurrency-hint">
    <button type="submit">Save limit</button></form></div></details>
    <details class="eval-fold" data-disclosure="advanced"><summary>Fixtures and repository scenarios</summary>
    <p>Edit the synthetic data independently of the expected result.</p>
    <label>Scenario <select id="eval-scenario">${design.scenarios.map(s => `<option value="${e(s.id)}"${s.id === chosen.id ? " selected" : ""}>${e(s.title)}</option>`).join("")}</select></label>
    <label>Frame <select id="mock-frame">${chosen.steps.map(f => `<option value="${e(f.id)}"${f.id === frame.id ? " selected" : ""}>${e(f.title)}</option>`).join("")}</select></label>
    <div class="actions"><button data-act="check-fixture">Check fixture</button><button data-act="mock-fixture">Edit API fixture…</button></div>
    <h3>Checked-in event scenarios</h3><p>Use the same agent harness with the repository’s event fixtures and graders. The default backend is local.</p>
    <div class="actions"><button data-act="event-mock" ${lock}>Run repository scenario…</button></div>
    <p>${setup.access.live ? `Authorized live sandbox: github.com/${e(setup.access.live.organization)}.` : "Live GitHub is off. It needs a separately authorized private sandbox."}</p>
    <div class="actions"><button data-act="access-live">${setup.access.live ? "Disable live trials" : "Authorize sandbox…"}</button>
    ${setup.access.live ? `<button data-act="event-eval" ${lock}>Run on live GitHub…</button>` : ""}</div></details></div>`;
}
