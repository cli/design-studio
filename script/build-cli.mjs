// Builds from an immutable upstream commit, never from or into the operator's worktree.
import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {access, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from "node:fs/promises";
import {homedir, tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {parseArgs, promisify} from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url)), bin = join(root, "bin");
const pin = JSON.parse(await readFile(new URL("upstream.json", import.meta.url), "utf8"));
const usage = `Usage: node script/build-cli.mjs [--target both|design|implementation|test] [--source /path/to/cli] [--allow-downloads]
       node script/build-cli.mjs --candidate /path/to/a/built/gh

The default builds both targets. --source reads the pinned commit, not local changes.
Without a source, use the local object cache. --allow-downloads permits a missing
pin and Go dependencies to be downloaded. --candidate installs a copy for Implementation only.`;

const digest = data => createHash("sha256").update(data).digest("hex");
async function exists(path) {
  try { return await lstat(path); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
async function directory(path) {
  await mkdir(path, {recursive:true, mode:0o700});
  if (!(await lstat(path)).isDirectory()) throw new Error(`Not a regular directory: ${path}`);
}
function environment(downloads) {
  // Relocatable Git distributions use GIT_EXEC_PATH for their HTTPS helper.
  const env = Object.fromEntries(["PATH","GIT_EXEC_PATH","SystemRoot","TMP","TEMP","TMPDIR","NODE_EXTRA_CA_CERTS"].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  // Go requires checksum verification even for a cached toolchain. In offline
  // mode, keep the trusted database key but do not contact its remote server.
  return {...env, HOME:homedir(), GOENV:"off", GOWORK:"off", GOFLAGS:"-mod=readonly",
    GOPROXY:downloads?"https://proxy.golang.org":"off", GOSUMDB:downloads?"sum.golang.org":"sum.golang.org file:///dev/null",
    GIT_CONFIG_GLOBAL:"/dev/null", GIT_CONFIG_NOSYSTEM:"1", GIT_TERMINAL_PROMPT:"0", GIT_NO_REPLACE_OBJECTS:"1"};
}
const execute = promisify(execFile);
const run = (program, args, cwd, env) => execute(program, args, {cwd, env, timeout:360000, maxBuffer:4*1024*1024});
async function objectStore(source, downloads, env) {
  const cache = join(root, ".studio-cache"), objects = join(cache, `cli-${pin.commit}.git`);
  const verify = async path => {
    const r = await run("git", ["rev-parse","--verify",`${pin.commit}^{commit}`], path, env);
    if (r.stdout.trim() !== pin.commit) throw new Error("Unexpected upstream commit.");
  };
  if (source) { source = await realpath(source); await verify(source); }
  await directory(cache);
  const cached = await exists(objects);
  if (cached) {
    if (!cached.isDirectory()) throw new Error("Invalid upstream object cache.");
    await verify(objects);
    return objects;
  }
  if (!source && !downloads) throw new Error(`Missing cli/cli ${pin.commit}. Supply --source /path/to/cli or explicitly allow downloads.`);
  const temp = await mkdtemp(join(cache, "fetch-"));
  try {
    await run("git", ["init","--bare","--quiet","--template="], temp, env);
    await run("git", ["fetch","--quiet","--depth=1","--no-tags","--no-recurse-submodules",source ?? pin.repository,`${pin.commit}:refs/heads/pinned`],
      temp, {...env, GIT_ALLOW_PROTOCOL:source ? "file" : "https"});
    await verify(temp);
    try { await rename(temp, objects); }
    catch (e) {
      if (!["EEXIST","ENOTEMPTY"].includes(e.code)) throw e;
      await verify(objects);
    }
    return objects;
  } finally { await rm(temp, {recursive:true, force:true}); }
}

// Keep the stock entry point, including its help, terminal setup and exit-code handling.
// Only the design build sees this checked, virtual replacement via Go's -overlay.
function designStartup(stock) {
  if (digest(stock) !== pin.startupSHA256) throw new Error("Pinned CLI startup changed. Review the design build overlay before updating upstream.json.");
  const use = '\trootCmd, err := root.NewCmdRoot(cmdFactory, telemetryService, buildVersion, buildDate)\n';
  const imports = '\t"github.com/cli/cli/v2/pkg/cmd/root"';
  if (stock.split(use).length !== 2 || stock.split(imports).length !== 2) throw new Error("Unexpected CLI root constructor or imports.");
  return stock.replace(imports,imports+'\n\t"github.com/cli/cli/v2/evals/designcli"')
    .replace(use,use+"\tif err == nil {\n\t\terr = designcli.Install(rootCmd, cmdFactory)\n\t}\n");
}
async function publish(source, name) {
  const dst = join(bin, name), existing = await exists(dst);
  if (existing && !existing.isFile()) throw new Error(`${dst} must be a regular file.`);
  const staging = await mkdtemp(join(bin, ".install-"));
  try {
    const tmp = join(staging, name);
    await copyFile(source, tmp, constants.COPYFILE_EXCL);
    await chmod(tmp, 0o755);
    await rename(tmp, dst);
  } finally { await rm(staging, {recursive:true, force:true}); }
}
async function checkRegistration(temp, target, env) {
  const home = join(temp, "probe-home"), commands = join(temp, "probe.json");
  await mkdir(home, {mode:0o700});
  const group = "studio-build-check";
  await writeFile(commands, JSON.stringify([{path:[group,"list"], resource:"probes", operation:"list", description:"List build probes"}]));
  const probe = {...env, HOME:home, GH_CONFIG_DIR:home, GH_DESIGN_COMMANDS:commands,
    GH_TELEMETRY:"disabled", GH_NO_UPDATE_NOTIFIER:"1", GH_NO_EXTENSION_UPDATE_NOTIFIER:"1", GH_PROMPT_DISABLED:"1"};
  for (const [kind, name] of [["design", "gh-design"], ["implementation", "gh"]]) {
    if (target !== "both" && target !== kind) continue;
    const {stdout} = await run(join(temp, name), ["help"], home, probe);
    if (stdout.includes(group) !== (kind === "design"))
      throw new Error(`Unexpected command registration in the ${kind} build. No binaries were installed.`);
  }
}
async function main(args) {
  const {values:v}=parseArgs({args,options:{help:{type:"boolean"},target:{type:"string"},source:{type:"string"},
    candidate:{type:"string"},"allow-downloads":{type:"boolean"}}});
  if (v.help) { process.stdout.write(usage+"\n"); return; }
  if (!["darwin","linux"].includes(process.platform)) throw new Error("Local Studio eval builds require macOS or Linux.");
  const target = v.target ?? "both", downloads = v["allow-downloads"] === true;
  if (!["both","design","implementation","test"].includes(target)) throw new Error(usage);
  await directory(bin);
  if (v.candidate !== undefined) {
    if (!v.candidate || v.target || v.source || downloads) throw new Error("--candidate takes one prebuilt executable and cannot be combined with build options.");
    const src = await realpath(resolve(v.candidate));
    if (!(await lstat(src)).isFile()) throw new Error("Select a regular executable for Implementation.");
    await access(src, constants.X_OK);
    if (src === join(await realpath(bin), "gh-design")) throw new Error("The design binary cannot be selected as the implementation.");
    await publish(src, "gh");
    process.stdout.write("Selected the supplied executable for Implementation. Design was not changed.\n");
    return;
  }
  if (v.source === "") throw new Error("--source needs a local cli/cli repository.");
  const env = environment(downloads), objects = await objectStore(v.source, downloads, env);
  // Go resolves its package directory physically, even when TMPDIR uses a
  // symlink (such as /var on macOS). Its overlay keys must use the same path.
  const temp = await realpath(await mkdtemp(join(tmpdir(),"cli-design-build-"))), tree = join(temp,"source");
  try {
    await mkdir(tree);
    const archive = join(temp, "cli.tar");
    await run("git", ["archive","--format=tar","--output",archive,pin.commit], objects, env);
    await run("tar", ["-xf",archive,"-C",tree], temp, env);
    const flags = ["-buildvcs=false","-trimpath","-ldflags",`-X github.com/cli/cli/v2/internal/build.Version=${pin.version} -X github.com/cli/cli/v2/internal/build.Date=${pin.date}`];
    if (target === "implementation" || target === "both") await run("go", ["build",...flags,"-o",join(temp,"gh"),"./cmd/gh"], tree, env);
    if (target !== "implementation") {
      const pkg = join(tree, "evals/designcli");
      await mkdir(pkg);
      for (const file of ["register.go","projection.go","register_test.go"])
        await copyFile(join(root,"evals/designcli",file), join(pkg,file), constants.COPYFILE_EXCL);
      if (target === "test") {
        const r = await run("go", ["test","-count=1","./evals/designcli"], tree, env);
        process.stdout.write(r.stdout);
        return;
      }
      const source = join(tree,"internal/ghcmd/cmd.go"), overlay = join(temp,"overlay.json"), replacement = join(temp,"design-startup.go");
      await writeFile(replacement, designStartup(await readFile(source,"utf8")));
      await writeFile(overlay, JSON.stringify({Replace:{[source]:replacement}}));
      await run("go", ["build",...flags,"-overlay",overlay,"-o",join(temp,"gh-design"),"./cmd/gh"], tree, env);
    }
    await checkRegistration(temp, target, env);
    if (target === "both" || target === "implementation") await publish(join(temp,"gh"), "gh");
    if (target === "both" || target === "design") await publish(join(temp,"gh-design"), "gh-design");
    process.stdout.write(`Prepared ${target} from cli/cli ${pin.commit}.\n`);
  } finally { await rm(temp, {recursive:true, force:true}); }
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{await main(process.argv.slice(2));}catch(e){process.stderr.write(`${e.message}\n`);process.exitCode=1;}
}
