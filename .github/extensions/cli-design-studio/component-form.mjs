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
