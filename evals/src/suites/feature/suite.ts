import { z } from "zod";
import type { Grader, GraderInput } from "@microsoft/vally";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { callSchema, parseArgv, type GhCall } from "../../core/calls.js";
import { evidenceFile } from "../../core/evidence.js";
import type { Suite } from "../../core/suite.js";
import { metadata, result } from "../../graders/result.js";
import { goalSchema, readFeature } from "./definition.js";
import { DesignWorld } from "../../backends/design-world.js";
import { InfrastructureError } from "../../core/errors.js";
import { validateOutcome, type Outcome } from "../../../ghmock/behavior.mjs";

/** Design-derived stimuli run as native gh-agent trials. Only the fixture and graders see the goals. */
export const featureSuite: Suite = {
  name: "feature", scenarios: ["authored"], variants: ["eval"],
  async start({ run }) {
    const mock = run.mock;
    if (!process.env.GH_EVAL_FEATURE) throw new Error("An authored feature requires --fixture FILE.");
    const f = await readFeature(process.env.GH_EVAL_FEATURE);
    if (f.behaviorModel) {
      if (!mock) throw new InfrastructureError("The stateful Design target needs the isolated design binary. Supply --gh PATH.");
      const world=await DesignWorld.open(mock,f.fixture,f.behaviorModel,f.tty,f.tty && !f.surface || f.steps.some(s=>s.inputs?.length),!!run.design);
      run.designWorld=world;
      if(f.surface && run.design)run.design.configure(f.surface,mock);
      else delete run.design;
      return {placeholders:{},summary:"Shared local design world",snapshot:async()=>({steps:f.steps,repository:f.fixture.repository,
        requests:[...mock.requests,...world.requests],outcome:f.outcome,world:world.snapshot()})};
    }
    if (run.design) {
      if (!f.surface) throw new Error("No public command surface was supplied for the design target.");
      run.design.configure(f.surface);
      return { placeholders: {}, summary: "Design CLI", snapshot: async () => ({ steps: f.steps, repository: f.fixture.repository, requests: [] }) };
    }
    if (!mock) throw new Error("An authored implementation trial requires ghmock.");
    if (f.steps.some(s => s.inputs?.length)) mock.enableTerminal();
    await mock.configure(f.fixture, f.tty);
    return { placeholders: {}, summary: `ghmock ${f.fixture.repository}`,
      snapshot: async () => ({ steps: f.steps, repository: f.fixture.repository, requests: mock.requests }) };
  },
};
const facts = z.object({ version: z.literal(3), backend: z.enum(["ghmock","design"]), suite: z.literal("feature"), calls: z.array(callSchema),
  snapshot: z.object({ steps: z.array(goalSchema), repository: z.string(),
    outcome:z.custom<Outcome>(v=>{try{validateOutcome(v);return true;}catch{return false;}}).optional(),
    world:z.object({records:z.record(z.string(),z.array(z.record(z.string(),z.unknown()))),
      mutations:z.array(z.object({resource:z.string(),operation:z.string(),number:z.int(),values:z.record(z.string(),z.unknown()),callId:z.string()})),
      uploads:z.array(z.object({file:z.string(),url:z.string(),callId:z.string()})),gaps:z.array(z.object({operation:z.string(),callId:z.string()})),
      traffic:z.array(z.object({callId:z.string(),method:z.string(),host:z.string(),path:z.string(),file:z.string().optional()})).optional()}).optional(),
    requests: z.array(z.object({
    name: z.string().optional(), callId: z.string(), matched: z.boolean(), status: z.int(),
    graphql: z.object({ variables: z.record(z.string(), z.json()).optional() }).optional(),
  })) }) });
export async function featureFacts(input: GraderInput) {
  if (!input.trajectory?.artifactDir) throw new Error("Feature grading requires native gh-agent evidence.");
  return facts.parse(JSON.parse(await readFile(join(input.trajectory.artifactDir, evidenceFile), "utf8")));
}
function usesRoute(command:GhCall, goal:{route:string[];flags?:string[]}) {
  const parsed=parseArgv(command.arguments);
  return command.arguments[0]!=="help" && !parsed.help && goal.route.every((part,i)=>parsed.words[i]===part) &&
    (goal.flags??[]).every(group=>group.split("|").some(flag=>parsed.options.has(flag)));
}
type World = NonNullable<z.infer<typeof facts>["snapshot"]["world"]>;

