import { panels } from "./panes.mjs";

export const instruments = [
  ["move", "Move", "V", "Select and drag elements"],
  ["type", "Type", "T", "Click text to edit it, or click the artboard to add text"],
  ["hand", "Hand", "H", "Drag to pan the artboard"],
  ["zoom", "Zoom", "Z", "Click to zoom in; Option or Alt-click to zoom out"],
];
export const zooms = ["25", "50", "75", "100", "125", "150", "200"];
const menus = {
  File: [["New design…", "new"], ["Open local design", "library"], ["Import…", "import"], ["Save changes", "save", "⌘ S"],
    ["Export handoff…", "exports"], ["Save to issue…", "issue"]],
  Edit: [["Undo", "undo", "⌘ Z"], ["Redo", "redo", "⇧ ⌘ Z"], ["Copy element", "copy-layer", "⌘ C"],
    ["Paste element", "paste-layer", "⌘ V"], ["Revision history", "show-history"]],
  Element: [["New text element", "add-text"], ["Rename…", "rename-layer"], ["Duplicate", "duplicate", "⌘ D"],
    ["Show or hide", "visibility"], ["Lock or unlock", "lock"], ["Move up", "up", "["], ["Move down", "down", "]"], ["Remove…", "remove"]],
  View: [["Zoom in", "zoom-in", "+"], ["Zoom out", "zoom-out", "−"], ["Fit artboard", "fit", "⌘ 0"], ["Actual size", "actual", "⌘ 1"],
    ["Show or hide rulers", "rulers"], ["Show or hide timeline", "timeline"], ["Properties", "show-properties"], ["Reset pane layout", "reset-panes"]],
  Window: [...Object.entries(panels).map(([id, p]) => [p.label, `panel-${id}`]), ["Hide panels", "toggle-panels", "Tab"]],
  Help: [["Interactive tutorial…", "tutorial"], ["Keyboard shortcuts", "shortcuts"]],
};
export function installMenus(container, run, enabled) {
  const isApple = /Mac|iPhone|iPad/.test(navigator.platform);
  const keyName = s => isApple ? s : s.replace("⌘", "Ctrl").replace("⇧", "Shift");
  container.innerHTML = Object.entries(menus).map(([name, cmds]) =>
    `<div class="menu" data-menu="${name}"><button type="button" class="menu-trigger" aria-haspopup="menu" aria-expanded="false">${name}</button>
    <div role="menu" aria-label="${name}" hidden>${cmds.map(([label, cmd, key]) => `<button type="button" ${cmd.startsWith("panel-") ? 'role="menuitemcheckbox" aria-checked="true"' : 'role="menuitem"'} data-menu-cmd="${cmd}"><span>${label}</span>${key ? `<kbd>${keyName(key)}</kbd>` : ""}</button>`).join("")}</div></div>`).join("");
  let active;
  const close = focus => {
    if (!active) return;
    active.lastElementChild.hidden = true; active.firstElementChild.setAttribute("aria-expanded", "false");
    if (focus) active.firstElementChild.focus();
    active = null;
  };
  const open = menu => {
    close(false); active = menu; const list = menu.lastElementChild;
    for (const b of list.children) b.disabled = !enabled(b.dataset.menuCmd);
    list.hidden = false; menu.firstElementChild.setAttribute("aria-expanded", "true");
    list.querySelector("button:not(:disabled)")?.focus();
  };
  container.addEventListener("click", ev => {
    const btn = ev.target.closest("button"); if (!btn) return;
    ev.stopPropagation();
    if (btn.matches(".menu-trigger")) { if (active === btn.parentElement) close(true); else open(btn.parentElement); }
    else { close(true); run(btn.dataset.menuCmd); }
  });
  document.addEventListener("pointerdown", ev => { if (!container.contains(ev.target)) close(false); });
  container.addEventListener("focusout", ev => { if (ev.relatedTarget && !container.contains(ev.relatedTarget)) close(false); });
  container.addEventListener("keydown", ev => {
    if (ev.key === "Escape") { close(true); ev.preventDefault(); return; }
    if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
    ev.preventDefault();
    if (!active) { open(ev.target.closest(".menu")); return; }
    if (["ArrowLeft", "ArrowRight"].includes(ev.key)) {
      const all = [...container.children]; open(all[(all.indexOf(active) + (ev.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]); return;
    }
    const all = [...active.querySelectorAll("[data-menu-cmd]:not(:disabled)")]; if (!all.length) return;
    const idx = ev.key === "Home" ? 0 : ev.key === "End" ? all.length - 1
      : (all.indexOf(document.activeElement) + (ev.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
    all[idx].focus();
  });
}
