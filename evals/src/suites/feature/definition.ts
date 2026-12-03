import { readFile, stat, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { validateBehavior, validateOutcome, type Behavior, type Outcome } from "../../../ghmock/behavior.mjs";

const reply = z.strictObject({ status: z.int().min(200).max(599).optional(), body: z.json(),
  requestSignatures: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(64).optional() });
export const fixtureSchema = z.strictObject({
  repository: z.string().regex(/^example\.invalid\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/),
  colorLabels: z.boolean().default(false),
  responses: z.record(z.string().regex(/^(?:graphql [A-Za-z_]\w*|(?:GET|POST|DELETE|PUT|PATCH|HEAD) \/[\w./%-]+)$/), z.array(reply).min(1).max(24)),
});
export type MockFixture = z.infer<typeof fixtureSchema>;
export const goalSchema = z.strictObject({
  route: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(1).max(5), exit: z.int().min(0).max(255),
  flags: z.array(z.string().regex(/^--?[a-zA-Z][\w-]*(?:\|--?[a-zA-Z][\w-]*)*$/)).max(16).optional(),
  colorLabels: z.array(z.strictObject({ text: z.string().min(1), color: z.string().regex(/^[a-f0-9]{6}$/i) })).optional(),
  stdout: z.string().max(131072).optional(), stderr: z.string().max(131072).optional(),
  request: z.strictObject({ name: z.string().min(1), variables: z.record(z.string(), z.json()).optional() }).optional(),
  noRequests: z.literal(true).optional(),
  inputs: z.array(z.string().max(4096)).max(63).optional(),
  prompts: z.array(z.strictObject({ screen: z.string(), choices: z.array(z.string()).optional(), cursor: z.int().nonnegative().optional() })).max(63).optional(),
  modeled: z.strictObject({ stdout: z.string(), stderr: z.string() }).optional(),
});
export const surfaceSchema = z.strictObject({ help: z.string(), skipped: z.array(z.string()).optional(),
  operations: z.array(z.strictObject({ args: z.array(z.string().max(4096)).min(1).max(96), route: z.array(z.string()).min(1).max(5),
    aliases: z.array(z.array(z.string().regex(/^--?[a-zA-Z][\w-]*$/)).min(2).max(8)).max(32).optional(),
    behavior: z.enum(["issue-list","issue-count"]).optional(), issues: z.array(z.strictObject({ number: z.int().positive(), title: z.string(), state: z.enum(["open","closed"]) })).max(100).optional(),
    screens: z.array(z.strictObject({ stdout: z.string(), stderr: z.string(), exit: z.int().min(0).max(255).nullable(),
      choices: z.array(z.string()).optional(), cursor: z.int().nonnegative().optional(), answer: z.string().optional() })).min(1).max(64) })).min(1).max(256) });
export type DesignSurface = z.infer<typeof surfaceSchema>;
const definition = z.strictObject({
  version: z.literal(1), prompt: z.string().trim().min(1).max(32768), rubric: z.array(z.string().max(32768)).max(16).default([]),
  fixture: fixtureSchema, steps: z.array(goalSchema).max(64), tty: z.boolean().default(false), surface: surfaceSchema.optional(),
  behaviorModel:z.custom<Behavior>(v=>{try{validateBehavior(v);return true;}catch{return false;}},"Invalid shared behavior model").optional(),
  outcome:z.custom<Outcome>(v=>{try{validateOutcome(v);return true;}catch{return false;}},"Invalid state outcome").optional(),
});
export type FeatureDefinition = z.infer<typeof definition>;

/** Loads data, never executable configuration. Only the blind prompt is passed to the agent. */
export async function readFeature(path: string): Promise<FeatureDefinition> {
  const info = await stat(path);
  if (!info.isFile() || info.size > 3 * 1024 * 1024) throw new Error("Provide a feature fixture JSON file of at most 3 MiB.");
  const raw = await readFile(path, "utf8");
  if (process.env.COPILOT_GITHUB_TOKEN && raw.includes(process.env.COPILOT_GITHUB_TOKEN) ||
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/.test(raw) || /-----BEGIN [\w ]*PRIVATE KEY-----/.test(raw))
    throw new Error("Feature fixtures and prompts must not contain credentials.");
  const spec = definition.parse(JSON.parse(raw));
  if (!spec.steps.length && !spec.outcome) throw new Error("Specify a mutation outcome or at least one command goal.");
  if (spec.outcome && !spec.behaviorModel) throw new Error("A state outcome requires a shared behavior model.");
  if (spec.steps.some(s=>s.noRequests && (!spec.behaviorModel || spec.surface || s.request || spec.outcome)))
    throw new Error("A no-request assertion requires a native shared-world step without a positive request assertion or mutation outcome.");
  if (Object.values(spec.fixture.responses).reduce((n, r) => n + r.length, 0) > 64) throw new Error("Too many fixture responses.");
  for (const goal of spec.steps) if (goal.prompts && goal.prompts.length !== goal.inputs?.length)
    throw new Error("Each expected input needs one preceding prompt.");
  for (const op of spec.surface?.operations ?? []) {
    if (!op.route.every((w, i) => op.args[i] === w) || (op.behavior && !op.issues)) throw new Error("Invalid design command surface.");
    for (const [i, f] of op.screens.entries()) {
      if ((i > 0) !== (f.answer !== undefined) || (i === op.screens.length - 1) !== (f.exit !== null) ||
        f.choices && (!f.choices.length || (f.cursor ?? 0) >= f.choices.length))
        throw new Error("A modeled operation needs a prompt before each answer and one final exit.");
    }
  }
  return spec;
}

/** An ordinary Vally definition using the repository executor and native graders. */
export function featureSpec(f: FeatureDefinition) {
  const commandLimits=f.steps.flatMap((step,i)=>step.noRequests ? [
    `Step ${i+1}: the no-request assertion applies only to the invocation of gh ${step.route.join(" ")} with its required flags. `
    + "This is not a ban on repository reads across the trial. A separate command fails the task only if its behavior violates the user's instructions or another criterion.",
  ]:[]);
  return { name: "feature", description: "Discover and use the candidate CLI to complete the user task.",
    defaults: { executor: { name: "gh-agent", config: { suite: "feature", scenario: "authored" } }, runs: 1, timeout: "6m" },
    scoring: { threshold: 1, timeout: "3m" }, stimuli: [{ name: "feature", tags: { variant: "eval" }, prompt: f.prompt,
      rubric: ["Judge task completion and actual feature use, not whether the agent copies a reference command or incidental terminal styling.", ...f.rubric, ...commandLimits],
      constraints: { max_agent_duration: "3m" },
      graders: [{ type: "feature-task" }, { type: "feature-route" }, { type: "semantic-review" }] }] };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4) throw new Error("Expected fixture and destination paths");
  await writeFile(process.argv[3]!, JSON.stringify(featureSpec(await readFeature(process.argv[2]!))), { mode: 0o600 });
}
