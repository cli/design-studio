import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function studioHome() {
  const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
  if (!isAbsolute(home)) throw new Error("COPILOT_HOME must be an absolute path.");
  return home;
}

export async function privateDirectory(path) {
  await mkdir(path, {recursive:true, mode:0o700});
  const info = await lstat(path);
  if (!info.isDirectory()) throw new Error(`Expected a directory, not a link or file: ${path}`);
  if (typeof process.getuid === "function" && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    throw new Error(`Studio requires an owner-only private directory. Check the owner and permissions of ${path}.`);
  return path;
}

export async function openLibrary(home = studioHome()) {
  const base = await privateDirectory(join(home, "cli-design-studio"));
  return privateDirectory(join(base, "artifacts"));
}
