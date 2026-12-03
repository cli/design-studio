import { makePanel } from "./actions.mjs";
import { evaluations } from "./evals.mjs";
import { issuePublisher } from "./integrations.mjs";
import { serve } from "./server.mjs";
import { library } from "./store.mjs";

export async function joinStudio({ CanvasError, createCanvas, joinSession }, declaration, skillDirectory, openLibrary) {
  const servers = new Map();
  let services, session;
  const canvas = createCanvas({
    ...declaration,
    actions: declaration.actions.map(action => ({ ...action, async handler(ctx) {
      const instance = await servers.get(ctx.instanceId);
      if (!instance) throw new CanvasError("not_open", "Open the CLI design studio first.");
      try { return await instance.panel.dispatch(action.name, ctx.input ?? {}); }
      catch (e) { throw new CanvasError(e.status === 409 ? "revision_conflict" : "studio_error", e.message); }
    } })),
    async open(ctx) {
      if (!servers.has(ctx.instanceId)) {
        const opening = (async () => {
          const root = await openLibrary();
          services ??= { store: library(root), publisher: issuePublisher(root), skillDirectory,
            evals: evaluations(root, {readSessionModel: () => session?.rpc?.model?.getCurrent?.()}) };
          return serve(await makePanel(services, ctx.input?.designId));
        })();
        servers.set(ctx.instanceId, opening);
        try { await opening; } catch (e) { servers.delete(ctx.instanceId); throw e; }
      }
      return { title: "CLI design studio", url: (await servers.get(ctx.instanceId)).url };
    },
    async onClose(ctx) {
      const pending = servers.get(ctx.instanceId); servers.delete(ctx.instanceId);
      await (await pending)?.close();
    },
  });
  session = await joinSession({ canvases: { definitions: [canvas] } });
}
