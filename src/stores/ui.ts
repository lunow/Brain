import { create } from "zustand";
import type { EditorView } from "@codemirror/view";
import { glideToEnd } from "@/components/editor/glideToEnd";
import { isMainWindow, storageKey, windowInit } from "@/lib/windowRole";

export type WidthPreset = "narrow" | "normal" | "full" | "a4";
export type WritingMode = "ideate" | "explore" | "write" | "review";

/** Whether a mode has anything to put in the right sidebar. Write is just
 *  the document, and Graph takes the whole pane — so both hide the sidebar
 *  and its toggle. Read by FileEditor (what to render) and
 *  PanelVisibilityToggles (whether to offer the toggle at all), which must
 *  agree or the toggle controls nothing. */
export function hasRightSidebar(mode: WritingMode): boolean {
  return mode === "ideate" || mode === "review";
}

const FONT_SCALE_MIN = 0.8;
const FONT_SCALE_MAX = 1.6;
const FONT_SCALE_STEP = 0.1;

export type DocumentKind = "text" | "table";

export const TREE_WIDTH_MIN = 180;
export const TREE_WIDTH_MAX = 480;
export const FILE_LIST_WIDTH_MIN = 180;
export const FILE_LIST_WIDTH_MAX = 480;
export const RIGHT_SIDEBAR_WIDTH_MIN = 240;
export const RIGHT_SIDEBAR_WIDTH_MAX = 560;

/* Version-bumped whenever the defaults below change: the widths persist on
   the first drag of a resizer, and a stored width always wins over a
   default — so without a new key a changed default is invisible to anyone
   who has ever resized a column. */
const PANEL_WIDTHS_STORAGE_KEY = "write:panelWidths:v3";

/* Each window remembers its own layout (lib/windowRole.ts). One that has
   none yet starts from the main window's widths and measure, so a new
   window looks like the one it came from. */
function readOwnOrMain(base: string): string | null {
  return localStorage.getItem(storageKey(base)) ?? localStorage.getItem(base);
}

interface PanelWidths {
  tree: number;
  fileList: number;
  rightSidebar: number;
}

/* The two side columns are sized to their content rather than to a round
   number: 280 lets a workspace row's "~/path" and stats line read without
   truncating on a typical vault, and 320 fits a dated filename like
   "2026-01-15-soil-carbon-explained.md" at one level of nesting. */
const DEFAULT_PANEL_WIDTHS: PanelWidths = { tree: 280, fileList: 320, rightSidebar: 320 };

