import { readFile, writeFile } from "@/lib/tauri-commands";
import { readSettledFile } from "@/lib/readSettledFile";
import { DocumentStore, type StashStorage } from "@/lib/documentStore";
import { isMainWindow, openWindowLabels, STASH_PREFIX_BASE, stashPrefix, windowLabel } from "@/lib/windowRole";

function stashStorage(): StashStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The window's one document store: every open file's text goes through it.
 *  Each window has its own, stashing under its own keys (lib/windowRole.ts). */
export const documents = new DocumentStore(
  { read: readFile, readSettled: readSettledFile, write: writeFile },
  stashStorage,
  stashPrefix(windowLabel),
);

/**
 * Text a window stashed and then didn't come back for — it was closed with a
 * conflict still open, so it isn't reopened at launch — would wait forever
 * under that window's keys. The main window takes it over at launch, before
 * recovering its own, unless it has unsaved text for the same file itself;
 * then the other stays put and is recovered whenever that window number is
 * used again.
 */
export function adoptOrphanedStashes(storage: StashStorage | null = stashStorage()) {
  if (!isMainWindow || !storage) return;
  const open = new Set(openWindowLabels());
  const pattern = new RegExp(`^${STASH_PREFIX_BASE}@(doc-\\d+):(.+)$`);
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    const match = key ? pattern.exec(key) : null;
    if (!key || !match || open.has(match[1])) continue;
    const target = stashPrefix("main") + match[2];
    const value = storage.getItem(key);
    if (value === null || storage.getItem(target) !== null) continue;
    try {
      storage.setItem(target, value);
      storage.removeItem(key);
    } catch {
      // Full: it stays where it is, still recoverable.
    }
  }
}

/** Table cells, in markdown and CSV alike, hand their text over when they
 *  lose focus, which doesn't happen when they're taken off the page or the
 *  window goes away. Call before either. */
export function commitActiveEdit() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[data-document-editor]") && !active.classList.contains("cm-content")) {
    active.blur();
  }
}
