import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { actions, makePanel } from "./actions.mjs";
import { evaluations } from "./evals.mjs";
import { issuePublisher } from "./integrations.mjs";
import { serve } from "./server.mjs";
import { library } from "./store.mjs";

const root = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "extensions", "cli-design-studio", "artifacts");
const services = { store: library(root), publisher: issuePublisher(root), evals: evaluations(root) };
const servers = new Map();
await joinSession({
  skills: { directories: [fileURLToPath(new URL("./skills/", import.meta.url))] },
  canvases: { definitions: [createCanvas({
    id: "cli-design-studio", displayName: "CLI design studio",
    description: "Design, grade, simulate, and export GitHub CLI terminal interactions with the cli-design-studio skill.",
    inputSchema: { type: "object", properties: { designId: { type: "string", pattern: "^[a-f0-9-]{36}$" } }, additionalProperties: false },
    actions: actions.map(action => ({ ...action, async handler(ctx) {
      const instance = await servers.get(ctx.instanceId);
      if (!instance) throw new CanvasError("not_open", "Open the CLI design studio first.");
      try { return await instance.panel.dispatch(action.name, ctx.input ?? {}); }
      catch (e) { throw new CanvasError(e.status === 409 ? "revision_conflict" : "studio_error", e.message); }
    } })),
    async open(ctx) {
      if (!servers.has(ctx.instanceId)) {
        const opening = makePanel(services, ctx.input?.designId).then(serve);
        servers.set(ctx.instanceId, opening);
        try { await opening; } catch (e) { servers.delete(ctx.instanceId); throw e; }
      }
      return { title: "CLI design studio", url: (await servers.get(ctx.instanceId)).url };
    },
    async onClose(ctx) {
      const pending = servers.get(ctx.instanceId); servers.delete(ctx.instanceId);
      await (await pending)?.close();
    },
  })] },
});
