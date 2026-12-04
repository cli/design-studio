import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { evaluations } from "../evals.mjs";
import { mockSetup } from "../eval-prep.mjs";
import { key, newDesign } from "../model.mjs";
import { closeDesign } from "./mock-fixtures.mjs";
import { schemas } from "../../../../evals/ghmock/transport.mjs";

const prepared = await mockSetup(), native = new URL("../../../../evals/", import.meta.url);
test("the canvas runs the unmodified repository launcher and reports native grades from real CLI calls", {
  skip: prepared.missing.length ? prepared.missing.join(" ") : !existsSync(new URL("dist/suites/feature/definition.js", native)) && "Build the evals first.",
  timeout: 120000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-native-")); t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [label, design, mode, wanted] of [
    ["discover all three issue list scenarios", newDesign("Issues", "issue-list"), "good", "passed"],
    ["observe a fixture-only write", closeDesign(), "good", "passed"],
    ["the correct write through raw API passes task but not feature adoption", closeDesign(), "raw", "failed"],
    ["a 200 response for the wrong issue does not prove task completion", closeDesign(), "wrong-target", "failed"],
    ["help and plausible prose do not count as taking the route", closeDesign(), "wrong", "failed"],
  ]) await t.test(label, async () => {
    const calls = []; let running = 0, peak = 0;
    const engine = evaluations(dir, { launch(bin, args, opts) {
      assert.match(bin, /\/run-evals$/); assert.equal(args[args.indexOf("--backend") + 1], "ghmock");
      assert.ok(!args.includes("--live") && !args.includes("--design-probe")); assert.equal(opts.env.GH_EVAL_TOKEN, undefined);
      calls.push(bin);
      const child = spawn(bin, args, { ...opts, env: { ...opts.env, HOME: dir, TMPDIR: tmpdir(), CONTROL_MODE: mode,
        NODE_OPTIONS: "--import=" + new URL("testdata/controls/model.mjs", native).href,
        GHMOCK_GRAPHQL_SCHEMA: schemas.graphql, GHMOCK_REST_SCHEMA: schemas.rest } });
      peak = Math.max(peak, ++running); child.once("close", () => { running--; }); return child;
    } });
    const record = { id: key(), revision: 3, design };
    const started = await engine.suites.start(record, { model: "fixture-control" }, { COPILOT_GITHUB_TOKEN: "fixture-model-only" });
    let suite;
    for (let i = 0; i < 1200; i++) {
      [suite] = await engine.suites.list(record.id);
      if (suite.status !== "running") break;
      await wait(50);
    }
    assert.equal(suite.id, started.id);
    assert.equal(suite.status, wanted, JSON.stringify(suite.rows.map(r => r.units)));
    assert.equal(calls.length, design.scenarios.length);
    assert.equal(peak, design.scenarios.length, "these independent native launchers must actually overlap");
    for (const row of suite.rows) {
      const { evidence, graders, journals, path } = await engine.readResult(record.id, row.units[0].run);
      assert.deepEqual(graders.map(g => g.graderType ?? g.name).sort(), ["feature-route", "feature-task", "semantic-review"]);
      assert.equal(evidence.suite, "feature"); assert.equal(evidence.backend, "ghmock");
      if (mode === "raw" || mode === "wrong-target") {
        assert.equal(graders.find(g => g.name === "feature-task").passed, mode === "raw");
        assert.equal(graders.find(g => g.name === "feature-route").passed, false);
      }
      const commands = evidence.calls.filter(c => c.kind === "gh");
      assert.deepEqual(commands[0].arguments, ["--help"]); assert.equal(commands[0].exitCode, 0);
      if (design.title === "Close a fixture issue" && mode === "good")
        assert.deepEqual(evidence.snapshot.requests.at(-1).graphql.variables, { input: { issueId: "Issue_12" } });
      assert.equal(journals.length, 1); assert.equal(journals[0].cleaned, true);
      const log = await engine.readLog(record.id, row.units[0].run);
      assert.equal(log.status, row.status); assert.match(log.lines.join("\n"), /\[stderr\].*agent ran: gh --help/);
      for (const f of await readdir(path, { recursive: true, withFileTypes: true })) if (f.isFile())
        assert.ok(!(await readFile(join(f.parentPath, f.name))).includes("fixture-model-only"), `Credential in ${f.name}`);
    }
    assert.deepEqual(await engine.list(record.id, true), []);
  });
});

