import type { GraderRegistry } from "@microsoft/vally";
import { registerEventGraders } from "./suites/events/grading/index.js";
import { evidenceLoader } from "./suites/events/grading/evidence.js";
import { copilotReviewer } from "./graders/copilot-review.js";
import { SemanticReviewGrader } from "./graders/review.js";
import { FeatureGrader, featureReviewFacts } from "./suites/feature/suite.js";

/** Vally grader plugin entry point: `vally eval --grader-plugin evals/dist/grader-plugin.js`. */
export function registerGraders(registry: GraderRegistry): void {
  const facts = evidenceLoader();
  const checks = registerEventGraders(registry, facts);
  const feature = [new FeatureGrader("task"), new FeatureGrader("route")];
  for (const grader of feature) registry.register(grader);
  registry.register(new SemanticReviewGrader(copilotReviewer(), [...checks, ...feature], input =>
    input.stimulus?.graders?.some(g => g.type === "feature-task") ? featureReviewFacts(input) : facts(input)));
}
