import { componentLabels, componentOutput } from "./components.mjs";
import { escape as e } from "./terminal.mjs";

const row = (kind, option, i, selected, checked) => `<div class="choice-row">
  <input type="radio" name="choice-cursor" aria-label="Select option ${i + 1}" ${selected ? "checked" : ""}>
  ${kind === "multi" ? `<input type="checkbox" name="choice-check" aria-label="Check option ${i + 1}" ${checked ? "checked" : ""}>` : ""}
  <input name="choice-label" aria-label="Option ${i + 1}" value="${e(option)}" required maxlength="2048">
  <button type="button" data-choice-remove aria-label="Remove option ${i + 1}">×</button></div>`;
function cells(p) {
  return `<div class="cell-scroll"><table class="cell-grid"><thead><tr>${p.columns.map((c, i) => `<th><input aria-label="Column ${i+1} name" value="${e(c)}" maxlength="2048" required><button type="button" data-grid="remove-column" data-i="${i}" aria-label="Remove column ${i+1}" ${p.columns.length === 1 ? "disabled" : ""}>×</button></th>`).join("")}<th></th></tr></thead>
    <tbody>${p.rows.map((r,j) => `<tr>${r.map((v,i)=>`<td><input aria-label="Row ${j+1}, column ${i+1}" value="${e(v)}" maxlength="2048"></td>`).join("")}<td><button type="button" data-grid="remove-row" data-i="${j}" aria-label="Remove row ${j+1}">×</button></td></tr>`).join("")}</tbody></table></div>
    <div class="actions"><button type="button" data-grid="row"${p.rows.length === 128 ? " disabled" : ""}>Add row</button><button type="button" data-grid="column"${p.columns.length === 16 ? " disabled" : ""}>Add column</button></div>`;
}
export function componentFields(kind, p) {
  const fields = Object.keys(p).filter(k => !["options", "selected", "checked", "columns", "rows"].includes(k)).map(k =>
    k === "defaultYes" ? `<label>Default answer<select name="prop-${k}"><option value="false"${p[k] ? "" : " selected"}>No</option><option value="true"${p[k] ? " selected" : ""}>Yes</option></select></label>` :
      `<label>${e(componentLabels[k])}<input name="prop-${k}" value="${e(p[k])}" maxlength="2048"${k === "initial" ? "" : " required"}></label>`).join("");
  return `<div data-component="${e(kind)}">${fields}${p.options ? `<fieldset class="choices"><legend>Options</legend><div class="choice-list">${
    p.options.map((o, i) => row(kind, o, i, p.selected === i, p.checked?.includes(i))).join("")}</div><button type="button" data-choice-add>Add option</button></fieldset>` : ""}
    ${p.columns ? `<fieldset class="table-values"><legend>Table cells</legend><div class="grid-editor">${cells(p)}</div></fieldset>` : ""}
    <p class="component-error" role="status"></p></div>`;
}
export function readComponent(root) {
  const p = {};
  for (const n of root.querySelectorAll("[name^=prop-]")) {
    const k = n.name.slice(5);
    p[k] = k === "defaultYes" ? n.value === "true" : n.value;
  }
  const grid = root.querySelector(".cell-grid");
  if (grid) {
    p.columns = [...grid.querySelectorAll("th input")].map(n=>n.value);
    p.rows = [...grid.querySelectorAll("tbody tr")].map(r=>[...r.querySelectorAll("input")].map(n=>n.value));
  }
  const list = root.querySelector(".choice-list");
  if (list) {
    const rows = [...list.children]; p.options = rows.map(r => r.querySelector("[name=choice-label]").value);
    p.selected = rows.findIndex(r => r.querySelector("[name=choice-cursor]").checked);
    if (root.dataset.component === "multi") p.checked = rows.flatMap((r, i) => r.querySelector("[name=choice-check]").checked ? [i] : []);
  }
  return p;
}
export function editTable(button) {
  const root = button.closest("[data-component]"), grid = root.querySelector(".grid-editor"), p = readComponent(root);
  const i = Number(button.dataset.i), action = button.dataset.grid;
  if (action === "column" && p.columns.length < 16) { p.columns.push(""); p.rows.forEach(r => r.push("")); }
  else if (action === "row" && p.rows.length < 128) p.rows.push(p.columns.map(() => ""));
  else if (action === "remove-column" && p.columns.length > 1) { p.columns.splice(i, 1); p.rows.forEach(r => r.splice(i, 1)); }
  else if (action === "remove-row") p.rows.splice(i, 1);
  grid.innerHTML = cells(p);
  const focus = action === "column" ? [...grid.querySelectorAll("th input")].at(-1) : action === "row" ? grid.querySelector("tbody tr:last-child input") : grid.querySelector("button[data-grid=row]");
  focus?.focus(); root.dispatchEvent(new Event("input", { bubbles: true }));
}
export function editChoices(button) {
  const root = button.closest("[data-component]"), list = root.querySelector(".choice-list");
  if (button.hasAttribute("data-choice-add")) {
    if (list.children.length >= 64) throw new Error("Use at most 64 options.");
    list.insertAdjacentHTML("beforeend", row(root.dataset.component, "", list.children.length, false, false));
    list.lastElementChild.querySelector("[name=choice-label]").focus();
  } else {
    if (list.children.length === 1) throw new Error("Keep at least one option.");
    const r = button.closest(".choice-row"), selected = r.querySelector("[type=radio]").checked;
    const next = r.nextElementSibling || r.previousElementSibling; r.remove();
    if (selected) next.querySelector("[type=radio]").checked = true;
    [...list.children].forEach((el, i) => { for (const n of el.querySelectorAll("[aria-label]")) n.setAttribute("aria-label", n.getAttribute("aria-label").replace(/\d+$/, String(i + 1))); });
    next.querySelector("[name=choice-label]").focus();
  }
  root.dispatchEvent(new Event("input", { bubbles: true }));
}
export function draftOutput(root) {
  const p = readComponent(root), error = root.querySelector(".component-error");
  try { const output = componentOutput(root.dataset.component, p); error.textContent = ""; return { ...output, props: p }; }
  catch (e) { error.textContent = e.message; return null; }
}

