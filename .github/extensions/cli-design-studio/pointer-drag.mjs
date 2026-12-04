// Native file-drop handling in a desktop webview can consume HTML drag
// events. Keep internal moves entirely in the canvas's pointer stream.
export function installDrag({ sourceAt, targetAt, preview, commit, message }) {
  let grab, frame, destination, restore, suppressClick = false;
  const cue = document.querySelector("#drag-cue");
  function resolve(x, y) {
    const hit = document.elementFromPoint(x, y);
    return targetAt(grab.source, hit, x, y) ?? (hit?.closest("[data-ghost]") ? destination : undefined);
  }
  function mark(next) {
    if (destination?.parent === next?.parent && destination?.boundary === next?.boundary && destination?.surface === next?.surface) return;
    restore?.(); restore = undefined; destination = next;
    if (next) restore = preview(grab.source, next);
  }
  function track() {
    if (!grab?.active) return;
    const { x, y, source } = grab;
    const hit = document.elementFromPoint(x, y);
    const target = resolve(x, y); mark(target);
    const label = target?.label ?? `Dragging ${source.label}`;
    if (cue.textContent !== label) cue.textContent = label;
    cue.style.transform = `translate(${Math.max(4, Math.min(x + 14, innerWidth - cue.offsetWidth - 4))}px, ${Math.max(4, Math.min(y + 16, innerHeight - cue.offsetHeight - 4))}px)`;

    const speed = (p, min, max) => p < min + 24 ? -10 : p > max - 24 ? 10 : 0;
    const container = hit?.closest(".rail details,.rail,.proof-scroll,.strip");
    let vertical = false;
    if (container) {
      const box = container.getBoundingClientRect(), before = container.scrollTop;
      container.scrollBy(speed(x, box.left, box.right), speed(y, box.top, box.bottom));
      vertical = container.scrollTop !== before;
    }
    if (!vertical) window.scrollBy(0, speed(y, 0, innerHeight));
    frame = requestAnimationFrame(track);
  }
  function release() {
    if (!grab) return;
    const { pointerId, el, active } = grab;
    cancelAnimationFrame(frame); restore?.(); restore = destination = undefined; grab = null;
    cue.hidden = true; el.classList.remove("picked-up"); document.body.classList.remove("dragging");
    if (document.documentElement.hasPointerCapture(pointerId)) document.documentElement.releasePointerCapture(pointerId);
    if (active) suppressClick = true;
  }
  document.addEventListener("pointerdown", ev => {
    if (!ev.isPrimary || ev.button !== 0 || grab) return;
    suppressClick = false;
    const el = ev.target.closest("[data-grab],[data-hit],[data-zone]");
    if (!el || el.disabled || (ev.pointerType === "touch" && !ev.target.closest(".grip"))) return;
    const source = sourceAt(el);
    if (source) grab = { pointerId: ev.pointerId, el, source, startX: ev.clientX, startY: ev.clientY };
  });
  // WebKit can start selecting the SVG before the grab crosses the drag threshold.
  for (const type of ["selectstart", "dragstart"]) document.addEventListener(type, ev => {
    if (grab) ev.preventDefault();
  });
  document.addEventListener("pointermove", ev => {
    if (!grab || grab.pointerId !== ev.pointerId) return;
    grab.x = ev.clientX; grab.y = ev.clientY;
    if (!grab.active) {
      if (Math.hypot(grab.x - grab.startX, grab.y - grab.startY) < 5) return;
      grab.active = true; document.documentElement.setPointerCapture(ev.pointerId);
      grab.el.classList.add("picked-up"); document.body.classList.add("dragging"); cue.hidden = false; track();
    }
    ev.preventDefault();
  }, { passive: false });
  document.addEventListener("pointerup", ev => {
    if (!grab || grab.pointerId !== ev.pointerId) return;
    const { active, source } = grab;
    const target = active && resolve(ev.clientX, ev.clientY);
    release();
    if (!active) return;
    ev.preventDefault();
    if (target) commit(source, target);
    else message("Nothing moved. Drop on a highlighted element, frame or scenario.");
  });
  for (const type of ["pointercancel", "lostpointercapture"]) document.addEventListener(type, ev => {
    if (grab?.pointerId === ev.pointerId && (type === "pointercancel" || ev.target === document.documentElement)) release();
  });
  window.addEventListener("blur", release);
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && grab) { ev.preventDefault(); release(); }
  });
  document.addEventListener("click", ev => {
    if (suppressClick && ev.detail) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  }, true);
  return { pending: () => Boolean(grab) };
}
