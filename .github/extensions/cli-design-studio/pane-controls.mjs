import { panels, panelGroup, paneVisible } from "./panes.mjs";

const $ = s => document.querySelector(s);
const clamp = (n, min, max) => Math.min(max, Math.max(min, Math.round(n)));
const gutter = 7, header = 32;
const dividers = {
  tools: ["Editing tools", "tool-dock"], rail: ["Storyboard and toolbox", "left-dock"],
  board: ["Storyboard", "board"], dock: ["Layers and inspector", "right-dock"],
  layers: ["Layers", "layers-pane"], timeline: ["Scenario timeline", "timeline-pane"],
};
const labels = { toolsOpen: "tools", layersOpen: "layers", inspectorOpen: "inspector", timeline: "timeline" };

export function installPaneControls({ view, compact, stacked, commit, blocked }) {
  let drag, preview;
  const workspace = $(".workspace"), tracks = new Map();
  function sync() {
    const saved = view(); if (!saved) return;
    const v = { ...saved, ...preview }, narrow = compact.matches, below = stacked.matches;
    const board = v.boardOpen ?? !narrow, toolbox = v.toolboxOpen ?? !narrow;
    const focus = document.activeElement;
    const shown = {};
    for (const [id, panel] of Object.entries(panels)) {
      shown[id] = paneVisible(v, id);
      const el = document.getElementById(panel.node);
      if (el) el.hidden = !shown[id];
      $(`[data-menu-cmd="panel-${id}"]`)?.setAttribute("aria-checked", String(shown[id] && !!el && v.tab !== "evals"));
      const close = $(`[data-pane-close="${id}"]`);
      if (close) close.hidden = !shown[id] || Boolean(panel.open && !(v[panel.open] ?? !narrow));
    }
    const groupLabel = $('[data-menu-cmd="toggle-panels"] span');
    if (groupLabel) groupLabel.textContent = panelGroup(v).label;
    const rail = $("#left-dock"), right = $("#right-dock");
    rail.hidden = !shown.board && !shown.toolbox;
    if (right) right.hidden = !shown.layers && !shown.inspector;
    const railFolded = !(shown.board && board || shown.toolbox && toolbox);
    const dockFolded = !(shown.layers && v.layersOpen || shown.inspector && v.inspectorOpen);
    if ($("#board").open !== board) $("#board").open = board;
    if ($("#toolbox").open !== toolbox) $("#toolbox").open = toolbox;
    const body = document.body;
    for (const [k, folded] of Object.entries({ tools: !v.toolsOpen, layers: !v.layersOpen, inspector: !v.inspectorOpen,
      timeline: !v.timeline, rail: railFolded, dock: dockFolded })) body.toggleAttribute(`data-fold-${k}`, folded);
    for (const toggle of workspace.querySelectorAll("[data-pane-toggle]")) {
      const k = toggle.dataset.paneToggle, open = v[k];
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", toggle.title = `${open ? "Collapse" : "Expand"} ${labels[k]}`);
    }

    // The same divider turns through 90 degrees when its dock moves above
    // or below the artboard. Save its two dimensions independently.
    function track(id, key, axis, sign, min, max, initial, fixed) {
      const el = $(`[data-divider="${id}"]`); if (!el) return 0;
      max = clamp(max, 1, 4096); min = clamp(min, 1, max);
      const n = fixed ?? clamp(v[key] ?? initial, min, max);
      const enabled = fixed === undefined && max > min;
      workspace.style.setProperty(`--${id}-size`, `${n}px`);
      workspace.style.setProperty(`--${id}-gap`, enabled ? `${gutter}px` : "0px");
      el.hidden = !enabled; el.tabIndex = enabled ? 0 : -1;
      el.setAttribute("role", "separator"); el.setAttribute("aria-controls", dividers[id][1]);
      el.setAttribute("aria-label", `Resize ${dividers[id][0]}`);
      el.setAttribute("aria-orientation", axis === "x" ? "vertical" : "horizontal");
      el.setAttribute("aria-valuemin", min); el.setAttribute("aria-valuemax", max);
      el.setAttribute("aria-valuenow", clamp(n, min, max)); el.setAttribute("aria-valuetext", `${n} pixels`);
      el.title = `Resize ${dividers[id][0]}. Drag or use the arrow keys.`;
      tracks.set(id, { key, axis, sign, min, max, n });
      return n;
    }
    const w = workspace.clientWidth, h = workspace.clientHeight;
    const toolWidth = track("tools", "toolsWidth", "x", 1, 40, 100, narrow ? 41 : 48, !shown.tools ? 0 : v.toolsOpen ? undefined : header);
    body.toggleAttribute("data-wide-tools", v.toolsOpen && toolWidth >= 74);
    track("rail", narrow ? "railHeight" : "railWidth", narrow ? "y" : "x", 1,
      narrow ? 76 : 150, narrow ? h * .34 : Math.min(520, (w - toolWidth) * .36),
      narrow ? Math.min(h * .25, 275) : clamp(w * .15, 162, 218), rail.hidden ? 0 : railFolded ? header : undefined);
    function inner(id, key, axis, span, first, second, min, otherMin, initial) {
      // Absent panes take no track; folded panes still have a header.
      track(id, key, axis, 1, min, span - gutter - otherMin, initial, first === null ? 0 : second === null ? span : first && second ? undefined :
        !first && !second ? Math.floor(span / 2) : !first ? header : Math.max(0, span - header));
    }
    const railSpan = narrow ? rail.clientWidth : rail.clientHeight;
    const boardContent = [...$("#board").children].reduce((height, n) => height + n.offsetHeight, 20);
    inner("board", narrow ? "boardWidth" : "boardHeight", narrow ? "x" : "y", railSpan, shown.board ? board : null, shown.toolbox ? toolbox : null,
      narrow ? 110 : 78, narrow ? 120 : 98, narrow ? railSpan * .48 : Math.min(railSpan * .42, boardContent));

    const editor = $(".editor");
    if (editor) {
      const span = below ? editor.clientHeight : editor.clientWidth;
      track("dock", below ? "dockHeight" : "dockWidth", below ? "y" : "x", -1, below ? 94 : 184,
        below ? Math.min(span * .58, span - 160) : Math.min(600, span - 245),
        below ? span / 2.65 : clamp(w * .21, 232, 300), right.hidden ? 0 : dockFolded ? header : undefined);
      const layersSpan = below ? right.clientWidth : right.clientHeight;
      inner("layers", below ? "layersWidth" : "layersHeight", below ? "x" : "y", layersSpan,
        shown.layers ? v.layersOpen : null, shown.inspector ? v.inspectorOpen : null,
        below ? 100 : 94, below ? 136 : 105, below ? layersSpan * .43 : Math.min(layersSpan * .38, 103 + $(".layers").children.length * 32));
      const stage = $(".stage");
      const reserved = $(".viewbar").offsetHeight + $(".metadata").offsetHeight + Math.min(96, stage.clientHeight * .25);
      track("timeline", "timelineHeight", "y", -1, 84, stage.clientHeight - reserved - gutter,
        $(".sequence .section-head").offsetHeight + (narrow ? 83 : 89), !shown.timeline ? 0 : v.timeline ? undefined : header);
    }
    if (focus?.closest("[hidden]")) $('[data-menu="Window"] .menu-trigger')?.focus({ preventScroll: true });
  }

  function end(save) {
    if (!drag) return;
    const { el, pointer, key, n, value } = drag;
    drag = preview = undefined;
    document.body.removeAttribute("data-resizing");
    if (el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer);
    if (save && value !== n) commit({ [key]: value });
    else sync();
  }
  workspace.addEventListener("pointerdown", ev => {
    const el = ev.target.closest("[data-divider]");
    if (!el || el.hidden || drag || !ev.isPrimary || ev.button !== 0 || blocked()) return;
    const t = tracks.get(el.dataset.divider);
    if (!t) return;
    ev.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(ev.pointerId);
    drag = { ...t, value: t.n, el, pointer: ev.pointerId, start: t.axis === "x" ? ev.clientX : ev.clientY };
    document.body.dataset.resizing = t.axis;
  });
  function move(ev) {
    if (!drag || drag.pointer !== ev.pointerId) return;
    const position = drag.axis === "x" ? ev.clientX : ev.clientY;
    drag.value = clamp(drag.n + (position - drag.start) * drag.sign, drag.min, drag.max);
    preview = { [drag.key]: drag.value }; sync();
  }
  workspace.addEventListener("pointermove", move);
  workspace.addEventListener("pointerup", ev => { if (drag?.pointer === ev.pointerId) { move(ev); end(true); } });
  for (const type of ["pointercancel", "lostpointercapture"]) document.addEventListener(type, ev => {
    if (drag?.pointer === ev.pointerId) end(false);
  });
  window.addEventListener("blur", () => end(false));
  document.addEventListener("keydown", ev => {
    if (drag && ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); end(false); return; }
    const el = ev.target.closest("[data-divider]"); if (!el || el.hidden || drag || blocked()) return;
    const t = tracks.get(el.dataset.divider), keys = t.axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const dir = keys.indexOf(ev.key);
    if (dir < 0 && !["Home", "End"].includes(ev.key)) return;
    ev.preventDefault(); ev.stopPropagation();
    const value = ev.key === "Home" ? t.min : ev.key === "End" ? t.max : clamp(t.n + (dir ? 1 : -1) * t.sign * (ev.shiftKey ? 32 : 8), t.min, t.max);
    if (value !== t.n) commit({ [t.key]: value });
  }, true);
  document.addEventListener("click", ev => {
    const close = ev.target.closest("[data-pane-close]");
    if (close && !blocked()) { commit({ [`${close.dataset.paneClose}Hidden`]: true }); return; }
    const button = ev.target.closest("[data-pane-toggle]"); if (!button || blocked()) return;
    const key = button.dataset.paneToggle; commit({ [key]: !view()[key] });
  });
  for (const query of [compact, stacked]) query.addEventListener("change", () => { end(false); sync(); });
  const observer = new ResizeObserver(sync); observer.observe(workspace);
  return { sync, active: () => Boolean(drag) };
}
