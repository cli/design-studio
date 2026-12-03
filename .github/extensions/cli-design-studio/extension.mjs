import { fileURLToPath } from "node:url";
import * as sdk from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { openLibrary } from "../../../install/cli-design-studio-canvas/library.mjs";
import { joinStudio } from "./provider.mjs";

await joinStudio(sdk, manifest.canvases[0], fileURLToPath(new URL("./skills/", import.meta.url)), openLibrary);
