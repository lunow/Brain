import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

/**
 * Where each file was last scrolled to, so reopening one — after a restart,
 * from the file list, or by going back — lands at the same place.
 *
 * Stored as a point in the text — the first character visible at the top of
 * the scroll area and how far below that edge its row sat — rather than as a
 * scrollTop. A pixel offset only holds for the same window size, type size,
 * and layout; the A4 page breaks, for one, arrive a frame after the text and
 * push everything below the first page down.
 */

const STORAGE_KEY = "write:scrollPositions";
/** The single-file format this replaced: read once, folded into the map. */
const LEGACY_STORAGE_KEY = "write:lastScroll";
/** Files remembered, most recently scrolled first; older ones open at the top. */
const MAX_ENTRIES = 300;

export interface ScrollAnchor {
  path: string;
  /** Document position of the first visible row. */
  pos: number;
  /** That row's top, in px below the top of the scroll area. */
  offset: number;
}

type StoredAnchor = Pick<ScrollAnchor, "pos" | "offset">;

function isStoredAnchor(value: unknown): value is StoredAnchor {
  const v = value as Partial<StoredAnchor> | null;
  return !!v && typeof v.pos === "number" && typeof v.offset === "number";
}

/** Insertion order is recency order: a save deletes and re-adds its key. */
let cache: Map<string, StoredAnchor> | null = null;

function anchors(): Map<string, StoredAnchor> {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [path, value] of Object.entries(parsed)) {
        if (isStoredAnchor(value)) cache.set(path, { pos: value.pos, offset: value.offset });
      }
    } else {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) ?? "null") as Partial<ScrollAnchor> | null;
      const legacyPath = legacy?.path;
      if (typeof legacyPath === "string" && isStoredAnchor(legacy)) {
        cache.set(legacyPath, { pos: legacy.pos, offset: legacy.offset });
      }
    }
  } catch {
    // Unreadable — start with nothing remembered.
  }
  return cache;
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(anchors())));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Storage unavailable — files just open at the top next time.
  }
}

export function loadScrollAnchor(path: string): ScrollAnchor | null {
  const stored = anchors().get(path);
  return stored ? { path, ...stored } : null;
}

export function saveScrollAnchor(anchor: ScrollAnchor) {
  const map = anchors();
  map.delete(anchor.path);
  map.set(anchor.path, { pos: anchor.pos, offset: anchor.offset });
  for (const key of map.keys()) {
    if (map.size <= MAX_ENTRIES) break;
    map.delete(key);
  }
  persist();
}

function isAtOrUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base + "/");
}

/** A file or folder was renamed or moved: its positions follow it. */
export function repointScrollAnchors(oldPath: string, newPath: string) {
  const map = anchors();
  let changed = false;
  for (const [path, value] of [...map]) {
    if (!isAtOrUnder(path, oldPath)) continue;
    map.delete(path);
    map.set(newPath + path.slice(oldPath.length), value);
    changed = true;
  }
  if (changed) persist();
}

/** A file or folder was deleted: forget what it (or anything in it) was at. */
export function forgetScrollAnchors(deletedPath: string) {
  const map = anchors();
  let changed = false;
  for (const path of [...map.keys()]) {
    if (isAtOrUnder(path, deletedPath)) {
      map.delete(path);
      changed = true;
    }
  }
  if (changed) persist();
}

/** The anchor for what `area` shows of `view` right now. */
export function captureScrollAnchor(view: EditorView, area: HTMLElement, path: string): ScrollAnchor | null {
  const areaTop = area.getBoundingClientRect().top;
  const content = view.contentDOM.getBoundingClientRect();
  // Above the text (the sheet's top margin, fullscreen's blank screenful)
  // the first visible row is the document's first.
  const y = Math.min(Math.max(areaTop + 1, content.top + 1), content.bottom - 1);
  const pos = view.posAtCoords({ x: content.left + 1, y }, false);
  const coords = view.coordsAtPos(pos, 1);
  if (!coords) return null;
  return { path, pos, offset: coords.top - areaTop };
}

/** How long after arriving the restore keeps correcting for layout that
 *  settles late (heights CodeMirror only measures once drawn, A4 breaks). */
