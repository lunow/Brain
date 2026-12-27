/**
 * Which window this page is, and where it keeps what it remembers.
 *
 * Every window is a full Brain window (columns, history, shortcuts). The
 * main one is the window the app starts with; more are opened with ⇧⌘N or
 * "Open in New Window" (src-tauri/src/windows.rs) and are labelled doc-1,
 * doc-2, … — the lowest number free, so a window reopened at launch gets
 * its own memory back.
 *
 * All windows share one localStorage. What belongs to a window — the file
 * it last had open, its columns and their widths — is stored under a key
 * of its own: the main window keeps the plain keys it
 * always had, and every other window adds "@<label>" (see storageKey).
 * Settings that belong to the app (colors, scroll positions in a file) stay
 * shared. Text isn't kept by windows at all: the document server in Rust
 * owns it (lib/documents.ts).
 *
 * The Rust side sets __BRAIN_WINDOW__ in an initialization script, so it's
 * there before any module reads it. The main window gets none.
 */
interface WindowInit {
  label: string;
  /** Opened just now (not reopened at launch): starts with a clean memory. */
  fresh: boolean;
  /** What a fresh window opens on. */
  file: string | null;
  folder: string | null;
}

declare global {
  interface Window {
    __BRAIN_WINDOW__?: Partial<WindowInit>;
  }
}

const MAIN: WindowInit = { label: "main", fresh: false, file: null, folder: null };

function readInit(): WindowInit {
  if (typeof window === "undefined") return MAIN;
  const init = window.__BRAIN_WINDOW__;
  if (!init || typeof init.label !== "string" || !/^doc-\d+$/.test(init.label)) return MAIN;
  return {
    label: init.label,
    fresh: init.fresh === true,
    file: typeof init.file === "string" ? init.file : null,
    folder: typeof init.folder === "string" ? init.folder : null,
  };
}

export const windowInit: WindowInit = readInit();
export const windowLabel = windowInit.label;
export const isMainWindow = windowLabel === "main";

/** This window's own localStorage key for `base`. */
export function storageKey(base: string): string {
  return isMainWindow ? base : `${base}@${windowLabel}`;
}

/** Where Brain used to stash text it couldn't save, before the document
 *  server kept it in files ("write:unsaved:<path>", and
 *  "write:unsaved@<label>:<path>" per window for a while). Read once, at
 *  launch, by useSafeguardDocuments. */
export const STASH_PREFIX_BASE = "write:unsaved";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/* A fresh window may get a number an earlier window had: forget what that
   one remembered, once — sessionStorage lives as long as the window, so a
   reload of the page doesn't wipe what this window has stored since. */
if (!isMainWindow && windowInit.fresh && typeof window !== "undefined") {
  try {
    if (!sessionStorage.getItem("brain:started")) {
      sessionStorage.setItem("brain:started", "1");
      const store = storage();
      if (store) {
        const suffix = `@${windowLabel}`;
        const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
        for (const key of keys) if (key?.endsWith(suffix)) store.removeItem(key);
      }
    }
  } catch {
    // No storage: nothing remembered to forget.
  }
}

/* The windows besides the main one that are open, so the next launch
   reopens them. A window adds itself when it starts and removes itself when
   it's closed; quitting the app closes none of them that way, so they're
   still listed and come back. */
const OPEN_WINDOWS_KEY = "write:openWindows";

export function openWindowLabels(): string[] {
  try {
    const parsed = JSON.parse(storage()?.getItem(OPEN_WINDOWS_KEY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((l): l is string => typeof l === "string" && /^doc-\d+$/.test(l)) : [];
  } catch {
    return [];
  }
}

function setOpenWindowLabels(labels: string[]) {
  try {
    storage()?.setItem(OPEN_WINDOWS_KEY, JSON.stringify(labels));
  } catch {
    // Not reopened at the next launch; nothing else depends on it.
  }
}

export function registerOpenWindow() {
  if (isMainWindow) return;
  const labels = openWindowLabels();
  if (!labels.includes(windowLabel)) setOpenWindowLabels([...labels, windowLabel]);
}

export function unregisterOpenWindow() {
  if (isMainWindow) return;
  setOpenWindowLabels(openWindowLabels().filter((l) => l !== windowLabel));
}