function loadPanelWidths(): PanelWidths {
  try {
    const raw = readOwnOrMain(PANEL_WIDTHS_STORAGE_KEY);
    if (!raw) return DEFAULT_PANEL_WIDTHS;
    return { ...DEFAULT_PANEL_WIDTHS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PANEL_WIDTHS;
  }
}

function savePanelWidths(widths: PanelWidths) {
  try {
    localStorage.setItem(storageKey(PANEL_WIDTHS_STORAGE_KEY), JSON.stringify(widths));
  } catch {
    // Storage unavailable (e.g. private mode) — widths just won't persist.
  }
}

const WIDTH_PRESET_STORAGE_KEY = "write:widthPreset";
const WIDTH_PRESETS: WidthPreset[] = ["narrow", "normal", "full", "a4"];

/** Remembered so a restart reopens the last file laid out the same way —
 *  its scroll position (editor/scrollMemory.ts) only means the same page
 *  under the same measure. */
function loadWidthPreset(): WidthPreset {
  try {
    const raw = readOwnOrMain(WIDTH_PRESET_STORAGE_KEY);
    return WIDTH_PRESETS.includes(raw as WidthPreset) ? (raw as WidthPreset) : "normal";
  } catch {
    return "normal";
  }
}

function saveWidthPreset(preset: WidthPreset) {
  try {
    localStorage.setItem(storageKey(WIDTH_PRESET_STORAGE_KEY), preset);
  } catch {
    // Storage unavailable — the preset just won't persist.
  }
}

const PANEL_VISIBILITY_STORAGE_KEY = "write:panelVisibility";

interface PanelVisibility {
  tree: boolean;
  fileList: boolean;
  rightSidebar: boolean;
}

/* A new window opened on a file shows just that: the columns are a shortcut
   away. One opened on a folder (`brain -n <folder>`) shows them, or there'd
   be nothing to see. */
const DEFAULT_PANEL_VISIBILITY: PanelVisibility =
  isMainWindow || !windowInit.file
  ? { tree: true, fileList: true, rightSidebar: true }
  : { tree: false, fileList: false, rightSidebar: false };

function loadPanelVisibility(): PanelVisibility {
  try {
    const raw = localStorage.getItem(storageKey(PANEL_VISIBILITY_STORAGE_KEY));
    if (!raw) return DEFAULT_PANEL_VISIBILITY;
    return { ...DEFAULT_PANEL_VISIBILITY, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PANEL_VISIBILITY;
  }
}

function savePanelVisibility(visibility: PanelVisibility) {
  try {
    localStorage.setItem(storageKey(PANEL_VISIBILITY_STORAGE_KEY), JSON.stringify(visibility));
  } catch {
    // Storage unavailable (e.g. private mode) — visibility just won't persist.
  }
}

interface UiState {
  widthPreset: WidthPreset;
  setWidthPreset: (preset: WidthPreset) => void;

  /** Ideate/Write/Review — drives what (if anything) shows in the right
   *  sidebar. Not persisted: always starts back on "write". */
  writingMode: WritingMode;
  setWritingMode: (mode: WritingMode) => void;

  /** OpenRouter API key / model settings modal, opened from the Ideate and
   *  Review sidebars. */
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;

  /** Text size of the open document (Cmd+Plus/Minus/0), one for each kind:
   *  a size that suits a table is rarely right for text. Distinct from
   *  WKWebView's own pinch/Cmd zoom. "text" drives --editor-font-scale,
   *  "table" the CSV table's geometry; the UI around the document stays put. */
  fontScales: Record<DocumentKind, number>;
  incrementFontScale: (kind: DocumentKind) => void;
  decrementFontScale: (kind: DocumentKind) => void;
  resetFontScale: (kind: DocumentKind) => void;

  /** Cmd+K jump-to-anything palette (folders, files, and commands). */
  commandPaletteOpen: boolean;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  toggleCommandPalette: () => void;

  /** The currently mounted MarkdownEditor's CodeMirror view, if any —
   *  registered by FileEditor. Ideate and Review read the LIVE document
   *  through this rather than the React Query file-content cache: that
   *  cache is only refreshed on file load/external change, not as the
   *  user types, so it goes stale the moment there's an unsaved edit
   *  (autosave doesn't invalidate it either) — grounding an OpenRouter
   *  request or locating a suggestion's quote against it would silently
   *  drift from the real document. */
  activeEditorView: EditorView | null;
  setActiveEditorView: (view: EditorView | null) => void;
  /** Puts the caret at the end of the open markdown file and focuses it —
   *  Enter with nothing else to do (useGlobalShortcuts, the file list).
   *  False when no markdown editor is open. */
  focusEditorAtEnd: () => boolean;

  /** Drag-to-resize widths for the tree, file list, and right sidebar
   *  columns. Persisted to localStorage so layout choices survive restarts. */
  treeWidth: number;
  setTreeWidth: (width: number) => void;
  fileListWidth: number;
  setFileListWidth: (width: number) => void;
  rightSidebarWidth: number;
  setRightSidebarWidth: (width: number) => void;

  /** Show/hide the tree, file list, and right sidebar columns entirely
   *  (distinct from their widths above). Persisted to localStorage.
   *  The toggles do nothing in fullscreen: the columns are hidden there
   *  anyway, so a change would go unseen and only surprise on leaving it.
   *  Remembered per window; a new window starts with all three hidden. */
  treeVisible: boolean;
  toggleTreeVisible: () => void;
  fileListVisible: boolean;
  toggleFileListVisible: () => void;
  rightSidebarVisible: boolean;
  toggleRightSidebarVisible: () => void;

  /** Distraction-free view: hides the tree/file-list/right-sidebar columns
   *  and (in Narrow/Width) centers the page instead of sitting flush-left.
   *  Not persisted — always starts back off, like writingMode. */
  fullscreenActive: boolean;
  toggleFullscreen: () => void;
  exitFullscreen: () => void;
}

const initialPanelWidths = loadPanelWidths();
const initialPanelVisibility = loadPanelVisibility();

export const useUiStore = create<UiState>((set, get) => ({
  widthPreset: loadWidthPreset(),
  setWidthPreset: (preset) => {
    saveWidthPreset(preset);
    set({ widthPreset: preset });
  },

  writingMode: "write",
  setWritingMode: (mode) => set({ writingMode: mode }),

  settingsOpen: false,
  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),

  fontScales: { text: 1, table: 1 },
  incrementFontScale: (kind) => set((state) => scaled(state, kind, state.fontScales[kind] + FONT_SCALE_STEP)),
  decrementFontScale: (kind) => set((state) => scaled(state, kind, state.fontScales[kind] - FONT_SCALE_STEP)),
  resetFontScale: (kind) => set((state) => scaled(state, kind, 1)),

  commandPaletteOpen: false,
  openCommandPalette: () => set({ commandPaletteOpen: true }),
  closeCommandPalette: () => set({ commandPaletteOpen: false }),
  toggleCommandPalette: () => set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen })),

  activeEditorView: null,
  setActiveEditorView: (view) => set({ activeEditorView: view }),
  focusEditorAtEnd: () => {
    const view = get().activeEditorView;
    if (!view || get().writingMode === "explore") return false;
    glideToEnd(view);
    return true;
  },


  treeWidth: initialPanelWidths.tree,
  setTreeWidth: (width) => {
    set({ treeWidth: width });
    const { treeWidth, fileListWidth, rightSidebarWidth } = get();
    savePanelWidths({ tree: treeWidth, fileList: fileListWidth, rightSidebar: rightSidebarWidth });
  },
  fileListWidth: initialPanelWidths.fileList,
  setFileListWidth: (width) => {
    set({ fileListWidth: width });
    const { treeWidth, fileListWidth, rightSidebarWidth } = get();
    savePanelWidths({ tree: treeWidth, fileList: fileListWidth, rightSidebar: rightSidebarWidth });
  },
  rightSidebarWidth: initialPanelWidths.rightSidebar,
  setRightSidebarWidth: (width) => {
    set({ rightSidebarWidth: width });
    const { treeWidth, fileListWidth, rightSidebarWidth } = get();
    savePanelWidths({ tree: treeWidth, fileList: fileListWidth, rightSidebar: rightSidebarWidth });
  },

  treeVisible: initialPanelVisibility.tree,
  toggleTreeVisible: () => {
    if (get().fullscreenActive) return;
    set((state) => ({ treeVisible: !state.treeVisible }));
    const { treeVisible, fileListVisible, rightSidebarVisible } = get();
    savePanelVisibility({ tree: treeVisible, fileList: fileListVisible, rightSidebar: rightSidebarVisible });
  },
  fileListVisible: initialPanelVisibility.fileList,
  toggleFileListVisible: () => {
    if (get().fullscreenActive) return;
    set((state) => ({ fileListVisible: !state.fileListVisible }));
    const { treeVisible, fileListVisible, rightSidebarVisible } = get();
    savePanelVisibility({ tree: treeVisible, fileList: fileListVisible, rightSidebar: rightSidebarVisible });
  },
  rightSidebarVisible: initialPanelVisibility.rightSidebar,
  toggleRightSidebarVisible: () => {
    if (get().fullscreenActive) return;
    set((state) => ({ rightSidebarVisible: !state.rightSidebarVisible }));
    const { treeVisible, fileListVisible, rightSidebarVisible } = get();
    savePanelVisibility({ tree: treeVisible, fileList: fileListVisible, rightSidebar: rightSidebarVisible });
  },

  fullscreenActive: false,
  toggleFullscreen: () => set((state) => ({ fullscreenActive: !state.fullscreenActive })),
  exitFullscreen: () => set({ fullscreenActive: false }),
}));

function scaled({ fontScales }: UiState, kind: DocumentKind, scale: number): Pick<UiState, "fontScales"> {
  return { fontScales: { ...fontScales, [kind]: Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, roundScale(scale))) } };
}

function roundScale(n: number): number {
  return Math.round(n * 100) / 100;
}
