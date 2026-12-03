import { makeElement, newDesign, palette } from "../model.mjs";

export function closeDesign() {
  const design = newDesign("Close a fixture issue"), scenario = design.scenarios[0], frame = scenario.steps[0];
  scenario.task = "Close issue 12 in the current repository.";
  scenario.mockFixture = { repository: "example.invalid/garden", colorLabels: false,
    expectRequests: [{ name: "graphql IssueClose", variables: { input: { issueId: "Issue_12" } } }], responses: {
    "graphql IssueByNumber": [{ body: { data: { repository: { hasIssuesEnabled: true,
      issue: { __typename: "Issue", id: "Issue_12", number: 12, title: "Seeds", state: "OPEN" } } } } }],
    "graphql IssueClose": [{ body: { data: { closeIssue: { issue: { id: "Issue_12" } } } } }],
  } };
  frame.send = "gh issue close 12";
  frame.elements = [{ ...makeElement(palette.find(e => e.kind === "text")), stream: "stderr",
    pipe: "✓ Closed issue example.invalid/garden#12 (Seeds)\n" }];
  return design;
}
