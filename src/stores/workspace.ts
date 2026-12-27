import { create } from "zustand";
import { EMPTY_HISTORY, pruneHistory, pushHistory, repointHistory, stepHistory, type FileHistory } from "@/lib/fileHistory";
import { forgetScrollPositions, repointScrollPositions } from "@/lib/scrollPositions";
import { openWindow } from "@/lib/tauri-commands";
import { storageKey, windowInit } from "@/lib/windowRole";

/* The folder and file open when the app last closed, so a restart lands on
   the same page. localStorage like the panel layout: per machine, and per
   window (lib/windowRole.ts). */
const LAST_OPENED_STORAGE_KEY = storageKey("write:lastOpened");

interface LastOpened {
  folder: string | null;
  file: string | null;
}

/** What a window just opened starts on, until it has opened something of its own. */
const opening: LastOpened = { folder: windowInit.folder, file: windowInit.file };

function loadLastOpened(): LastOpened {
  try {
    const raw = localStorage.getItem(LAST_OPENED_STORAGE_KEY);
    if (!raw) return opening;
    const parsed = JSON.parse(raw) as Partial<LastOpened>;
    return {
      folder: typeof parsed.folder === "string" ? parsed.folder : null,
      file: typeof parsed.file === "string" ? parsed.file : null,
    };
  } catch {
    return { folder: null, file: null };
  }
}

function saveLastOpened(lastOpened: LastOpened) {
  try {
    localStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify(lastOpened));
  } catch {
    // Storage unavailable — the app just starts with nothing open.
  }
}

const lastOpened = loadLastOpened();

const isUnder = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);

interface WorkspaceState {
  /** Expand state for the folder/file tree in the Content column. */
  expandedFileTreePaths: Set<string>;
  toggleFileTreeExpanded: (path: string) => void;
  expandFileTreePath: (path: string) => void;
  /** Opens several folders at once. Revealing a file means opening every
   *  ancestor between the workspace root and it — as one update, so the
   *  tree doesn't re-render once per level on the way down. */
  expandFileTreePaths: (paths: string[]) => void;
  collapseFileTreePath: (path: string) => void;

  selectedFolderPath: string | null;
  selectFolder: (path: string | null) => void;

  selectedFilePath: string | null;
  selectFile: (path: string | null) => void;

  renamingPath: string | null;
  startRename: (path: string) => void;
  stopRename: () => void;

  /** The files opened this session, for Ctrl+Left/Right. Filled in by the
   *  subscriber below whenever a file is opened, whatever opened it. Not
   *  persisted: a restart starts a fresh history. */
  fileHistory: FileHistory;
  goBack: () => void;
  goForward: () => void;
  /** A file or folder moved from `oldPath` to `newPath` (rename, move):
   *  the selection, history and remembered scroll positions follow it, for
   *  the entry itself and everything inside it. */
  repointPath: (oldPath: string, newPath: string) => void;
  /** A file or folder was deleted: forget it, and what was inside it, in the
   *  selection, history and scroll memory. */
  forgetPath: (path: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  function step(direction: -1 | 1) {
    const { fileHistory, selectedFilePath } = get();
    const next = stepHistory(fileHistory, direction, selectedFilePath);
    if (!next) return;
    const entry = next.entries[next.index];
    // One update, folder and file together — selectFolder would clear the
    // file — with the history already on the entry, so the subscriber sees
    // nothing new to record.
    set({ fileHistory: next, selectedFolderPath: entry.folder, selectedFilePath: entry.file });
  }

  return {
    selectedFolderPath: lastOpened.folder,
    selectFolder: (path) => set({ selectedFolderPath: path, selectedFilePath: null }),

    selectedFilePath: lastOpened.file,
    selectFile: (path) => set({ selectedFilePath: path }),

    expandedFileTreePaths: new Set(),
    toggleFileTreeExpanded: (path) =>
      set((state) => {
        const next = new Set(state.expandedFileTreePaths);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return { expandedFileTreePaths: next };
      }),
    expandFileTreePath: (path) =>
      set((state) =>
        state.expandedFileTreePaths.has(path)
          ? state
          : { expandedFileTreePaths: new Set(state.expandedFileTreePaths).add(path) },
      ),
    expandFileTreePaths: (paths) =>
      set((state) => {
        if (paths.every((p) => state.expandedFileTreePaths.has(p))) return state;
        const next = new Set(state.expandedFileTreePaths);
        for (const p of paths) next.add(p);
        return { expandedFileTreePaths: next };
      }),
    collapseFileTreePath: (path) =>
      set((state) => {
        if (!state.expandedFileTreePaths.has(path)) return state;
        const next = new Set(state.expandedFileTreePaths);
        next.delete(path);
        return { expandedFileTreePaths: next };
      }),

    renamingPath: null,
    startRename: (path) => set({ renamingPath: path }),
    stopRename: () => set({ renamingPath: null }),

    fileHistory: lastOpened.file
      ? { entries: [{ folder: lastOpened.folder, file: lastOpened.file }], index: 0 }
      : EMPTY_HISTORY,
    goBack: () => step(-1),
    goForward: () => step(1),
    repointPath: (oldPath, newPath) => {
      repointScrollPositions(oldPath, newPath);
      const follow = (path: string | null) =>
        path && isUnder(path, oldPath) ? newPath + path.slice(oldPath.length) : path;
      set((state) => ({
        fileHistory: repointHistory(state.fileHistory, oldPath, newPath),
        selectedFilePath: follow(state.selectedFilePath),
        selectedFolderPath: follow(state.selectedFolderPath),
      }));
    },
    forgetPath: (path) => {
      forgetScrollPositions(path);
      const keep = (selected: string | null) => (selected && isUnder(selected, path) ? null : selected);
      set((state) => ({
        fileHistory: pruneHistory(state.fileHistory, path),
        selectedFilePath: keep(state.selectedFilePath),
        selectedFolderPath: keep(state.selectedFolderPath),
      }));
    },
  };
});

// Whatever opened the file (the list, the palette, a link, the graph), it
// goes on the history — unless it's already the current entry, which is
// how going back and forward avoid recording themselves.
useWorkspaceStore.subscribe((state, prev) => {
  if (!state.selectedFilePath || state.selectedFilePath === prev.selectedFilePath) return;
  const fileHistory = pushHistory(state.fileHistory, { folder: state.selectedFolderPath, file: state.selectedFilePath });
  if (fileHistory !== state.fileHistory) useWorkspaceStore.setState({ fileHistory });
});

useWorkspaceStore.subscribe((state, prev) => {
  if (state.selectedFolderPath === prev.selectedFolderPath && state.selectedFilePath === prev.selectedFilePath) return;
  saveLastOpened({ folder: state.selectedFolderPath, file: state.selectedFilePath });
});

/** What ⇧⌘N puts in a new window: the open file, or with none open (after
 *  ⌘W) the one the history is on, falling back to the last one opened —
 *  with the workspace it was opened in, for the new window's columns. */
export function fileForNewWindow(): { file: string; folder: string | null } | null {
  const { selectedFilePath, selectedFolderPath, fileHistory } = useWorkspaceStore.getState();
  if (selectedFilePath) return { file: selectedFilePath, folder: selectedFolderPath };
  return fileHistory.entries[fileHistory.index] ?? fileHistory.entries[fileHistory.entries.length - 1] ?? null;
}

/** ⇧⌘N, and the palette's "Open in New Window". */
export function openCurrentInNewWindow() {
  const target = fileForNewWindow();
  if (target) void openWindow(target).catch(() => {});
}