const permissions = ["", "READ", "TRIAGE", "WRITE", "MAINTAIN", "ADMIN"];
const effectiveSeed = (design, scenario) => scenario?.seed ?? design?.behaviorModel?.seed ?? null;

export function preconditionSummary(design, scenario) {
  const seed = effectiveSeed(design, scenario);
  const parts = [];
  if (seed?.files && Object.keys(seed.files).length) {
    const names = Object.keys(seed.files);
    parts.push(names.length === 1 ? `1 file (${names[0]})` : `${names.length} files`);
  }
  if (seed?.records) {
    for (const [resource, rows] of Object.entries(seed.records)) {
      if (Array.isArray(rows) && rows.length) parts.push(`${rows.length} ${resource}`);
    }
  } else if (scenario?.issues?.length) {
    parts.push(`${scenario.issues.length} issues`);
  }
  if (seed?.branches?.length) parts.push(seed.branches.length === 1 ? `branch ${seed.branches[0]}` : `${seed.branches.length} branches`);
  if (seed?.permission) parts.push(`${seed.permission.toLowerCase()} perm`);
  if (seed?.assets && Object.keys(seed.assets).length) {
    const n = Object.keys(seed.assets).length;
    parts.push(`${n} asset${n === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}

const fileRow = (path = "", content = "", tracked = true, i = 0) => `<div class="pre-row pre-file-row">
  <div class="pre-row-head">
    <input name="pre-file-path" aria-label="File ${i + 1} path" value="${e(path)}" placeholder="path/to/file.png" maxlength="256">
    <label class="pre-check"><input type="checkbox" name="pre-file-tracked"${tracked ? " checked" : ""}> Tracked</label>
    <button type="button" data-pre-act="remove-file" aria-label="Remove file ${i + 1}">×</button>
  </div>
  <input name="pre-file-content" aria-label="File ${i + 1} content" value="${e(content)}" placeholder="Synthetic file content or fixture data" maxlength="4096">
</div>`;

const recordRow = (resource = "issues", item = { number: 1, title: "", state: "OPEN" }, i = 0, wide = false) => {
  const { number = 1, title = "", state = "", ...extra } = item;
  const extraJson = Object.keys(extra).length ? JSON.stringify(extra) : "";
  if (wide) {
    return `<div class="pre-row pre-record-row pre-record-wide" data-extra="${e(extraJson)}">
      <input name="pre-rec-resource" aria-label="Record ${i + 1} collection" value="${e(resource)}" placeholder="issues" maxlength="64">
      <input name="pre-rec-number" type="number" min="1" step="1" aria-label="Record ${i + 1} number" value="${e(number)}" placeholder="#">
      <input name="pre-rec-title" aria-label="Record ${i + 1} title" value="${e(title)}" placeholder="Record title" maxlength="256">
      <input name="pre-rec-state" aria-label="Record ${i + 1} state" value="${e(state)}" placeholder="OPEN" maxlength="32">
      <button type="button" data-pre-act="remove-record" aria-label="Remove record ${i + 1}">×</button>
    </div>`;
  }
  return `<div class="pre-row pre-record-row" data-extra="${e(extraJson)}">
    <div class="pre-record-head">
      <input name="pre-rec-resource" aria-label="Record ${i + 1} collection" value="${e(resource)}" placeholder="issues" maxlength="64">
      <input name="pre-rec-number" type="number" min="1" step="1" aria-label="Record ${i + 1} number" value="${e(number)}" placeholder="#">
      <input name="pre-rec-state" aria-label="Record ${i + 1} state" value="${e(state)}" placeholder="OPEN" maxlength="32">
      <button type="button" data-pre-act="remove-record" aria-label="Remove record ${i + 1}">×</button>
    </div>
    <input name="pre-rec-title" aria-label="Record ${i + 1} title" value="${e(title)}" placeholder="Record title" maxlength="256">
  </div>`;
};

export function preconditionsFields(design, scenario, wide = false) {
  const own = Boolean(scenario.seed);
  const seed = effectiveSeed(design, scenario) ?? { records: {} };
  const files = Object.entries(seed.files ?? {}).map(([path, content]) => ({
    path, content, tracked: seed.trackedFiles ? seed.trackedFiles.includes(path) : true,
  }));
  const records = Object.entries(seed.records ?? {}).flatMap(([resource, rows]) =>
    (Array.isArray(rows) ? rows : []).map(item => ({ resource, item })));
  const extras = {};
  for (const k of ["assets", "assetErrors", "issueFields"]) if (seed[k] !== undefined) extras[k] = seed[k];
  const extrasJson = Object.keys(extras).length ? JSON.stringify(extras, null, 2) : "";
  const filesBlock = `<fieldset class="pre-group"><div class="pre-group-head"><legend>Files on disk (${files.length})</legend><button type="button" data-pre-act="add-file">+ Add file</button></div>
      <div class="pre-list pre-files">${files.map((f, i) => fileRow(f.path, f.content, f.tracked, i)).join("") || '<p class="pre-empty">No files seeded on disk.</p>'}</div>
    </fieldset>`;
  const recordsBlock = `<fieldset class="pre-group"><div class="pre-group-head"><legend>Mocked records (${records.length})</legend><button type="button" data-pre-act="add-record">+ Add record</button></div>
      ${wide && records.length ? '<div class="pre-record-cols" aria-hidden="true"><span>Collection</span><span>#</span><span>Title</span><span>State</span><span></span></div>' : ""}
      <div class="pre-list pre-records">${records.map((r, i) => recordRow(r.resource, r.item, i, wide)).join("") || '<p class="pre-empty">No mocked records.</p>'}</div>
    </fieldset>`;
  const envBlock = `<div class="pre-inline">
      <label>Git branches<input name="pre-branches" value="${e((seed.branches ?? []).join(", "))}" placeholder="main, feat/demo"></label>
      <label>Repository permission<select name="pre-permission">${permissions.map(v => `<option value="${v}"${(seed.permission ?? "") === v ? " selected" : ""}>${v || "Default"}</option>`).join("")}</select></label>
    </div>`;
  const advancedBlock = `<details class="pre-advanced"${extrasJson ? " open" : ""}><summary>Advanced assets &amp; fields (JSON)</summary>
      <label>Assets, upload errors, or issue fields (optional JSON)<textarea name="pre-extras" rows="3" class="code" spellcheck="false" placeholder='{"assets":{"diagram.png":"00000000-0000-4000-8000-000000000001"}}'>\n${e(extrasJson)}</textarea></label>
    </details>`;
  return `<section class="preconditions-box${wide ? " pre-wide" : ""}" data-preconditions data-override="${own}" data-inherited="${Boolean(!own && design.behaviorModel?.seed)}">
    <div class="preconditions-head">
      <div><h3>Preconditions (Starting state)${wide ? ` <span class="spec-pill${own ? " signal" : ""}">${own ? "Scenario override" : design.behaviorModel?.seed ? "Design defaults" : "None"}</span>` : ""}</h3>
      <p class="hint">${own ? "Scenario starting state override." : design.behaviorModel?.seed ? "Inherited from design defaults. Edit below to override for this scenario." : "Declare files, mocked records, or branches needed before the command runs."}</p></div>
      ${own ? '<button type="button" class="plain" data-pre-act="reset-preconditions">Use design defaults</button>' : ""}
    </div>
    ${wide ? `<div class="pre-columns"><div class="pre-col">${filesBlock}${envBlock}</div><div class="pre-col">${recordsBlock}${advancedBlock}</div></div>`
      : `${filesBlock}${recordsBlock}${envBlock}${advancedBlock}`}
  </section>`;
}

export function readPreconditions(root) {
  if (!root || root.dataset.override !== "true") return undefined;
  if (root.dataset.cleared === "true") return null;
  const files = {}, tracked = [];
  let hasUntracked = false;
  for (const row of root.querySelectorAll(".pre-file-row")) {
    const path = row.querySelector("[name=pre-file-path]").value.trim();
    if (!path) continue;
    files[path] = row.querySelector("[name=pre-file-content]").value;
    if (row.querySelector("[name=pre-file-tracked]").checked) tracked.push(path);
    else hasUntracked = true;
  }
  const records = {};
  for (const row of root.querySelectorAll(".pre-record-row")) {
    const resource = row.querySelector("[name=pre-rec-resource]").value.trim();
    const numRaw = row.querySelector("[name=pre-rec-number]").value.trim();
    if (!resource || !numRaw) continue;
    const extra = row.dataset.extra ? JSON.parse(row.dataset.extra) : {};
    const entry = { ...extra, number: Number(numRaw) };
    const title = row.querySelector("[name=pre-rec-title]").value;
    const state = row.querySelector("[name=pre-rec-state]").value.trim();
    if (title) entry.title = title;
    if (state) entry.state = state;
    (records[resource] ??= []).push(entry);
  }
  const branches = root.querySelector("[name=pre-branches]").value.split(",").map(s => s.trim()).filter(Boolean);
  const permission = root.querySelector("[name=pre-permission]").value;
  const extrasRaw = root.querySelector("[name=pre-extras]").value.trim();
  const extras = extrasRaw ? JSON.parse(extrasRaw) : {};
  const hasAnything = Object.keys(files).length || Object.keys(records).length || branches.length || permission || Object.keys(extras).length;
  if (!hasAnything) return null;
  return {
    records,
    ...(Object.keys(files).length ? { files } : {}),
    ...(Object.keys(files).length && hasUntracked ? { trackedFiles: tracked } : {}),
    ...(branches.length ? { branches } : {}),
    ...(permission ? { permission } : {}),
    ...extras,
  };
}

export function editPreconditions(button) {
  const root = button.closest("[data-preconditions]");
  if (!root) return;
  const action = button.dataset.preAct;
  root.dataset.override = "true";
  delete root.dataset.cleared;
  if (action === "reset-preconditions") {
    root.dataset.cleared = "true";
    root.querySelector(".pre-files").innerHTML = "";
    root.querySelector(".pre-records").innerHTML = "";
    root.querySelector("[name=pre-branches]").value = "";
    root.querySelector("[name=pre-permission]").value = "";
    root.querySelector("[name=pre-extras]").value = "";
  } else if (action === "add-file") {
    const list = root.querySelector(".pre-files");
    list.querySelector(".pre-empty")?.remove();
    list.insertAdjacentHTML("beforeend", fileRow("", "", true, list.querySelectorAll(".pre-file-row").length));
    list.lastElementChild.querySelector("[name=pre-file-path]").focus();
  } else if (action === "remove-file") {
    button.closest(".pre-file-row")?.remove();
  } else if (action === "add-record") {
    const list = root.querySelector(".pre-records");
    list.querySelector(".pre-empty")?.remove();
    const wide = root.classList.contains("pre-wide");
    const nextNum = Math.max(0, ...[...list.querySelectorAll("[name=pre-rec-number]")].map(n => Number(n.value) || 0)) + 1;
    list.insertAdjacentHTML("beforeend", recordRow("issues", { number: nextNum, title: "", state: "OPEN" }, list.querySelectorAll(".pre-record-row").length, wide));
    list.lastElementChild.querySelector("[name=pre-rec-title]").focus();
  } else if (action === "remove-record") {
    button.closest(".pre-record-row")?.remove();
  }
  root.dispatchEvent(new Event("input", { bubbles: true }));
}