const SETTLE_MS = 1500;
/** The longest the text stays hidden if the walk down never finishes. */
const WALK_LIMIT_MS = 3000;

/**
 * Scrolls `getScrollParent()` so `anchor` sits where it was saved, and keeps
 * it there while the layout settles — for SETTLE_MS after arriving, or until
 * the user scrolls, clicks or types.
 *
 * Gets there by walking down from the top a screen at a time with the text
 * hidden, rather than jumping. CodeMirror only measures lines it has drawn
 * and estimates the rest, and the A4 page breaks are laid out from those
 * heights: jump straight to page 12 and pages 1–11 are guesses, so the
 * breaks land somewhere else than they did when the position was saved, and
 * move again as you scroll up. Walking draws (and so measures) every line
 * above the anchor on the way, which takes a frame per screen.
 */
export function restoreScroll(anchor: Pick<ScrollAnchor, "pos" | "offset">, getScrollParent: () => HTMLElement | null) {
  return ViewPlugin.fromClass(
    class {
      private done = false;
      private revealed = false;
      private readonly parent = getScrollParent();
      private timer: ReturnType<typeof setTimeout>;
      private frame = 0;

      constructor(readonly view: EditorView) {
        this.parent?.addEventListener("wheel", this.stop, { passive: true });
        this.parent?.addEventListener("pointerdown", this.stop);
        view.dom.addEventListener("keydown", this.stop);
        this.timer = setTimeout(this.stop, WALK_LIMIT_MS);
        if (anchor.pos > 0) view.dom.style.visibility = "hidden";
        else this.reveal();
        this.scheduleNextFrame();
      }

      private reveal() {
        if (this.revealed) return;
        this.revealed = true;
        this.view.dom.style.visibility = "";
        clearTimeout(this.timer);
        this.timer = setTimeout(this.stop, SETTLE_MS);
      }

      private stop = () => {
        if (this.done) return;
        this.done = true;
        this.reveal();
        clearTimeout(this.timer);
        this.parent?.removeEventListener("wheel", this.stop);
        this.parent?.removeEventListener("pointerdown", this.stop);
        this.view.dom.removeEventListener("keydown", this.stop);
      };

      update(update: ViewUpdate) {
        if (this.done) return;
        if (update.heightChanged || update.geometryChanged || update.viewportChanged || update.docChanged) {
          this.scheduleNextFrame();
        }
      }

      /** Measures on the next frame rather than from inside update(). An
       *  update can come from CodeMirror's own measure loop, where a fresh
       *  request restarts the loop; while this is scrolling it restarts it
       *  every round, CodeMirror gives up after five ("Measure loop
       *  restarted more than 5 times") and the requests left over then
       *  never run in an editor that's otherwise idle. */
      private scheduleNextFrame() {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          this.schedule();
        });
      }

      private schedule() {
        this.view.requestMeasure({
          key: this,
          read: (view) => {
            const parent = this.parent;
            if (!parent || this.done) return null;
            const pos = Math.min(anchor.pos, view.state.doc.length);
            // Drawn: the row's real position. Not drawn yet (further down
            // than the walk has got): the height map's estimate.
            const coords = view.coordsAtPos(pos, 1);
            const top = coords ? coords.top : view.documentTop + view.lineBlockAt(pos).top;
            return { delta: top - parent.getBoundingClientRect().top - anchor.offset, drawn: !!coords };
          },
          write: (result) => {
            const parent = this.parent;
            if (!result || !parent || this.done) return;
            const { delta } = result;
            if (!this.revealed && delta > parent.clientHeight) {
              // One screen further down. CodeMirror draws what's newly in
              // view on its next measure; carry on from there, whether or
              // not that changes its viewport enough to send an update.
              const before = parent.scrollTop;
              parent.scrollTop += parent.clientHeight;
              if (parent.scrollTop === before) this.reveal(); // hit the bottom
              else this.scheduleNextFrame();
              return;
            }
            if (Math.abs(delta) >= 1) parent.scrollTop += delta;
            if (result.drawn) this.reveal();
            else this.scheduleNextFrame();
          },
        });
      }

      destroy() {
        cancelAnimationFrame(this.frame);
        this.stop();
      }
    },
  );
}
