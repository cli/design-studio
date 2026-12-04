// IDs and targets refer to the real editor, not parallel tutorial controls.
export const lesson = [
  { id: "scenario", title: "Storyboard", text: "Choose Create a draft.", target: '[data-scenario="practice-draft"]' },
  { id: "frame", title: "Scenario timeline", text: "Select the Choose mode frame.", target: '.strip [data-frame="practice-choice"]' },
  { id: "add", title: "Element toolbox", text: "Drag Radio select onto the frame, or click it.", target: '[data-kind="select"]' },
  { id: "configure", title: "Prompt options", text: "Add an option named Draft. Save changes.", target: "#property-form" },
  { id: "layer", title: "Elements", text: "Select Radio select in the Elements panel.", target: '[data-element="$layer"]' },
  { id: "hide", title: "Hide an element", text: "Click the eye beside Radio select.", target: '[data-eye="$layer"]' },
  { id: "undo", title: "Restore the element", text: "Click Undo.", target: '#options [data-act="undo"]' },
  { id: "type", title: "Type tool", text: "Choose Type.", target: '[data-instrument="type"]' },
  { id: "pick", title: "Edit on the artboard", text: "Select Output in the terminal.", target: '.terminal [data-hit="practice-text"]' },
  { id: "write", title: "Raw text", text: "Replace Output, then apply your text.", target: "#type-surface" },
  { id: "play", title: "Play one operation", text: "Press Play on the timeline.", target: '[data-act="play"]' },
  { id: "watch", title: "Scenario playback", text: "Watch the two frames play.", target: ".strip" },
  { id: "pipe", title: "Non-interactive output", text: "Switch to Non-interactive mode.", target: '[data-interactive="false"]' },
  { id: "review", title: "Primer checks", text: "Open Review.", target: '[data-tab="review"]' },
  { id: "exports", title: "Handoff", text: "Open Export.", target: '[data-tab="exports"]' },
  { id: "zip", title: "Download the design", text: "Click Export ZIP.", target: '[data-export="zip"]' },
];