test("the native design target grades one continuing prompt flow and catches a change to a frozen contract", {
  skip: prepared.missing.length ? prepared.missing.join(" ") : !existsSync(new URL("dist/backends/design-world.js",native)) && "Build the evals first.",
  timeout: 75000,
}, async t => {
    const dir = await mkdtemp(join(tmpdir(), "studio-design-native-")); t.after(() => rm(dir, {recursive:true,force:true}));
    const flow = newDesign("Create draft", "pr-create"), count = newDesign("Count issues", "issue-count");
    const handoff=newDesign("Handoff","handoff"), ordered=structuredClone(handoff);
    delete ordered.scenarios[0].outcome;
    for (const [label, design, edit, wanted] of [["interactive",flow,false,"passed"],["proposed",count,false,"passed"],["regression",count,true,"failed"],
      ["unmodeled",handoff,false,"error"],["ordered-gap",ordered,false,"error"],["quoted-gap",handoff,false,"failed"]]) {
      await t.test(label, async () => {
        const record = {id:key(),revision:2,design:structuredClone(design)}, s = record.design.scenarios.at(-1);
        const reference = {id:record.id,revision:1,design:structuredClone(design)};
        if (edit) { s.issues.pop(); s.task="Candidate-only task"; s.criteria="Candidate-only criteria"; }
        const engine = evaluations(dir, {launch(bin,args,opts) {
          assert.ok(args[args.indexOf("--gh")+1].endsWith("gh-design") && args.includes("design"));
          return spawn(bin,args,{...opts,env:{...opts.env, HOME:dir, GHMOCK_GRAPHQL_SCHEMA:schemas.graphql, GHMOCK_REST_SCHEMA:schemas.rest, NODE_OPTIONS:"--import="+new URL("testdata/controls/model.mjs",native).href,
            ...(label === "interactive" ? {CONTROL_DESIGN_FLOW:"draft"} : label==="quoted-gap" ? {CONTROL_MODE:"quoted-gap",
              CONTROL_GH_ARGV:JSON.stringify([["api","repos/{owner}/{repo}/actions/runs"],["handoff","create","--title","Wrong"]])} : {CONTROL_GH_ARGV:JSON.stringify(wanted==="error"?
              [["api","repos/{owner}/{repo}/actions/runs"]]:[["issue","--help"],["issue","count","--state","open"]])})}});
        }});
        const r = await engine.start(record,s.id,"fixture-control",{wait:true,target:"design", contract:{design:reference.design,s:reference.design.scenarios.at(-1),revision:1},credentials:{COPILOT_GITHUB_TOKEN:"fixture-model-only"}});
        assert.equal(r.status,wanted,r.error || r.verdict?.evidence);
        if(wanted==="error") {
          assert.match(r.error,/^Simulator gap: GET .*actions\/runs/);assert.equal(r.accountError,false);
          const saved=await engine.readScenario(record.id,r.id);
          if(label==="unmodeled")assert.equal(saved.outcome.resource,"handoffs");
          else assert.equal(saved.steps.length,2);
          return;
        }
        if(label==="quoted-gap") {
          assert.deepEqual(Object.fromEntries(r.graders.map(g=>[g.name,g.passed])),{"feature-task":false,"feature-route":true,"semantic-review":false});
          assert.match(r.graders.find(g=>g.name==="semantic-review").evidence,/Simulator gap:/);return;
        }
        assert.equal(r.evidence.backend,"design");
        assert.deepEqual(r.evidence.snapshot.requests,[]); assert.equal(r.contractRevision,1);
        const frozen=reference.design.scenarios.at(-1), archived=await evaluations(dir).readScenario(record.id,r.id,async rev=>{
          assert.equal(rev,1); return reference;
        });
        assert.equal(archived.prompt,frozen.task);assert.deepEqual(archived.criteria,[frozen.criteria]);
        assert.equal(archived.steps[0].example,frozen.steps[0].send);
        assert.ok(!JSON.stringify(archived).includes("Candidate-only"));
        if (label === "interactive") {
          const command = r.evidence.calls.filter(c=>c.kind === "gh" && c.arguments.includes("create"));
          assert.equal(command.length,1); assert.deepEqual(command[0].inputs.map(i=>i.text),["Add garden notes","","Draft"]);
          assert.equal(archived.steps.length,1);
          assert.deepEqual(archived.steps[0].interaction.map(p=>p.answer),["Add garden notes","","Draft"]);
        } else {
          assert.equal(archived.steps[0].stdout,"2\n");
        }
      });
    }
});
