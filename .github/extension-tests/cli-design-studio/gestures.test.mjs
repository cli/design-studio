import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright-core";
import { makePanel } from "../../extensions/cli-design-studio/actions.mjs";
import { serve } from "../../extensions/cli-design-studio/server.mjs";
import { library } from "../../extensions/cli-design-studio/store.mjs";

test("installing the browser tests leaves the project extension free of symlinks", async () => {
  const entries = await readdir(new URL("../../extensions/cli-design-studio/", import.meta.url), {
    recursive: true, withFileTypes: true,
  });
  assert.deepEqual(entries.filter(entry => entry.isSymbolicLink()).map(entry => join(entry.parentPath, entry.name)), []);
});

async function setup(t, engine, viewport, hasTouch = false) {
  const root = await mkdtemp(join(tmpdir(), "studio-gesture-"));
  let server, browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      try { await server?.close(); } finally { await rm(root, { recursive: true, force: true }); }
    }
  });
  const panel = await makePanel({ store: library(root) });
  server = await serve(panel);
  browser = await engine.launch();
  const page = await browser.newPage({ viewport, hasTouch });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message)); t.after(() => assert.deepEqual(errors, []));
  // Model an embedded host that owns native file drags. Do not synthesize
  // DragEvents or call a canvas action in place of a physical gesture.
  await page.addInitScript(() => document.addEventListener("dragstart", e => e.preventDefault(), true));
  await page.goto(server.url);
  await page.getByRole("button", { name: "Skip tutorial" }).click();
  await page.locator("#tour").waitFor({state:"hidden"});
  await page.locator(".terminal svg").waitFor();
  return { page, url: server.url, panel, read: () => panel.dispatch("get_state") };
}
async function point(locator, fraction = 0.5) {
  const box = await locator.boundingBox(); assert.ok(box);
  return { x: box.x + box.width / 2, y: box.y + box.height * fraction };
}
async function drag(page, from, to, { after = false, cancel = false, revision, surface = page } = {}) {
  const a = await point(from), b = await point(to, after ? .8 : .2);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await surface.locator("#drag-cue:visible").waitFor();
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
  if (revision) await page.waitForFunction(n => document.querySelector("#revision").textContent === `Revision ${n}`, revision);
}
for (const engine of [webkit, chromium]) test(`${engine.name()}: real pointer placement, order, cancellation and Primer ANSI`, async t => {
  const { page, read } = await setup(t, engine, { width: 1440, height: 1100 });
  // Switch to scenario 3 (List open issues) to verify Primer table colors.
  await page.locator("[data-scenario]").last().click();
  await page.locator(".terminal tspan").filter({ hasText: "#142" }).waitFor();
  const ink = await page.locator(".terminal tspan").evaluateAll(nodes => nodes.map(n => ({
    text: n.textContent.replaceAll("\u00a0", " ").trim(), fill: getComputedStyle(n).fill,
    line: getComputedStyle(n).textDecorationLine, opacity: getComputedStyle(n).opacity,
  })));
  const find = text => ink.find(x => x.text === text);
  assert.equal(find("bug").fill, "rgb(215, 58, 74)");
  assert.equal(find("enhancement").fill, "rgb(162, 238, 239)");
  assert.equal(find("documentation").fill, "rgb(0, 117, 202)");
  assert.equal(find("about 2 hours ago").fill, "rgb(108, 108, 108)");
  assert.equal(find("#142").fill, "rgb(13, 188, 121)");
  assert.equal(find("TITLE").line, "underline"); assert.ok(Number(find("TITLE").opacity) < 1);
  const get = () => read().then(r => r.design.scenarios[2].steps[0].elements.map(x => x.kind));
  const template = page.locator('[data-kind="state"] .grip');
  await drag(page, template, page.locator(".layer").nth(1), { revision: 2 });
  assert.deepEqual(await get(), ["header", "state", "table"]);
  await drag(page, page.locator(".layer .grip").nth(1), page.locator(".layer").last(), { after: true, revision: 3 });
  assert.deepEqual(await get(), ["header", "table", "state"]);
  await drag(page, template, page.locator(".append-slot"), { cancel: true });
  assert.equal((await read()).revision, 3);
  await drag(page, page.locator(".layer .grip").last(), page.locator("[data-scenario]").first(), { revision: 4 });
  assert.deepEqual(await get(), ["header", "table"]);
  const record = await read();
  assert.deepEqual(record.design.scenarios[0].steps[0].elements.map(x => x.kind), ["header", "text", "state"]);
  await page.reload(); await page.locator(".layer").first().waitFor();
  assert.equal((await read()).revision, 4);
});
test("the artboard outlines a whole layer and stages a translucent move without saving it", async t => {
  const { page, read } = await setup(t, chromium, { width: 1440, height: 1000 });
  const s = await read(), [header, table] = s.design.scenarios[0].steps[0].elements;
  const zone = page.locator(`.terminal [data-zone="${table.id}"]`), ink = page.locator(`.terminal [data-hit="${table.id}"]`).last();
  await ink.hover(); assert.equal(await zone.evaluate(n=>getComputedStyle(n).strokeWidth),"1px");
  await ink.click(); await page.locator(".terminal .selection-box").waitFor();
  assert.equal(await zone.evaluate(n=>getComputedStyle(n).strokeWidth),"2px");
  const start = await point(page.locator(`[data-element="${table.id}"] .grip`)), dest = await point(page.locator(`[data-element="${header.id}"]`), .2);
  await page.mouse.move(start.x,start.y); await page.mouse.down(); await page.mouse.move(dest.x,dest.y,{steps:10});
  await page.locator(".layers .drop-layer").waitFor();
  assert.equal(await page.locator(".layers").evaluate(n=>[...n.children].filter(x=>!x.hidden)[0].hasAttribute("data-ghost")),true);
  assert.equal(await page.locator(`.terminal [data-hit="${table.id}"]`).count(),0);
  assert.ok(await page.locator(".terminal [data-ghost]").count()>1); assert.equal((await read()).revision,s.revision);
  await page.keyboard.press("Escape"); await page.mouse.up();
  assert.equal(await page.locator(".drop-layer").count(),0); assert.ok(await ink.isVisible()); assert.equal((await read()).revision,s.revision);
  await page.mouse.move(start.x,start.y); await page.mouse.down(); await page.mouse.move(dest.x,dest.y,{steps:10});
  await page.locator(".layers .drop-layer").waitFor(); await page.mouse.move(1,1); await page.mouse.up();
  assert.ok(await ink.isVisible()); assert.equal((await read()).revision,s.revision);
});
for (const engine of [webkit, chromium]) test(`${engine.name()}: dragging from a layer's hit area does not select or tint the terminal`, async t => {
  const { page, read } = await setup(t, engine, { width: 1440, height: 1000 });
  await page.locator('[data-kind="multi"]').click();
  await page.getByRole("button", { name: "Revision 2" }).waitFor();
  const initial = await read(), id = initial.view.element;
  const area = page.locator(`.terminal [data-zone="${id}"]`);
  const box = await area.boundingBox(), x = box.x + 1.5, y = box.y + 3;
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.dataset.zone, [x, y]), id);
  const chrome = async () => {
    const r = await page.locator(".terminal").boundingBox();
    return page.screenshot({ clip: { x: Math.round(r.x + 120), y: Math.round(r.y + 10), width: 8, height: 8 } });
  };
  const before = await chrome();
  await page.mouse.move(x, y); await page.mouse.down();
  // A slow grab can start a native selection before the five-pixel drag threshold.
  await page.mouse.move(x - 3, y, { steps: 3 });
  assert.equal(await page.evaluate(() => getSelection().type), "None");
  const to = await point(page.locator(".terminal [data-hit]").first());
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.locator(".terminal rect[data-ghost]").waitFor();
  assert.deepEqual(await chrome(), before, "the terminal background outside the ghost must not change");
  assert.equal(await page.evaluate(() => getSelection().type), "None");
  await page.keyboard.press("Escape"); await page.mouse.up();
  assert.equal((await read()).revision, initial.revision);
});
test("embedded WebKit: the pointer crosses the iframe layout and inserts exactly once", async t => {
  const { page, url, read } = await setup(t, webkit, { width: 1200, height: 1100 });
  const host = createServer((_, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><iframe title="Studio" style="border:0;margin:20px 60px;width:1040px;height:1000px" src="${url}"></iframe>`);
  });
  await new Promise(resolve => host.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { host.close(resolve); host.closeAllConnections(); }));
  await page.goto(`http://127.0.0.1:${host.address().port}/`);
  const frame = page.frameLocator("iframe");
  await frame.locator(".terminal svg").waitFor();
  await drag(page, frame.locator('[data-kind="text"] .grip'), frame.locator(".terminal [data-hit]").first(), { surface: frame });
  await frame.getByRole("button", { name: "Revision 2" }).waitFor();
  const r = await read(); assert.equal(r.revision, 2);
  assert.equal(r.design.scenarios[0].steps[0].elements[0].kind, "text");
});
test("touch grip drags from the compact palette onto terminal text", async t => {
  const { page, read } = await setup(t, chromium, { width: 580, height: 1050 }, true);
  await page.locator("#toolbox summary").tap();
  const a = await point(page.locator('[data-kind="table"] .grip'));
  const b = await point(page.locator(".terminal [data-hit]").first());
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", a.x, a.y);
  for (let i = 1; i <= 12; i++) await touch("touchMove", a.x + (b.x - a.x) * i / 12, a.y + (b.y - a.y) * i / 12);
  await page.locator("#drag-cue:visible").waitFor(); await touch("touchEnd");
  await page.waitForFunction(() => document.querySelectorAll(".layer").length === 3);
  assert.equal((await read()).revision, 2);
});

const paneSaved = (page, key, value) => page.waitForResponse(r => {
  if (!r.url().endsWith("/actions/navigate") || !r.ok()) return false;
  const patch = r.request().postDataJSON() ?? {};
  return Object.hasOwn(patch, key) && (value === undefined || patch[key] === value);
});

for (const engine of [webkit, chromium]) test(`${engine.name()}: resize and fold each editor pane without editing the design or losing a draft`, async t => {
  const { page, read, panel } = await setup(t, engine, { width: 1440, height: 940 });
  const original = await read(), prefs = {};
  const bounds = selector => page.locator(selector).boundingBox();
  const formTitle = page.getByLabel("Frame name");
  await formTitle.fill("Not saved to the design");
  assert.equal(await page.locator("[data-divider=tools]").isVisible(), false, "tools dock has fixed width and is not resizable");
  assert.equal(Math.round((await bounds("#tool-dock")).width), 42);
  for (const [divider, pane, key, axis, sign, deltaPx] of [
    ["rail", ".rail", "railWidth", "x", 1, 24],
    ["board", "#board", "boardHeight", "y", 1, 24], ["dock", ".right-dock", "dockWidth", "x", -1, 24],
    ["layers", "#layers-pane", "layersHeight", "y", 1, 24], ["timeline", ".sequence", "timelineHeight", "y", -1, 24],
  ]) {
    const handle = page.locator(`[data-divider=${divider}]`), size = axis === "x" ? "width" : "height";
    const before = (await bounds(pane))[size], a = await point(handle), delta = deltaPx * sign;
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    await page.mouse.move(a.x + (axis === "x" ? delta : 0), a.y + (axis === "y" ? delta : 0), { steps: 4 });
    assert.ok(Math.abs((await bounds(pane))[size] - before - deltaPx) <= 1, `${divider} must resize during the drag`);
    assert.equal((await read()).view[key], undefined, "a preview must not save a preference");
    const saved = paneSaved(page, key); await page.mouse.up(); await saved;
    prefs[key] = (await read()).view[key];
    assert.ok(Math.abs(prefs[key] - before - deltaPx) <= 1);
  }
  const timeline = page.getByRole("separator", { name: "Resize Scenario timeline" });
  await timeline.focus(); const saved = paneSaved(page, "timelineHeight"); await page.keyboard.press("ArrowUp"); await saved;
  assert.equal((await read()).view.timelineHeight, prefs.timelineHeight + 8);
  const pointOnLine = await point(timeline); await page.mouse.move(pointOnLine.x, pointOnLine.y); await page.mouse.down();
  await page.mouse.move(pointOnLine.x, pointOnLine.y - 60); await page.keyboard.press("Escape"); await page.mouse.up();
  assert.equal(Math.round((await bounds(".sequence")).height), prefs.timelineHeight + 8);

  const artWidth = (await bounds(".proof-scroll")).width;
  for (const selector of ["[data-pane-toggle=toolsOpen]", "#board summary", "#toolbox summary", "[data-pane-toggle=layersOpen]", "[data-pane-toggle=inspectorOpen]", "[data-pane-toggle=timeline]"]) {
    await page.locator(selector).click();
  }
  for (const selector of ["#instruments", "#outline", "#palette", ".layers", "#property-form", ".strip"]) assert.equal(await page.locator(selector).isVisible(), false, selector);
  assert.ok((await bounds(".proof-scroll")).width > artWidth + 200, "folded docks return space to the artboard");
  for (const selector of ["[data-pane-toggle=toolsOpen]", "#board summary", "#toolbox summary", "[data-pane-toggle=layersOpen]", "[data-pane-toggle=inspectorOpen]", "[data-pane-toggle=timeline]"]) {
    await page.locator(selector).click();
  }
  assert.equal(await formTitle.inputValue(), "Not saved to the design");
  assert.ok(await page.getByRole("button", { name: "Save changes", exact: true }).isEnabled());
  assert.equal(Math.round((await bounds(".sequence")).height), prefs.timelineHeight + 8);
  assert.equal(Math.round((await bounds(".right-dock")).width), prefs.dockWidth);
  await panel.dispatch("navigate", { timelineHeight: 178, layersOpen: false });
  await page.waitForFunction(() => document.querySelector(".sequence").offsetHeight === 178 && document.body.hasAttribute("data-fold-layers"));
  assert.equal(await formTitle.inputValue(), "Not saved to the design");
  await page.getByRole("button", { name: "View", exact: true }).click();
  const reset = page.waitForResponse(r => r.url().endsWith("/actions/reset_pane_layout") && r.ok());
  await page.getByRole("menuitem", { name: "Reset pane layout" }).click(); await reset;
  await page.getByRole("button", { name: "Collapse elements" }).waitFor();
  assert.equal((await read()).view.dockWidth, undefined); assert.equal(await formTitle.inputValue(), "Not saved to the design");
  const final = await read(); assert.equal(final.revision, original.revision); assert.deepEqual(final.design, original.design);
});

test("compact pane dividers rotate, resize by touch, and keep the artboard on screen", async t => {
  const { page, read } = await setup(t, chromium, { width: 390, height: 844 }, true);
  await page.locator("#toolbox summary").tap(); await page.locator("#board summary").tap();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  for (const [divider, key, axis, sign] of [["rail","railHeight","y",1],["board","boardWidth","x",1],["dock","dockHeight","y",-1],["layers","layersWidth","x",1]]) {
    const handle = page.locator(`[data-divider=${divider}]`), a = await point(handle);
    assert.equal(await handle.getAttribute("aria-orientation"), axis === "x" ? "vertical" : "horizontal");
    const before = Number(await handle.getAttribute("aria-valuenow"));
    await touch("touchStart", a.x, a.y); await touch("touchMove", a.x + (axis === "x" ? 16 * sign : 0), a.y + (axis === "y" ? 16 * sign : 0));
    const saved = paneSaved(page, key); await touch("touchEnd"); await saved;
    assert.ok(Math.abs((await read()).view[key] - before - 16) <= 1, divider);
  }
  const railHeight = (await read()).view.railHeight;
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.locator('[data-divider=rail][aria-orientation=vertical]').waitFor();
  assert.equal((await read()).view.railWidth, undefined);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-divider=rail][aria-orientation=horizontal]').waitFor();
  assert.equal(await page.locator(".rail").evaluate(n => n.offsetHeight), railHeight);
  const timeline = page.getByRole("separator", { name: "Resize Scenario timeline" });
  await timeline.focus(); await page.keyboard.press("End");
  assert.ok(await page.locator(".proof-scroll").evaluate(n => n.clientHeight >= 55 && n.clientWidth >= 200));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const initial = await read(); assert.equal(initial.revision, 1);
});

for (const engine of [webkit, chromium]) test(`${engine.name()}: close panels completely and reopen the same layout without losing edits`, async t => {
  const { page, read, panel } = await setup(t, engine, { width: 1440, height: 940 });
  const original = await read();
  await panel.dispatch("navigate", { railWidth: 237, dockWidth: 284, timelineHeight: 153 });
  await page.waitForFunction(() => document.querySelector("#timeline-pane").offsetHeight === 153);
  const names = [["Tools", "#tool-dock"], ["Tool options", "#options"], ["Storyboard", "#board"], ["Element toolbox", "#toolbox"],
    ["Elements", "#layers-pane"], ["Properties / History", "#inspector-pane"], ["Scenario timeline", "#timeline-pane"]];
  const menu = page.getByRole("button", { name: "Window", exact: true });
  const item = name => page.getByRole("menuitemcheckbox", { name, exact: true });
  const draft = page.getByLabel("Frame name");
  await draft.fill("Unsaved frame title");
  for (const [label, selector] of names) {
    const close = page.getByRole("button", { name: `Hide ${label}`, exact: true });
    await close.focus(); await page.keyboard.press("Enter");
    await page.locator(selector).waitFor({ state: "hidden" });
    assert.equal(await menu.evaluate(b => b === document.activeElement), true, "the recovery menu receives keyboard focus");
    if (label === "Storyboard") assert.equal(await page.locator("#toolbox").evaluate(n => n.offsetHeight === n.parentElement.clientHeight), true);
    if (label === "Elements") assert.equal(await page.locator("#inspector-pane").evaluate(n => n.offsetHeight === n.parentElement.clientHeight), true);
  }
  assert.equal(await page.locator(".workspace [role=separator]:visible").count(), 0);
  assert.equal(await page.locator(".stage").evaluate(n => n.clientWidth === document.querySelector(".workspace").clientWidth && n.clientHeight === n.parentElement.clientHeight), true);

  await menu.click();
  for (const [name] of names) assert.equal(await item(name).getAttribute("aria-checked"), "false");
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown");
  assert.equal(await item("Storyboard").evaluate(n => n === document.activeElement), true);
  await page.keyboard.press("Enter"); await page.locator("#board summary").waitFor();
  for (const [name, selector] of names.filter(([name]) => name !== "Storyboard")) {
    await menu.click(); await item(name).click(); await page.locator(selector).waitFor();
  }
  for (const [sel, dimension, value] of [["#left-dock","offsetWidth",237],["#right-dock","offsetWidth",284],["#timeline-pane","offsetHeight",153]])
    assert.equal(await page.locator(sel).evaluate((n, k) => n[k], dimension), value);

  // Temporarily clearing the whole workspace must not erase the user's hidden or folded panes.
  await page.getByRole("button", { name: "Hide Element toolbox", exact: true }).click();
  await page.locator("#board summary").click();
  await menu.click(); assert.equal(await item("Storyboard").getAttribute("aria-checked"), "true");
  await page.getByRole("menuitem", { name: /^Hide panels/ }).click();
  await page.locator("#options").waitFor({ state: "hidden" });
  await menu.click(); await page.getByRole("menuitem", { name: /^Restore panels/ }).click();
  assert.equal(await page.locator("#toolbox").isVisible(), false);
  assert.equal(await page.locator("#board").evaluate(n => !n.open && n.getClientRects().length === 1), true);
  assert.equal(await draft.inputValue(), "Unsaved frame title");
  await menu.click(); await page.getByRole("menuitem", { name: /^Hide panels/ }).click();
  await menu.click(); const saved = paneSaved(page, "layersHidden", false); await item("Elements").click(); await saved;
  for (const [name, selector] of names) assert.equal(await page.locator(selector).isVisible(), name === "Elements");
  const final = await read(); assert.deepEqual(final.design, original.design); assert.equal(final.revision, original.revision);
});

test("artboard Tab toggles panels without intercepting normal keyboard navigation", async t => {
  const { page, read } = await setup(t, chromium, { width: 390, height: 844 });
  const art = page.locator(".proof-scroll"), draft = page.getByLabel("Frame name");
  await draft.focus(); await page.keyboard.press("Tab");
  assert.equal((await read()).view.panelsHidden, false);
  await art.focus(); await page.keyboard.press("Tab");
  assert.equal(await art.evaluate(n => n === document.activeElement), false);
  await art.click({ position: { x: 3, y: 3 } }); await page.keyboard.press("Tab");
  await page.locator("#options").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".proof-scroll").evaluate(n => n.clientWidth === innerWidth), true);
  assert.equal(await page.locator("#right-dock").boundingBox(), null);
  const restored = paneSaved(page, "panelsHidden", false);
  await page.keyboard.press("Tab"); await page.locator("#timeline-pane").waitFor(); await restored;
  await page.keyboard.press("Shift+Tab"); assert.equal((await read()).view.panelsHidden, false);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByRole("button", { name: "Window", exact: true }).click();
  const popup = await page.getByRole("menu", { name: "Window" }).boundingBox();
  assert.ok(popup.x >= 0 && popup.x + popup.width <= 320);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole("menuitemcheckbox", { name: "Storyboard", exact: true }).click();
  assert.equal(await page.locator("#board").boundingBox(), null);
  await page.getByRole("button", { name: "Window", exact: true }).click();
  const saved = paneSaved(page, "boardHidden", false);
  await page.getByRole("menuitemcheckbox", { name: "Storyboard", exact: true }).click(); await saved;
  assert.equal(await page.locator("#outline").isVisible(), true, "showing a hidden compact pane opens its content");
  await page.locator("[data-tab=review]").click(); await page.getByRole("heading", { name: "Primer review" }).waitFor();
  await page.getByRole("button", { name: "Window", exact: true }).click();
  const layers = page.getByRole("menuitemcheckbox", { name: "Elements", exact: true });
  assert.equal(await layers.getAttribute("aria-checked"), "false");
  await layers.click(); await page.locator("#layers-body").waitFor();
});