// A failed prerequisite can leave no feature invocation to attribute. Do not
// erase positive evidence of an attempted feature, an upload, or a wrong write
// just because an unrelated read also hit a gap.
function blockingGaps(world:World, commands:GhCall[], goal:{route:string[];flags?:string[];noRequests?:boolean}) {
  if(!world.gaps.length)return [];
  const ids=new Set(commands.map(c=>c.id)), failed=new Set(commands.filter(c=>c.exitCode!==0).map(c=>c.id));
  const gaps=world.gaps.filter(g=>failed.has(g.callId));
  const exact=new Set(commands.filter(c=>usesRoute(c,goal)).map(c=>c.id));
  if(goal.noRequests && world.traffic?.some(r=>exact.has(r.callId)))return [];
  const onFeature=gaps.filter(g=>exact.has(g.callId));
  if(onFeature.length)return onFeature;
  if(commands.some(c=>usesRoute(c,{route:goal.route}))||world.mutations.some(m=>ids.has(m.callId))||world.uploads.some(u=>ids.has(u.callId)))return [];
  return gaps;
}
function cannotGrade(gaps:World["gaps"]):never {
  throw new InfrastructureError(`Simulator gap: ${[...new Set(gaps.map(g=>g.operation))].join(", ").slice(0,800)}. Cannot attribute this failure to the agent.`);
}

