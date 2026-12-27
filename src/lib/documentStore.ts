/**
 * Owner of the text of every open file, and of getting it to disk.
 *
 * The one rule: text the user typed is dropped only once the file on disk
 * holds it, or the user says so. It lives here rather than in the editor
 * components because those come and go — switching files, changing mode —
 * and text kept in them used to go with them.
 *
 * - An edit reaches the store synchronously, with the keystroke. An editor
 *   showing a file again gets that text, not what was last read from disk.
 * - Saves of one file run one after the other, so an older text can't land
 *   on top of a newer one, and a failed save is retried until it works.
 * - Right before writing, the file is read: if another program changed it in
 *   the meantime, that is a conflict for the user to decide.
 * - Text that can't be saved right now (conflict, full disk, app closing) is
 *   also stashed in localStorage and picked up at the next launch.
 */

/** A text, or how to get it: serializing a big table on every edit would be
 *  slow, so the CSV editor hands over a function. */
export type TextSource = string | (() => string);

export interface DocumentIO {
  read: (path: string) => Promise<string>;
  /** A read that waits for another program to finish writing; null when the
   *  file can't be read. */
  readSettled: (path: string) => Promise<string | null>;
  write: (path: string, text: string) => Promise<void>;
}

export interface StashStorage {
  readonly length: number;
  key: (index: number) => string | null;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface DocumentState {
  /** There is text to show. */
  loaded: boolean;
  unsaved: boolean;
  /** Another program changed the file while there was unsaved text. */
  conflict: boolean;
  /** Why the last save failed; it is being retried. */
  error: string | null;
}

export interface DocumentHandle {
  edit: (source: TextSource) => void;
  detach: () => void;
}

interface Doc {
  path: string;
  /** The file's content as last read or written, which `source` started from. */
  base: string | null;
  /** Text not on disk yet. */
  source: TextSource | null;
  /** Counts edits: did anything change while a write was under way? */
  edits: number;
  /** Counts starts and ends of writes: did a read overlap one? */
  writes: number;
  conflict: boolean;
  /** What the file held when the conflict was found. */
  theirs: string | null;
  error: string | null;
  /** Held while the file is renamed, moved or deleted. */
  locks: number;
  queue: Promise<void>;
  saveTimer: ReturnType<typeof setTimeout> | null;
  deadline: ReturnType<typeof setTimeout> | null;
  adopt: ((text: string) => void) | null;
  stashed: boolean;
  state: DocumentState;
}

/** Saved this long after the last keystroke… */
export const SAVE_DELAY_MS = 700;
/** …and at least this often while typing without a pause. */
export const SAVE_DEADLINE_MS = 3000;
export const RETRY_MS = 3000;
const EXIT_LIMIT_MS = 3000;
const MAX_CLEAN_DOCS = 20;
const STASH_PREFIX = "write:unsaved:";
const NOT_LOADED: DocumentState = { loaded: false, unsaved: false, conflict: false, error: null };

const isUnder = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);

export class DocumentStore {
  private docs = new Map<string, Doc>();
  private listeners = new Set<() => void>();
  private attention: string[] = [];
  /** Called after every successful write. */
  onSaved: (path: string) => void = () => {};

  constructor(
    private io: DocumentIO,
    private storage: () => StashStorage | null,
    /** Keys this store stashes under: one per window (lib/windowRole.ts). */
    private stashPrefix: string = STASH_PREFIX,
  ) {}

