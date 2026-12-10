/** Studio pages, in Resolve's bottom page-bar order. */
export type StudioPage = "media" | "edit" | "nodes" | "physics" | "deliver";

export interface PageTab {
  id: StudioPage;
  label: string;
  testId: string;
  /** Keyboard shortcut (Shift + digit), the same positions Resolve uses for its pages. */
  shortcut: string;
  /** What the page is the analogue of, shown as the tab tooltip. */
  hint: string;
}

export const PAGES: readonly PageTab[] = [
  { id: "media", label: "Media", testId: "page-media", shortcut: "Shift+2", hint: "Preset bins and JSON import" },
  { id: "edit", label: "Edit", testId: "page-edit", shortcut: "Shift+4", hint: "Scene tree, DSL, viewer, inspector and timeline" },
  { id: "nodes", label: "Nodes", testId: "page-nodes", shortcut: "Shift+5", hint: "Node graph of the scene" },
  { id: "physics", label: "Physics", testId: "page-physics", shortcut: "Shift+6", hint: "Diagnostics E01–E06, auto-fix and scopes" },
  { id: "deliver", label: "Deliver", testId: "page-deliver", shortcut: "Shift+8", hint: "Render queue: .html / .glb / .gltf / .usda / .obj / .stl" },
];

export const DEFAULT_PAGE: StudioPage = "edit";

/** The page a Shift+digit key press (KeyboardEvent.code, e.g. "Digit4") switches to, or null. */
export function pageForShortcut(code: string, shiftKey: boolean): StudioPage | null {
  if (!shiftKey) return null;
  const m = /^Digit(\d)$/.exec(code);
  if (m === null) return null;
  return PAGES.find((p) => p.shortcut === `Shift+${m[1]}`)?.id ?? null;
}

/** The page `delta` tabs away from `page`, wrapping around the bar. */
export function cyclePage(page: StudioPage, delta: number): StudioPage {
  const i = PAGES.findIndex((p) => p.id === page);
  const n = PAGES.length;
  const next = PAGES[(((i + delta) % n) + n) % n];
  return next?.id ?? DEFAULT_PAGE;
}

/** Edit-page panel toggles in the top bar (Resolve's Media Pool / Effects / Index / Inspector). */
export type PanelId = "tree" | "dsl" | "nodes" | "inspector" | "diagnostics";

export interface PanelToggle {
  id: PanelId;
  label: string;
  testId: string;
}

export const PANEL_TOGGLES: readonly PanelToggle[] = [
  { id: "tree", label: "Scene Tree", testId: "panel-tree" },
  { id: "dsl", label: "DSL", testId: "panel-dsl" },
  { id: "nodes", label: "Nodes", testId: "panel-nodes" },
  { id: "inspector", label: "Inspector", testId: "panel-inspector" },
  { id: "diagnostics", label: "Diagnostics", testId: "panel-diagnostics" },
];

export type PanelState = Record<PanelId, boolean>;

export const DEFAULT_PANELS: PanelState = { tree: true, dsl: true, nodes: false, inspector: true, diagnostics: true };

/** Grid columns of the Edit page for the visible panels: [left column, viewer, right column]. */
export function editColumns(panels: PanelState): string {
  const left = panels.tree || panels.dsl ? "minmax(300px, 380px)" : null;
  const right = panels.inspector || panels.diagnostics ? "minmax(280px, 330px)" : null;
  return [left, "minmax(0, 1fr)", right].filter((c): c is string => c !== null).join(" ");
}
