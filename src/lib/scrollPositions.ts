/**
 * Where each file was last scrolled to, so reopening one — after a restart,
 * from the file list, or by going back — lands at the same place. One map
 * for every file type: each editor stores its own shape of position (the
 * markdown editor a point in the text, the CSV table a row) and checks that
 * shape on the way back out.
 */

const STORAGE_KEY = "write:scrollPositions";
/** The single-file format this replaced: read once, folded into the map. */
const LEGACY_STORAGE_KEY = "write:lastScroll";
/** Files remembered, most recently scrolled first; older ones open at the top. */
const MAX_ENTRIES = 300;

export type ScrollPosition = Record<string, number>;

function isPosition(value: unknown): value is ScrollPosition {
  return (
    !!value &&
    typeof value === "object" &&
    Object.values(value as object).every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

/** Insertion order is recency order: a save deletes and re-adds its key.
 *  Read afresh by every call: other windows write to the same map, and
 *  saving a copy this window read earlier would undo what they stored. */
let cache: Map<string, ScrollPosition> | null = null;

function positions(): Map<string, ScrollPosition> {
  let raw: string | null;
  let legacyRaw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    legacyRaw = raw ? null : localStorage.getItem(LEGACY_STORAGE_KEY);
  } catch {
    // No storage: this window's own memory is all there is.
    cache ??= new Map();
    return cache;
  }
  cache = new Map();
  try {
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [path, value] of Object.entries(parsed)) {
        if (isPosition(value)) cache.set(path, value);
      }
    } else {
      const legacy = JSON.parse(legacyRaw ?? "null") as {
        path?: unknown;
        pos?: unknown;
        offset?: unknown;
      } | null;
      if (legacy && typeof legacy.path === "string" && typeof legacy.pos === "number" && typeof legacy.offset === "number") {
        cache.set(legacy.path, { pos: legacy.pos, offset: legacy.offset });
      }
    }
  } catch {
    // Unreadable — start with nothing remembered.
  }
  return cache;
}

/** Takes the changed map rather than asking positions() for it, which would
 *  read the stored one again and lose the change. */
function persist(map: Map<string, ScrollPosition>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(map)));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Storage unavailable — files just open at the top next time.
  }
}

export function loadScrollPosition(path: string): ScrollPosition | null {
  return positions().get(path) ?? null;
}

export function saveScrollPosition(path: string, position: ScrollPosition) {
  const map = positions();
  map.delete(path);
  map.set(path, position);
  for (const key of map.keys()) {
    if (map.size <= MAX_ENTRIES) break;
    map.delete(key);
  }
  persist(map);
}

function isAtOrUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base + "/");
}

/** A file or folder was renamed or moved: its positions follow it. */
export function repointScrollPositions(oldPath: string, newPath: string) {
  const map = positions();
  let changed = false;
  for (const [path, value] of [...map]) {
    if (!isAtOrUnder(path, oldPath)) continue;
    map.delete(path);
    map.set(newPath + path.slice(oldPath.length), value);
    changed = true;
  }
  if (changed) persist(map);
}

/** A file or folder was deleted: forget what it (or anything in it) was at. */
export function forgetScrollPositions(deletedPath: string) {
  const map = positions();
  let changed = false;
  for (const path of [...map.keys()]) {
    if (isAtOrUnder(path, deletedPath)) {
      map.delete(path);
      changed = true;
    }
  }
  if (changed) persist(map);
}
