// Pane sizes are preferred CSS pixels. A small viewport can temporarily
// clamp them without overwriting the user's desktop layout.
export const panels = {
  tools: { label: "Tools", node: "tool-dock", open: "toolsOpen" },
  options: { label: "Tool options", node: "options" },
  board: { label: "Storyboard", node: "board", open: "boardOpen" },
  toolbox: { label: "Element toolbox", node: "toolbox", open: "toolboxOpen" },
  layers: { label: "Elements", node: "layers-pane", open: "layersOpen" },
  inspector: { label: "Properties / History", node: "inspector-pane", open: "inspectorOpen" },
  timeline: { label: "Scenario timeline", node: "timeline-pane", open: "timeline" },
};
const hiddenFlags = value => Object.fromEntries(Object.keys(panels).map(id => [`${id}Hidden`, value]));
const hiddenDefaults = hiddenFlags(false);
export const paneFlags = [...Object.values(panels).map(p => p.open).filter(Boolean), ...Object.keys(hiddenDefaults), "panelsHidden"];
export const paneSizes = ["toolsWidth", "railWidth", "railHeight", "boardHeight", "boardWidth",
  "dockWidth", "dockHeight", "layersHeight", "layersWidth", "timelineHeight"];
export const paneKeys = [...paneFlags, ...paneSizes];
export const paneFields = Object.fromEntries([...paneFlags.map(k => [k, { type: "boolean" }]),
  ...paneSizes.map(k => [k, { type: "integer", minimum: 1, maximum: 4096 }])]);
export const defaultPanes = { toolsOpen: true, layersOpen: true, inspectorOpen: true, timeline: true, ...hiddenDefaults, panelsHidden: false };
export const paneVisible = (v, id) => !v.panelsHidden && !v[`${id}Hidden`];
export const revealPane = id => ({ panelsHidden: false, [`${id}Hidden`]: false, ...(panels[id].open ? { [panels[id].open]: true } : {}) });
export const togglePane = (v, id, visible = paneVisible(v, id)) => visible ? { [`${id}Hidden`]: true } :
  { ...(v.panelsHidden ? hiddenFlags(true) : {}), ...revealPane(id) };
export function panelGroup(v) {
  if (Object.keys(hiddenDefaults).every(k => v[k])) return { label: "Show all panels", patch: { ...hiddenDefaults, panelsHidden: false } };
  return { label: v.panelsHidden ? "Restore panels" : "Hide panels", patch: { panelsHidden: !v.panelsHidden } };
}
export const paneValues = view => Object.fromEntries(paneKeys.filter(k => Object.hasOwn(view, k)).map(k => [k, view[k]]));
export function validPanes(prefs) {
  return prefs && typeof prefs === "object" && !Array.isArray(prefs) && Object.entries(prefs).every(([k, v]) =>
    paneFlags.includes(k) ? typeof v === "boolean" : paneSizes.includes(k) && Number.isInteger(v) && v >= 1 && v <= 4096);
}