  // --- reading -----------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  state(path: string | null): DocumentState {
    return (path && this.docs.get(path)?.state) || NOT_LOADED;
  }

  /** Files whose text can't be saved without the user, or keeps failing to. */
  needingAttention = (): string[] => this.attention;

  /** The text to show for a file: the unsaved one if there is one. */
  text(path: string): string | null {
    const doc = this.docs.get(path);
    return doc ? textOf(doc) : null;
  }

  /** Makes a file's text available, and up to date with the disk. Rejects if
   *  it can't be read and there's no unsaved text to show instead. */
  async open(path: string): Promise<void> {
    const doc = this.docFor(path);
    if (doc.base === null && doc.source === null) {
      const text = await this.io.read(path);
      // An edit or another open() may have come first.
      if (doc.base === null && doc.source === null) {
        doc.base = text;
        this.changed(doc);
      }
      this.evict(path);
      return;
    }
    if (!(await this.refresh(path)) && doc.source === null && !doc.adopt) throw new Error("File can't be read");
  }

  /** Looks at the file again after it may have changed. False if it can't be
   *  read. */
  async refresh(path: string): Promise<boolean> {
    const doc = this.docs.get(path);
    if (!doc) return false;
    for (let i = 0; i < 10; i++) {
      await doc.queue;
      const writes = doc.writes;
      const fresh = await this.io.readSettled(doc.path);
      // Read while we were writing: it may be the text from before, and
      // adopting that would undo the user's last edits. Look again.
      if (doc.writes !== writes) continue;
      if (fresh === null) return false;
      this.received(doc, fresh);
      return true;
    }
    return true;
  }

  private received(doc: Doc, fresh: string) {
    if (fresh === doc.base) {
      if (doc.conflict) this.endConflict(doc);
      return;
    }
    if (doc.source === null) {
      doc.base = fresh;
      doc.adopt?.(fresh);
      this.changed(doc);
      return;
    }
    if (fresh === textOf(doc)) {
      doc.base = fresh;
      this.settled(doc);
      return;
    }
    this.startConflict(doc, fresh);
  }

  // --- editing -----------------------------------------------------------

  /** Connects an editor showing `path`. `adopt` is called, synchronously,
   *  when the file was changed by another program and the editor should show
   *  that; never while there is unsaved text. Follows renames. */
  attach(path: string, adopt: (text: string) => void): DocumentHandle {
    const doc = this.docFor(path);
    doc.adopt = adopt;
    return {
      edit: (source) => this.edited(doc, source),
      detach: () => {
        if (doc.adopt === adopt) doc.adopt = null;
        void this.flushDoc(doc);
      },
    };
  }

  private edited(doc: Doc, source: TextSource) {
    doc.source = source;
    doc.edits++;
    // Deleted or evicted under an open editor: it counts again now.
    if (this.docs.get(doc.path) !== doc) this.docs.set(doc.path, doc);
    if (doc.saveTimer) clearTimeout(doc.saveTimer);
    doc.saveTimer = setTimeout(() => void this.save(doc), SAVE_DELAY_MS);
    doc.deadline ??= setTimeout(() => void this.save(doc), SAVE_DEADLINE_MS);
    if (!doc.state.unsaved) this.changed(doc);
  }

  /** The user keeps their own text over what another program wrote. */
  keepMine(path: string) {
    const doc = this.docs.get(path);
    if (!doc?.conflict) return;
    doc.base = doc.theirs;
    this.endConflict(doc);
  }

  /** The user gives up their text for the file's. False, and nothing given
   *  up, if the file can't be read. */
  async discard(path: string): Promise<boolean> {
    const doc = this.docs.get(path);
    if (!doc) return false;
    const fresh = await this.io.readSettled(path);
    if (fresh === null) return false;
    doc.base = fresh;
    this.settled(doc);
    doc.adopt?.(fresh);
    return true;
  }

  // --- saving ------------------------------------------------------------

  private save(doc: Doc): Promise<void> {
    if (doc.saveTimer) clearTimeout(doc.saveTimer);
    if (doc.deadline) clearTimeout(doc.deadline);
    doc.saveTimer = doc.deadline = null;
    doc.queue = doc.queue.then(() => this.write(doc));
    return doc.queue;
  }

  /** One save. Never rejects. */
  private async write(doc: Doc): Promise<void> {
    if (doc.source === null || doc.locks > 0) return;
    if (doc.conflict) {
      this.stash(doc);
      return;
    }
    const { path, edits } = doc;
    try {
      const text = textOf(doc) as string;
      const onDisk = await this.io.read(path).catch(() => null);
      if (onDisk !== null && onDisk !== doc.base && onDisk !== text) {
        this.startConflict(doc, onDisk);
        return;
      }
      if (onDisk !== text) {
        doc.writes++;
        try {
          await this.io.write(path, text);
        } finally {
          doc.writes++;
        }
      }
      doc.base = text;
      doc.error = null;
      // Anything typed in the meantime has its own save scheduled.
      if (doc.edits === edits) this.settled(doc);
      else this.changed(doc);
      this.onSaved(path);
    } catch (err) {
      doc.error = err instanceof Error ? err.message : String(err);
      this.stash(doc);
      this.changed(doc);
      doc.saveTimer ??= setTimeout(() => void this.save(doc), RETRY_MS);
    }
  }

  private async flushDoc(doc: Doc): Promise<void> {
    do await this.save(doc);
    while (doc.source !== null && !doc.conflict && !doc.error && doc.locks === 0);
  }

  /** Saves now whatever is unsaved, in `path` (a file or folder) or anywhere. */
  async flush(path?: string): Promise<void> {
    const docs = this.under(path).filter((doc) => doc.source !== null);
    await Promise.all(docs.map((doc) => this.flushDoc(doc)));
  }

  /** Saves everything before the app goes away. True if all of it is safe:
   *  in its file, or stashed for the next launch. */
  async flushForExit(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.flush(), new Promise((resolve) => (timer = setTimeout(resolve, EXIT_LIMIT_MS)))]);
    clearTimeout(timer);
    return this.stashAll();
  }

  /** Stashes whatever is unsaved, synchronously. */
  stashAll(): boolean {
    return this.under().every((doc) => doc.source === null || this.stash(doc));
  }

  /**
   * Runs an operation that renames, moves or deletes `path`: first saves
   * what's unsaved in it, then keeps saves away until it's done, so that none
   * brings the old file back. `operation` returns the new path, or null if
   * the file is gone. Text typed meanwhile follows the file to its new place.
   *
   * `onMoved` runs in the same step as the documents moving, for the
   * selection to follow without an editor seeing one but not the other.
   */
  async relocate(
    path: string,
    operation: () => Promise<string | null>,
    onMoved: (newPath: string | null) => void = () => {},
  ): Promise<string | null> {
    await this.flush(path);
    const docs = this.under(path);
    for (const doc of docs) doc.locks++;
    try {
      await Promise.all(docs.map((doc) => doc.queue));
      const newPath = await operation();
      for (const doc of docs) {
        this.unstash(doc);
        this.docs.delete(doc.path);
        if (newPath === null) {
          doc.source = null;
          continue;
        }
        doc.path = newPath + doc.path.slice(path.length);
        this.docs.set(doc.path, doc);
      }
      onMoved(newPath);
      this.changed();
      return newPath;
    } finally {
      for (const doc of docs) {
        doc.locks--;
        if (doc.source !== null) void this.save(doc);
      }
    }
  }

  /**
   * Another window renamed, moved (`newPath`) or deleted (null) `path`, which
   * this store may have open too. Its documents follow, so a save here goes
   * to the new place rather than bringing the old file back. Unsaved text
   * for a deleted file is kept, like any other unsaved text: it's saved,
   * and the file comes back with it, rather than dropped.
   */
  followRelocation(path: string, newPath: string | null): void {
    for (const doc of this.under(path)) {
      if (newPath === null) {
        if (doc.source !== null) continue;
        this.docs.delete(doc.path);
        doc.base = null;
        continue;
      }
      const wasStashed = doc.stashed;
      this.unstash(doc);
      this.docs.delete(doc.path);
      doc.path = newPath + doc.path.slice(path.length);
      this.docs.set(doc.path, doc);
      if (wasStashed) this.stash(doc);
    }
    this.changed();
  }

  // --- stash -------------------------------------------------------------

  /** Takes up the text a previous run couldn't save. It goes into its file
   *  if that hasn't changed since; otherwise it's a conflict like any other. */
  recover(): void {
    const storage = this.storage();
    if (!storage) return;
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const key of keys) {
      if (!key?.startsWith(this.stashPrefix)) continue;
      try {
        const { base, text } = JSON.parse(storage.getItem(key) ?? "") as { base?: unknown; text?: unknown };
        if (typeof text !== "string") continue;
        const doc = this.docFor(key.slice(this.stashPrefix.length));
        if (doc.source !== null) continue;
        doc.base = typeof base === "string" ? base : null;
        doc.source = text;
        doc.stashed = true;
        this.changed(doc);
        void this.save(doc);
      } catch {
        // Not something we wrote; leave it alone.
      }
    }
  }

  private stash(doc: Doc): boolean {
    const storage = this.storage();
    if (!storage) return false;
    const key = this.stashPrefix + doc.path;
    const text = textOf(doc);
    // Without the base if there's no room for both: it only serves to tell
    // whether the file changed in between, and without it we ask.
    for (const base of [doc.base, null]) {
      try {
        storage.setItem(key, JSON.stringify({ base, text }));
        doc.stashed = true;
        return true;
      } catch {
        // Full.
      }
    }
    return false;
  }

  private unstash(doc: Doc) {
    if (!doc.stashed) return;
    doc.stashed = false;
    try {
      this.storage()?.removeItem(this.stashPrefix + doc.path);
    } catch {
      // Comes up again at the next launch, where it matches the file.
    }
  }

  // --- bookkeeping -------------------------------------------------------

  private startConflict(doc: Doc, theirs: string) {
    doc.conflict = true;
    doc.theirs = theirs;
    doc.error = null;
    this.stash(doc);
    this.changed(doc);
  }

  private endConflict(doc: Doc) {
    doc.conflict = false;
    doc.theirs = null;
    this.changed(doc);
    void this.save(doc);
  }

  /** The file holds everything. */
  private settled(doc: Doc) {
    if (doc.saveTimer) clearTimeout(doc.saveTimer);
    if (doc.deadline) clearTimeout(doc.deadline);
    doc.saveTimer = doc.deadline = null;
    doc.source = null;
    doc.conflict = false;
    doc.theirs = null;
    doc.error = null;
    this.unstash(doc);
    this.changed(doc);
  }

  private docFor(path: string): Doc {
    let doc = this.docs.get(path);
    if (!doc) {
      doc = {
        path,
        base: null,
        source: null,
        edits: 0,
        writes: 0,
        conflict: false,
        theirs: null,
        error: null,
        locks: 0,
        queue: Promise.resolve(),
        saveTimer: null,
        deadline: null,
        adopt: null,
        stashed: false,
        state: NOT_LOADED,
      };
      this.docs.set(path, doc);
    }
    return doc;
  }

  private under(path?: string): Doc[] {
    const docs = [...this.docs.values()];
    return path === undefined ? docs : docs.filter((doc) => isUnder(doc.path, path));
  }

  /** Forgets the oldest files that are neither open nor unsaved. */
  private evict(keep: string) {
    const idle = this.under().filter((doc) => doc.source === null && !doc.adopt && !doc.locks && doc.path !== keep);
    for (const doc of idle.slice(0, Math.max(0, idle.length - MAX_CLEAN_DOCS))) this.docs.delete(doc.path);
  }

  private changed(doc?: Doc) {
    if (doc) {
      doc.state = {
        loaded: doc.base !== null || doc.source !== null,
        unsaved: doc.source !== null,
        conflict: doc.conflict,
        error: doc.error,
      };
    }
    const attention = this.under()
      .filter((d) => d.conflict || d.error)
      .map((d) => d.path);
    if (attention.join("\n") !== this.attention.join("\n")) this.attention = attention;
    for (const listener of this.listeners) listener();
  }
}

function textOf(doc: Doc): string | null {
  return typeof doc.source === "function" ? doc.source() : (doc.source ?? doc.base);
}
