import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { check } from "./model.mjs";
import { maxPackageBytes } from "./exports.mjs";

const assets = new Map([
  ["", ["index.html", "text/html"]], ["studio.css", ["studio.css", "text/css"]], ["studio.mjs", ["studio.mjs", "text/javascript"]],
  ["model.mjs", ["model.mjs", "text/javascript"]], ["terminal.mjs", ["terminal.mjs", "text/javascript"]],
  ["behavior.mjs", ["../../../evals/ghmock/behavior.mjs", "text/javascript"]],
  ["components.mjs", ["components.mjs", "text/javascript"]],
  ["component-form.mjs", ["component-form.mjs", "text/javascript"]],
  ["criteria-editor.mjs", ["criteria-editor.mjs", "text/javascript"]],
  ["mock-fixture.mjs", ["mock-fixture.mjs", "text/javascript"]],
  ["eval-view.mjs", ["eval-view.mjs", "text/javascript"]],
  ["run-log-view.mjs", ["run-log-view.mjs", "text/javascript"]], ["run-log.css", ["run-log.css", "text/css"]],
  ["run-scenario-view.mjs", ["run-scenario-view.mjs", "text/javascript"]],
  ["eval-help.mjs", ["eval-help.mjs", "text/javascript"]],
  ["studio-mark.svg", ["studio-mark.svg", "image/svg+xml"]],
  ["issue-list-example.mjs", ["issue-list-example.mjs", "text/javascript"]],
  ["pointer-drag.mjs", ["pointer-drag.mjs", "text/javascript"]],
  ["workbench.mjs", ["workbench.mjs", "text/javascript"]],
  ["panes.mjs", ["panes.mjs", "text/javascript"]], ["pane-controls.mjs", ["pane-controls.mjs", "text/javascript"]],
  ["lesson.mjs", ["lesson.mjs", "text/javascript"]], ["spotlight.mjs", ["spotlight.mjs", "text/javascript"]],
]);
const mime = { zip: "application/zip", json: "application/json", html: "text/html", feature: "text/plain",
  svg: "image/svg+xml", png: "image/png", mp4: "video/mp4" };
export async function serve(panel) {
  const prefix = `/${randomBytes(24).toString("hex")}/`;
  let origin;
  const server = createServer(async (req, res) => {
    try {
      check(`http://${req.headers.host}` === origin && req.url.startsWith(prefix), "Not found.", 404);
      check(!req.headers.origin || req.headers.origin === origin, "Cross-origin request refused.", 403);
      const path = req.url.slice(prefix.length);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; form-action 'none'");
      if (req.method === "GET" && assets.has(path)) {
        const [file, type] = assets.get(path);
        res.setHeader("Content-Type", type + "; charset=utf-8"); res.end(await readFile(new URL(file, import.meta.url))); return;
      }
      if (req.method === "GET" && path.startsWith("download/")) {
        const file = panel.downloads.get(path.slice(9));
        check(file, "Export not found.", 404);
        res.setHeader("Content-Type", mime[file.title.split(".").at(-1)]);
        res.setHeader("Content-Disposition", `attachment; filename="${file.title}"`); res.end(await readFile(file.path)); return;
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.method === "GET" && path === "peek") { res.end(JSON.stringify(await panel.peek())); return; }
      const accessForm = path === "trial-access";
      check(req.method === "POST" && (accessForm || path.startsWith("actions/")), "Not found.", 404);
      if (accessForm) check(req.headers.origin === origin, "Use the trial access form in this canvas.", 403);
      check(req.headers["content-type"] === "application/json" && req.headers["x-studio-request"] === "1", "Expected a studio JSON request.", 415);
      const parts = []; let size = 0;
      const limit = accessForm ? 16 * 1024 : path === "actions/import_handoff" ? Math.ceil(maxPackageBytes / 3) * 4 + 128 : 3 * 1024 * 1024;
      for await (const part of req) {
        size += part.length; check(size <= limit, "Request too large.", 413); parts.push(part);
      }
      let args;
      try { args = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { check(false, "Invalid JSON."); }
      res.end(JSON.stringify(accessForm ? await panel.configureAccess(args) : await panel.dispatch(path.slice(8), args)));
    } catch (e) {
      res.writeHead(e.status ?? 500, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: e.message }));
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { url: origin + prefix, panel, close: async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await panel.dispose();
  } };
}
