import { lesson } from "./lesson.mjs";

const tabbable = 'button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]';
export function installSpotlight(command) {
  const overlay = document.querySelector("#tour"), card = overlay.querySelector(".tour-card");
  const curtain = [...overlay.querySelectorAll(".tour-shade")], ring = overlay.querySelector(".tour-ring");
  let state, target, originalDescription, originalTab, frame, lastStep, returnFocus;
  const inert = new Set();
  function reset() {
    for (const n of inert) n.inert = false;
    inert.clear(); observer.disconnect();
    if (target) {
      if (originalDescription === null) target.removeAttribute("aria-describedby"); else target.setAttribute("aria-describedby", originalDescription);
      if (originalTab === null) target.removeAttribute("tabindex"); else target.setAttribute("tabindex", originalTab);
    }
    target = null;
  }
  function isolate(parent) {
    for (const child of parent.children) {
      if (child === overlay || child === target) continue;
      if (state?.step === "add" && child.matches(".proof-scroll,.layers")) continue;
      if (child.contains(overlay) || target && child.contains(target) || state?.step === "add" && child.querySelector(".proof-scroll,.layers")) isolate(child);
      else if (!child.inert) { child.inert = true; inert.add(child); }
    }
  }
  function size(el, x, y, w, h) {
    el.style.left = `${x}px`; el.style.top = `${y}px`;
    el.style.width = `${Math.max(0, w)}px`; el.style.height = `${Math.max(0, h)}px`;
  }
  function position() {
    if (overlay.hidden) return;
    const vp = window.visualViewport, w = vp?.width ?? innerWidth, h = vp?.height ?? innerHeight;
    const vx = vp?.offsetLeft ?? 0, vy = vp?.offsetTop ?? 0, gap = 9;
    const rect = target?.getBoundingClientRect();
    let left = rect?.left ?? w / 2, right = rect?.right ?? w / 2, top = rect?.top ?? h / 2, bottom = rect?.bottom ?? h / 2;
    for (let node = target?.parentElement; node && node !== document.body; node = node.parentElement) {
      const st = getComputedStyle(node), box = node.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(st.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (/(auto|scroll|hidden|clip)/.test(st.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
    }
    left = Math.max(vx, left - 3); right = Math.min(vx + w, right + 3);
    top = Math.max(vy, top - 3); bottom = Math.min(vy + h, bottom + 3);
    if (right < left || bottom < top) { left = right = vx + w / 2; top = bottom = vy + h / 2; }
    size(curtain[0], vx, vy, w, top - vy); size(curtain[1], vx, top, left - vx, bottom - top);
    size(curtain[2], right, top, vx + w - right, bottom - top); size(curtain[3], vx, bottom, w, vy + h - bottom);
    size(ring, left, top, right - left, bottom - top);
    const a = card.offsetWidth, b = card.offsetHeight;
    const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
    const px = clamp((left + right - a) / 2, vx + gap, vx + w - a - gap);
    const py = clamp((top + bottom - b) / 2, vy + gap, vy + h - b - gap);
    const spots = [[px, bottom + gap], [px, top - b - gap], [right + gap, py], [left - a - gap, py]];
    const fits = ([x, y]) => x >= vx && y >= vy && x + a <= vx + w && y + b <= vy + h;
    const [x, y] = spots.find(fits) ?? [px, top - vy > vy + h - bottom ? vy + gap : vy + h - b - gap];
    card.style.left = `${x}px`; card.style.top = `${y}px`;
  }
  function schedule() { if (!overlay.hidden) { cancelAnimationFrame(frame); frame = requestAnimationFrame(position); } }
  const observer = new ResizeObserver(schedule);
  window.addEventListener("resize", schedule); document.addEventListener("scroll", schedule, true);
  window.visualViewport?.addEventListener("resize", schedule); window.visualViewport?.addEventListener("scroll", schedule);
  function controls() {
    const nodes = target && state.status === "active" && state.step !== "complete"
      ? [...(target.matches(tabbable) ? [target] : []), ...target.querySelectorAll(tabbable)] : [];
    return [...nodes, ...card.querySelectorAll("button:not([hidden])")].filter(n => n.getClientRects().length);
  }
  function update(s) {
    if (s.status === "idle") {
      if (!overlay.hidden) {
        reset(); overlay.hidden = true; lastStep = null;
        (returnFocus?.isConnected && returnFocus !== document.body ? returnFocus : document.querySelector("#content")).focus({ preventScroll: true });
      }
      state = s; return;
    }
    if (overlay.hidden) returnFocus = document.activeElement;
    const step = s.status === "welcome" ? { id: "welcome", title: "Try the design studio", target: ".brand",
      text: "Edit and play a practice scenario. Your design stays untouched." }
      : s.step === "complete" ? { id: "complete", title: "Your handoff is ready", target: ".handoff",
        text: "Return to your design. Replay this tutorial from Help." }
        : lesson[s.index];
    if (!step) return;
    reset(); state = s;
    const changed = step.id !== lastStep; lastStep = step.id; overlay.hidden = false; overlay.dataset.step = step.id;
    target = document.querySelector(step.target.replace("$layer", CSS.escape(s.layer ?? "")));
    if (target) {
      originalTab = target.getAttribute("tabindex"); originalDescription = target.getAttribute("aria-describedby");
      target.setAttribute("aria-describedby", [originalDescription, "tour-instruction"].filter(Boolean).join(" "));
      if (step.id === "pick") target.setAttribute("tabindex", "0");
      if (changed) target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      observer.observe(target);
    }
    const stepNumber = s.index + 1;
    card.querySelector(".tour-progress").textContent = step.id === "welcome" ? "Guided practice" : step.id === "complete" ? "Practice complete" : `Practice · ${stepNumber} of ${lesson.length}`;
    card.querySelector("h2").textContent = step.title;
    card.querySelector("#tour-instruction").textContent = target ? step.text : "This control is not visible. Exit practice and reopen the tutorial from Help.";
    const main = card.querySelector(".primary"), leave = card.querySelector(".tour-exit");
    main.hidden = !["welcome", "complete"].includes(step.id); main.textContent = step.id === "complete" ? "Back to my design" : "Start tutorial";
    main.dataset.tourOp = step.id === "complete" ? "finish" : "start";
    leave.hidden = step.id === "complete"; leave.dataset.tourOp = step.id === "welcome" ? "skip" : "exit";
    leave.textContent = step.id === "welcome" ? "Skip tutorial" : "Exit practice";
    isolate(document.body); observer.observe(card); position(); schedule();
    if (changed) {
      const focus = step.id === "write" ? target?.querySelector("textarea") : controls()[0];
      (focus ?? leave).focus({ preventScroll: true });
    }
  }
  overlay.addEventListener("click", ev => {
    ev.stopPropagation(); const op = ev.target.closest("[data-tour-op]")?.dataset.tourOp; if (op) command(op);
  });
  document.addEventListener("keydown", ev => {
    if (overlay.hidden) return;
    if (ev.key === "Escape") {
      ev.stopImmediatePropagation(); ev.preventDefault(); command(state.status === "welcome" ? "skip" : state.step === "complete" ? "finish" : "exit"); return;
    }
    if (ev.key !== "Tab") return;
    const list = controls(), index = list.indexOf(document.activeElement);
    if (!list.length) return;
    const offset = ev.shiftKey ? -1 : 1;
    ev.preventDefault(); list[(index + offset + list.length) % list.length].focus({ preventScroll: true });
  }, true);
  return { update, active: () => !overlay.hidden, error: text => { card.querySelector("#tour-instruction").textContent = text; schedule(); } };
}
