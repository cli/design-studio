import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import * as sdk from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { openLibrary } from "./library.mjs";
import { prepareRuntime } from "./runtime.mjs";

const runtime = await prepareRuntime();
const { joinStudio } = await import(pathToFileURL(join(runtime, "src/canvas/editor/provider.mjs")));
await joinStudio(sdk, manifest.canvases[0], fileURLToPath(new URL("./skills/", import.meta.url)), openLibrary);
