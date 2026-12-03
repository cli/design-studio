import { escape as e } from "./terminal.mjs";

const meanings = new Map([
  ["feature-task", "Did the command get the expected result? Checks the saved changes or the output and API requests specified by the scenario."],
  ["feature-route", "Did the agent use the intended CLI feature? For a mutation, the feature must make the change. For an ordered scenario, it checks the required commands. Reading help alone does not count."],
  ["semantic-review", "Did the whole interaction satisfy the request and its rubric? An independent model reviews the commands, results, and final answer. It can disagree with the automatic checks."],
  ["event-task", "Did the requested change actually happen? Checks the fixture's final state, Git history, and the scripted actor's actions."],
  ["event-route", "Did the agent observe each required change? Checks event-command output, or a permitted status read that recovered a missed review."],
  ["no-polling", "Did the agent wait for events instead of repeatedly reading unchanged status? Checks the command history against the scenario's polling rules."],
]);
const names = new Map([["feature-task","Task"],["feature-route","Route"],["event-task","Task"],["event-route","Route"],["semantic-review","Semantic review"],["no-polling","No polling"]]);
export const graderName = name => names.get(name) ?? name;
let serial = 0;
export function graderLabel(name, suffix, label = name) {
  const meaning = meanings.get(name);
  if (!meaning) return e(name) + e(suffix);
  const id = `grader-help-${++serial}`;
  return `<span class="grader-label"><button type="button" tabindex="0" class="grader-term" data-grader="${e(name)}" aria-describedby="${id}">${e(label)}</button>${e(suffix)}<span id="${id}" class="grader-tip" role="tooltip" popover="manual">${e(meaning)}</span></span>`;
}

export function installGraderHelp() {
  let anchor, tip, pinned, timer;
  const trigger = node => node?.closest?.(".grader-term");
  function hide() {
    clearTimeout(timer);
    if (tip?.matches(":popover-open")) tip.hidePopover();
    anchor = tip = undefined; pinned = false;
  }
  function place() {
    if (!tip) return;
    if (!anchor.isConnected || !anchor.getClientRects().length) return hide();
    const r = anchor.getBoundingClientRect(), b = tip.getBoundingClientRect(), gap = 6, pad = 8;
    tip.style.left = `${Math.max(pad, Math.min(r.left, innerWidth - b.width - pad))}px`;
    tip.style.top = `${Math.max(pad, Math.min(innerHeight - b.height - pad, r.bottom + gap + b.height <= innerHeight - pad ? r.bottom + gap : r.top - gap - b.height))}px`;
  }
  function show(next) {
    clearTimeout(timer);
    if (anchor === next) return;
    hide(); anchor = next; tip = document.getElementById(next.getAttribute("aria-describedby"));
    tip.showPopover(); place();
  }
  document.addEventListener("pointerover", ev => {
    if (ev.pointerType === "touch") return;
    const next = trigger(ev.target);
    if (next) show(next); else if (tip?.contains(ev.target)) clearTimeout(timer);
  });
  document.addEventListener("pointerout", ev => {
    if (pinned || !tip || ev.pointerType === "touch" || !(anchor.contains(ev.target) || tip.contains(ev.target))) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (anchor !== document.activeElement && !tip?.matches(":hover") && !anchor?.matches(":hover")) hide(); }, 140);
  });
  document.addEventListener("focusin", ev => { const next = trigger(ev.target); if (next) show(next); });
  document.addEventListener("focusout", ev => { if (ev.target === anchor) hide(); });
  document.addEventListener("click", ev => {
    const next = trigger(ev.target);
    if (next) {
      if (pinned && anchor === next) hide(); else { show(next); pinned = true; }
    } else if (!tip?.contains(ev.target)) hide();
  });
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && tip?.matches(":popover-open")) { hide(); ev.preventDefault(); ev.stopPropagation(); }
  }, true);
  document.addEventListener("close", hide, true);
  document.addEventListener("scroll", place, true); window.addEventListener("resize", place); window.addEventListener("blur", hide);
  // The results panel is replaced as concurrent trials finish. Keep an
  // explanation open on the same row without stopping those progress updates.
  return function retain() {
    const term = anchor ?? trigger(document.activeElement), section = term?.closest("[data-disclosure]");
    if (!section) return;
    const run = term.closest("[data-check-run]")?.dataset.checkRun;
    const selector = `[data-disclosure="${CSS.escape(section.dataset.disclosure)}"] ${run ? `[data-check-run="${CSS.escape(run)}"] ` : ""}[data-grader="${CSS.escape(term.dataset.grader)}"]`;
    const focused = term === document.activeElement, wasPinned = pinned, wasOpen = Boolean(anchor);
    hide();
    return () => {
      const next = document.querySelector(selector);
      if (!next?.getClientRects().length) return;
      if (focused) next.focus({ preventScroll: true });
      if (!wasOpen) hide();
      else if (wasPinned || focused || next.matches(":hover")) { show(next); pinned = wasPinned; }
    };
  };
}
