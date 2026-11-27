/**
 * Back/forward through the files opened, like a browser's history: opening
 * a file drops everything ahead of the current entry and adds it on top;
 * going back or forward only moves the cursor.
 *
 * Each entry keeps the workspace it was opened in as well as the file, since
 * the Content column shows one workspace at a time and going back to a file
 * from another one has to switch the column over too.
 */

export interface HistoryEntry {
  folder: string | null;
  file: string;
}

export interface FileHistory {
  entries: HistoryEntry[];
  /** The entry on screen, or -1 while the history is empty. */
  index: number;
}

export const EMPTY_HISTORY: FileHistory = { entries: [], index: -1 };

/** How far back the history goes; the oldest entries fall off. */
const MAX_ENTRIES = 100;

/** `file` was opened by anything other than going back or forward. */
export function pushHistory(history: FileHistory, entry: HistoryEntry): FileHistory {
  const current = history.entries[history.index];
  if (current?.file === entry.file) {
    if (current.folder === entry.folder) return history;
    const entries = history.entries.slice();
    entries[history.index] = entry;
    return { entries, index: history.index };
  }
  const entries = [...history.entries.slice(0, history.index + 1), entry].slice(-MAX_ENTRIES);
  return { entries, index: entries.length - 1 };
}

/** The history one step back (`-1`) or forward (`1`), or null at either end.
 *  `showing` is the file open right now: when it isn't the current entry's
 *  (closed with Cmd+W, or deleted), back goes to that entry itself — the
 *  file you were last on — rather than past it. */
export function stepHistory(history: FileHistory, direction: -1 | 1, showing: string | null): FileHistory | null {
  const onCurrent = history.entries[history.index]?.file === showing;
  const index = direction === -1 && !onCurrent ? history.index : history.index + direction;
  if (index < 0 || index >= history.entries.length) return null;
  return { entries: history.entries, index };
}

function isAtOrUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base + "/");
}

function repointPath(path: string, oldPath: string, newPath: string): string {
  return isAtOrUnder(path, oldPath) ? newPath + path.slice(oldPath.length) : path;
}

/** A file or folder was renamed or moved: entries for it, or for anything
 *  inside it, follow it to the new path. */
export function repointHistory(history: FileHistory, oldPath: string, newPath: string): FileHistory {
  if (!history.entries.some((e) => isAtOrUnder(e.file, oldPath) || (e.folder && isAtOrUnder(e.folder, oldPath)))) {
    return history;
  }
  const entries = history.entries.map((e) => ({
    folder: e.folder === null ? null : repointPath(e.folder, oldPath, newPath),
    file: repointPath(e.file, oldPath, newPath),
  }));
  return { entries, index: history.index };
}

/** A file or folder was deleted: drop the entries that led to it, and merge
 *  the neighbours that dropping them leaves side by side on the same file. */
export function pruneHistory(history: FileHistory, deletedPath: string): FileHistory {
  if (!history.entries.some((e) => isAtOrUnder(e.file, deletedPath))) return history;
  const entries: HistoryEntry[] = [];
  let index = -1;
  history.entries.forEach((entry, i) => {
    if (!isAtOrUnder(entry.file, deletedPath)) {
      if (entries[entries.length - 1]?.file !== entry.file) entries.push(entry);
    }
    // The cursor stays on the nearest surviving entry at or before it.
    if (i === history.index) index = entries.length - 1;
  });
  if (index < 0 && entries.length > 0) index = 0;
  return { entries, index };
}