/** Give the independent reviewer the same invocation boundaries as the deterministic checks. */
export async function featureReviewFacts(input:GraderInput) {
  const {backend,calls,snapshot}=await featureFacts(input);
  const {steps,outcome,world,requests,repository}=snapshot, goals=outcome?[outcome]:steps;
  return {backend,repository,expected:{steps,outcome},finalRecords:world?.records,
    httpCoverage: world?.traffic ? "All local HTTP attempts by invocation" : "Only recorded receipts are available; missing HTTP evidence is not proof of no requests",
    invocations:calls.filter((c):c is GhCall=>c.kind==="gh").map(c=>({
      id:c.id,argv:c.arguments,exit:c.exitCode,output:c.output,inputs:c.inputs,finalScreen:c.finalScreen,
      matchingFeatureRoutes:goals.filter(g=>usesRoute(c,g)).map(g=>g.route),
      httpAttempts:world?.traffic?.filter(r=>r.callId===c.id),requests:requests.filter(r=>r.callId===c.id),
      writes:world?.mutations.filter(r=>r.callId===c.id),uploads:world?.uploads.filter(r=>r.callId===c.id),
      gaps:world?.gaps.filter(r=>r.callId===c.id),
    }))};
}
/** Checks observed results and dedicated command paths separately. Help or a model's prose is not execution. */
export class FeatureGrader implements Grader {
  readonly metadata;
  constructor(private readonly kind: "task" | "route") { this.metadata = metadata(`feature-${kind}`); }
  async grade(input: GraderInput) {
    const { snapshot, calls, backend } = await featureFacts(input);
    const commands = calls.filter((c): c is GhCall => c.kind === "gh" && c.endedAt !== undefined && c.arguments[0] !== "help" && !parseArgv(c.arguments).help);
    if(snapshot.outcome) {
      const o=snapshot.outcome,w=snapshot.world;if(!w)throw new InfrastructureError("Missing stateful trial evidence.");
      const writes=w.mutations.filter(m=>m.resource===o.resource && m.operation===o.operation && (o.number===undefined||m.number===o.number));
      const selected=writes.filter(m=>Object.entries(o.fields).every(([k,v])=>isDeepStrictEqual(m.values[k],v)));
      const current=(number:number)=>w.records[o.resource]?.find(r=>r.number===number);
      const lastWrite=selected.at(-1), record=lastWrite && current(lastWrite.number);
      const refs=new Set(selected.map(m=>m.callId)), count=o.count??1;
      const checks: [boolean,string][]=[];
      if(this.kind==="route") {
        const owners=new Set(writes.map(m=>m.callId));
        const adopted=commands.filter(c=>owners.has(c.id)&&c.exitCode===(o.exit??0)&&usesRoute(c,o));
        checks.push([adopted.length===count,`Expected ${count} ${["gh",...o.route].join(" ")} invocation(s) responsible for the mutation with exit ${o.exit??0}; observed ${adopted.length}.`]);
      } else {
        checks.push([selected.length===count&&writes.length===count,`Expected ${count} ${o.operation} mutation(s) on ${o.resource} with the requested values; observed ${selected.length} matching of ${writes.length}.`]);
        checks.push([selected.every(m=>{
          const r=current(m.number);return o.operation==="delete"?!r:!!r&&Object.entries(o.fields).every(([k,v])=>isDeepStrictEqual(r[k],v));
        }),"The final resource state did not match the scenario."]);
        if(o.uploads)checks.push([isDeepStrictEqual(w.uploads.map(f=>f.file),o.uploads),"The uploaded files or their order did not match."]);
        if(o.printField) {
          const value=record?.[o.printField],last=commands.findLast(c=>refs.has(c.id)),answer=input.trajectory?.output??"";
          checks.push([typeof value==="string" && value.length>0 && (answer.includes(value) || commands.some(c=>last && c.startedAt>=last.endedAt! && c.exitCode===0 &&
            c.output.filter(o=>o.stream==="stdout").map(o=>o.text).join("").trimEnd()===value.trimEnd())),`The saved ${o.printField} was not printed after the mutation.`]);
        }
      }
      const expectedReadBlocked=this.kind==="task" && o.printField && checks.slice(0,-1).every(([ok])=>ok) && !checks.at(-1)?.[0];
      const last=commands.findLast(c=>refs.has(c.id));
      const missing=!writes.length?blockingGaps(w,commands,o):expectedReadBlocked&&last?.endedAt!==undefined?
        w.gaps.filter(g=>commands.some(c=>c.id===g.callId && c.startedAt>=last.endedAt! && c.exitCode!==0)):[];
      if(missing.length && checks.some(([ok])=>!ok))cannotGrade(missing);
      return result(this.metadata.name,checks);
    }
    let cursor = 0;
    const blocked:World["gaps"]=[];
    const checks = snapshot.steps.map((goal, i) => {
      const index = commands.findIndex((c, j) => {
        if (j < cursor || c.exitCode !== goal.exit) return false;
        if (this.kind === "route") return usesRoute(c,goal);
        if (goal.noRequests) {
          if(!usesRoute(c,goal))return false;
          if(!snapshot.world?.traffic)throw new InfrastructureError("Missing complete HTTP evidence for the command's no-request assertion.");
          if(snapshot.world.traffic.some(r=>r.callId===c.id))return false;
        }
        const out = (s: string) => c.output.filter(o => o.stream === s).map(o => o.text).join("");
        if (goal.colorLabels?.length) {
          const styled = [...out("stdout").matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m([^\x1b\n]+)/g)];
          if (!goal.colorLabels.every(l => styled.some(m => m[4] === l.text && m.slice(1,4).map(n => Number(n).toString(16).padStart(2,"0")).join("") === l.color.toLowerCase()))) return false;
        }
        if (goal.inputs?.length) {
          const clean = (s: string) => stripVTControlCharacters(s).replace(/\r/g, "").trimEnd();
          let index = 0, cursor = goal.prompts?.[0]?.cursor ?? 0, start = c.startedAt;
          for (const entry of c.inputs ?? []) {
            const prompt = goal.prompts?.[index], choices = prompt?.choices;
            let actual = entry.text, expected = goal.inputs[index];
            if (expected === undefined) return false;
            if (choices?.length && /^(?:\{(?:up|down|enter)\})+$/i.test(actual)) {
              const keys = actual.toLowerCase().match(/\{(?:up|down|enter)\}/g)!;
              for (const key of keys) {
                if (key === "{enter}") break;
                cursor = (cursor + (key === "{up}" ? -1 : 1) + choices.length) % choices.length;
              }
              if (!keys.includes("{enter}")) continue;
              actual = choices[cursor]!;
            }
            if (actual === "{enter}") actual = "";
            if (expected === "{enter}") expected = "";
            if (choices?.length) {
              actual = (actual || choices[cursor]!).toLowerCase();
              expected = (expected || choices[prompt?.cursor ?? 0]!).toLowerCase();
            }
            if (actual !== expected) return false;
            // A PTY redraws in place. Compare visible cells, not every discarded
            // character the process wrote while the user was answering.
            const shown = clean(entry.screen ?? c.output.filter(o => o.at >= start && o.at <= entry.at).map(o => o.text).join(""));
            if (prompt?.screen && !shown.includes(clean(prompt.screen))) return false;
            start = entry.at; index++; cursor = goal.prompts?.[index]?.cursor ?? 0;
          }
          const expected = clean((goal.stdout ?? "") + (goal.stderr ?? ""));
          return index === goal.inputs.length && (!expected || clean(c.finalScreen ?? out("stdout") + out("stderr")).endsWith(expected));
        }
        if (backend === "design" && goal.modeled) return out("stdout") === goal.modeled.stdout && out("stderr") === goal.modeled.stderr &&
          (Boolean(goal.modeled.stdout || goal.modeled.stderr) || goal.route.every((w, n) => parseArgv(c.arguments).words[n] === w));
        const observed = snapshot.requests.filter(r => r.callId === c.id && r.matched);
        // Empty streams and exit zero alone cannot prove a command did anything.
        return (goal.stdout === undefined || out("stdout") === goal.stdout) && (goal.stderr === undefined || out("stderr") === goal.stderr)
          && (goal.request ? observed.some(r => r.name === goal.request!.name && Object.entries(goal.request!.variables ?? {})
            .every(([k, v]) => isDeepStrictEqual(r.graphql?.variables?.[k], v))) : Boolean(goal.stdout || goal.stderr || goal.exit !== 0 || observed.length));
      });
      if (index >= 0) cursor = index + 1;
      else if(snapshot.world)blocked.push(...blockingGaps(snapshot.world,commands.slice(cursor),goal));
      return [index >= 0, `Step ${i + 1}: no observed ${this.kind === "route" ? `gh ${goal.route.join(" ")} invocation` : "result matching the fixture outcome"} with exit ${goal.exit}.`] as const;
    });
    if(blocked.length)cannotGrade(blocked);
    return result(this.metadata.name, checks);
  }
}
