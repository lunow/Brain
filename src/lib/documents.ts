import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ChangeSet, Text, type EditorState, type Transaction } from "@codemirror/state";
import { getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { windowLabel } from "@/lib/windowRole";

/**
 * This window's side of the document server (src-tauri/src/docs/). The
 * server owns every open file's text for all windows and alone decides what
 * is written to disk; a window opens files, sends its edits, and hears
 * everyone's.
 *
 * - The markdown editor edits through a CollabSession: its changes go out
 *   as numbered CodeMirror changes, and changes from other windows (or from
 *   disk) come in through @codemirror/collab, so two windows can type into
 *   one file, each at its own scroll position.
 * - The CSV table hands over its whole text now and then (attach).
 * - Everything else reads: a file's state, its text, which files need the
 *   user (a conflict, a failing disk).
 */

export interface DocumentState {
  /** There is text to show. */
  loaded: boolean;
  unsaved: boolean;
  /** Another program changed the file while there was unsaved text. */
  conflict: boolean;
  /** Why the last save failed; it is being retried. */
  error: string | null;
}

/** A text, or how to get it: serializing a big table on every edit would be
 *  slow, so the CSV editor hands over a function. */
export type TextSource = string | (() => string);

export interface DocumentHandle {
  edit: (source: TextSource) => void;
  detach: () => void;
}

interface WireUpdate {
  clientId: string;
  /** A ChangeSet's toJSON(). */
  changes: unknown;
}

type ServerEvent =
  | { kind: "updates"; path: string; version: number; updates: WireUpdate[] }
  | { kind: "state"; path: string; state: DocumentState }
  | { kind: "attention"; paths: string[] }
  | { kind: "saved"; path: string }
  | { kind: "relocated"; from: string; to: string | null };

const NOT_LOADED: DocumentState = { loaded: false, unsaved: false, conflict: false, error: null };

/** How long the CSV table's edits gather before they're sent. */
const WHOLE_TEXT_DELAY_MS = 100;

/** This window's copy of a file it has open, kept at the server's version. */
interface Mirror {
  text: Text;
  version: number;
  opens: number;
}

type UpdatesListener = (version: number, updates: WireUpdate[]) => void;

const toText = (text: string) => Text.of(text.split("\n"));

let nextClient = 0;
/** One per editor: the server tells changes apart by who made them. */
export function newClientId(): string {
  nextClient += 1;
  return `${windowLabel}:${Date.now().toString(36)}:${nextClient}`;
}

class Documents {
  private mirrors = new Map<string, Mirror>();
  private opening = new Map<string, Promise<void>>();
  /** How many open() calls wait for a file that's being opened. Their holds
   *  are counted the moment the copy exists: telling the listeners makes
   *  React mount the editor and run its effects right away, and an editor
   *  that lets go (StrictMode mounts it twice) would otherwise close the
   *  file before open() had taken its hold. */
  private openers = new Map<string, number>();
  /** Events for a file arriving while it's being opened, replayed after. */
  private early = new Map<string, ServerEvent[]>();
  private states = new Map<string, DocumentState>();
  private attention: string[] = [];
  private listeners = new Set<() => void>();
  private updateListeners = new Map<string, Set<UpdatesListener>>();
  /** Live editors, whose text is newer than the mirror's until it's sent. */
  private liveText = new Map<string, () => string>();
  /** Sessions still getting their edits to the server. */
  private sending = new Set<Promise<void>>();
  /** Editors told when their file moves, so they keep sending to it. */
  private movers = new Set<(from: string, to: string | null) => void>();

  /** Called when a file was written (lists of files are out of date). */
  onSaved: (path: string) => void = () => {};
  /** Called when a file or folder was renamed, moved (to) or deleted (null),
   *  in any window. */
  onRelocated: (from: string, to: string | null) => void = () => {};

  constructor() {
    if (typeof window === "undefined") return;
    void listen<ServerEvent>("docs://event", ({ payload }) => this.receive(payload));
    void invoke<string[]>("docs_attention").then((paths) => {
      this.attention = paths;
      this.notify();
    }, () => {});
  }

  // --- reading -----------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** How a file this window has open stands. Loaded only once this window
   *  has its copy: another window having it open doesn't count. */
  state(path: string | null): DocumentState {
    return (path && this.mirrors.has(path) && this.states.get(path)) || NOT_LOADED;
  }

  /** Files whose text can't be saved without the user, or keeps failing to. */
  needingAttention = (): string[] => this.attention;

  /** The text to show for a file this window has open. */
  text(path: string): string | null {
    return this.liveText.get(path)?.() ?? this.mirrors.get(path)?.text.toString() ?? null;
  }

  /** The text and the version it's at, for an editor starting up. */
  snapshot(path: string): { text: string; version: number } | null {
    const mirror = this.mirrors.get(path);
    return mirror ? { text: mirror.text.toString(), version: mirror.version } : null;
  }

  // --- opening -----------------------------------------------------------

  /** Opens a file in this window, once however many parts of it ask.
   *  Rejects if it can't be read. Each open is matched by a close. */
  async open(path: string): Promise<void> {
    const mirror = this.mirrors.get(path);
    if (mirror) {
      mirror.opens++;
      void invoke("docs_refresh", { path }).catch(() => {});
      return;
    }
    let opening = this.opening.get(path);
    if (!opening) {
      this.early.set(path, []);
      opening = invoke<{ text: string; version: number; state: DocumentState }>("docs_open", { path })
        .then(({ text, version, state }) => {
          this.mirrors.set(path, { text: toText(text), version, opens: this.openers.get(path) ?? 0 });
          this.states.set(path, state);
          // Taken out before they're replayed: while the path is still in
          // `early`, receive() would queue each one again, and this loop
          // would never end (the server sends a "state" before every
          // docs_open answer).
          const early = this.early.get(path) ?? [];
          this.early.delete(path);
          for (const event of early) this.receive(event);
          this.notify();
        })
        .finally(() => {
          this.opening.delete(path);
          this.openers.delete(path);
          this.early.delete(path);
        });
      this.opening.set(path, opening);
    }
    this.openers.set(path, (this.openers.get(path) ?? 0) + 1);
    await opening;
  }

  /** One more hold on a file this window already has open. */
  retain(path: string) {
    const mirror = this.mirrors.get(path);
    if (mirror) mirror.opens++;
  }

  close(path: string) {
    const mirror = this.mirrors.get(path);
    if (!mirror || --mirror.opens > 0) return;
    this.mirrors.delete(path);
    void invoke("docs_close", { path }).catch(() => {});
  }

  /** Looks at the file again (the window came to the front). */
  refresh(path: string) {
    if (this.mirrors.has(path)) void invoke("docs_refresh", { path }).catch(() => {});
  }

  // --- the server's events -------------------------------------------------

  private receive(event: ServerEvent) {
    switch (event.kind) {
      case "updates": {
        const early = this.early.get(event.path);
        if (early) return void early.push(event);
        const mirror = this.mirrors.get(event.path);
        if (mirror) this.advance(event.path, mirror, event.version, event.updates);
        for (const listener of this.updateListeners.get(event.path) ?? []) listener(event.version, event.updates);
        return;
      }
      case "state":
        if (this.early.has(event.path)) return void this.early.get(event.path)!.push(event);
        this.states.set(event.path, event.state);
        return this.notify();
      case "attention":
        this.attention = event.paths;
        return this.notify();
      case "saved":
        return this.onSaved(event.path);
      case "relocated":
        this.follow(event.from, event.to);
        return this.onRelocated(event.from, event.to);
    }
  }

  /** Brings a mirror up to the server's version; asks for what it missed if
   *  an event got ahead of it. */
  private advance(path: string, mirror: Mirror, version: number, updates: WireUpdate[]) {
    if (version > mirror.version) {
      void this.missed(path, mirror.version).then((missed) => {
        if (missed && this.mirrors.get(path) === mirror) this.advance(path, mirror, mirror.version, missed);
      });
      return;
    }
    for (const update of updates.slice(mirror.version - version)) {
      mirror.text = ChangeSet.fromJSON(update.changes).apply(mirror.text);
      mirror.version++;
    }
  }

  /** A rename, move or deletion, from any window: this window's copies
   *  follow it. */
  private follow(from: string, to: string | null) {
    const under = (path: string) => path === from || path.startsWith(`${from}/`);
    const maps = [this.mirrors, this.states, this.updateListeners, this.liveText] as Map<string, unknown>[];
    for (const map of maps) {
      for (const [path, value] of [...map]) {
        if (!under(path)) continue;
        map.delete(path);
        if (to !== null) map.set(to + path.slice(from.length), value);
      }
    }
    for (const mover of [...this.movers]) mover(from, to);
    this.notify();
  }

  /** `path`, followed through renames and moves: `moved` gets the new path,
   *  or null once it's deleted. */
  followPath(path: string, moved: (path: string | null) => void): () => void {
    let current = path;
    const mover = (from: string, to: string | null) => {
      if (current !== from && !current.startsWith(`${from}/`)) return;
      current = to === null ? "" : to + current.slice(from.length);
      moved(to === null ? null : current);
    };
    this.movers.add(mover);
    return () => void this.movers.delete(mover);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  /** Changes accepted for `path`, as they're announced. */
  onUpdates(path: string, listener: UpdatesListener): () => void {
    let set = this.updateListeners.get(path);
    if (!set) this.updateListeners.set(path, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }

  // --- editing -----------------------------------------------------------

  push(path: string, version: number, updates: WireUpdate[]): Promise<"accepted" | "rejected"> {
    return invoke("docs_push", { path, version, updates });
  }

  /** What a window that fell behind missed, or null if it must reopen. */
  missed(path: string, version: number): Promise<WireUpdate[] | null> {
    return invoke<WireUpdate[] | null>("docs_missed", { path, version }).catch(() => null);
  }

  /** The live text of an editor that's ahead of the mirror. */
  showing(path: string, text: () => string): () => void {
    this.liveText.set(path, text);
    // By value, not by path: the entry moves with the file.
    return () => {
      for (const [key, value] of this.liveText) if (value === text) this.liveText.delete(key);
    };
  }

  /** Until it's through, the window waits before closing. */
  track(sending: Promise<void>) {
    this.sending.add(sending);
    void sending.finally(() => this.sending.delete(sending));
  }

  /** Connects an editor that works on whole texts (the CSV table). `show` is
   *  called with the text when another window or program changed it, never
   *  while this one has edits it hasn't sent. */
  attach(opened: string, show: (text: string) => void): DocumentHandle {
    const clientId = newClientId();
    let path = opened;
    const unfollow = this.followPath(opened, (moved) => (path = moved ?? path));
    let pending: TextSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let sendingNow: Promise<void> | null = null;

    const send = async (): Promise<void> => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (sendingNow) await sendingNow;
      if (pending === null) return;
      const source = pending;
      pending = null;
      const text = typeof source === "function" ? source() : source;
      sendingNow = invoke<void>("docs_replace", { path, clientId, text })
        .catch(() => {})
        .finally(() => (sendingNow = null));
      this.track(sendingNow);
      await sendingNow;
    };

    const unlisten = this.onUpdates(path, (_version, updates) => {
      if (pending !== null || sendingNow) return;
      if (updates.every((u) => u.clientId === clientId)) return;
      const text = this.mirrors.get(path)?.text.toString();
      if (text !== undefined) show(text);
    });
    const unshow = this.showing(path, () => {
      const source = pending;
      if (source === null) return this.mirrors.get(path)?.text.toString() ?? "";
      return typeof source === "function" ? source() : source;
    });
    this.retain(path);

    return {
      edit: (source) => {
        pending = source;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void send(), WHOLE_TEXT_DELAY_MS);
      },
      detach: () => {
        unlisten();
        unshow();
        unfollow();
        const last = send();
        this.track(last);
        void last.finally(() => this.close(path));
      },
    };
  }

  /** Waits until every edit made in this window has reached the server
   *  (at most `ms`). Before the window closes. */
  async sent(ms = 2000): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
    const all = (async () => {
      while (this.sending.size > 0) await Promise.all([...this.sending]);
    })();
    await Promise.race([all, limit]);
    clearTimeout(timer);
  }

  // --- conflicts and file operations -----------------------------------------

  keepMine(path: string) {
    void invoke("docs_keep_mine", { path }).catch(() => {});
  }

  /** The user gives up their text for the file's. False if it can't be read. */
  discard(path: string): Promise<boolean> {
    return invoke<boolean>("docs_discard", { path }).catch(() => false);
  }

  /** Saves what's unsaved in `path` (a file or folder); true once on disk. */
  flush(path: string): Promise<boolean> {
    return invoke<boolean>("docs_flush", { path }).catch(() => false);
  }

  /** Renames, moves and deletes go through the server, which saves what's
   *  unsaved in them first and keeps saves away until they're done. */
  rename(path: string, newName: string): Promise<string> {
    return invoke("docs_rename", { path, newName });
  }
  move(srcPath: string, destDir: string): Promise<string> {
    return invoke("docs_move", { srcPath, destDir });
  }
  remove(path: string): Promise<void> {
    return invoke("docs_delete", { path });
  }
}

/** The window's one connection to the document server. */
export const documents = new Documents();

/**
 * A markdown editor's link to the server: sends its changes, takes in
 * everyone else's, and when the editor goes away keeps going on its own
 * until what was typed has been accepted.
 */
export class CollabSession {
  private pushing = false;
  private stopped = false;
  private unlisten: () => void;
  private unshow: () => void;
  private unfollow: () => void;
  private done: (() => void) | null = null;
  /** Set once the editor is gone: the session carries the state itself. */
  private headless: EditorState | null = null;

  constructor(
    private path: string,
    private view: { state: EditorState; dispatch: (tr: Transaction) => void },
    /** The server turned the changes away as broken, or the window fell too
     *  far behind: start again from the server's text. */
    private resync: () => void,
  ) {
    documents.retain(path);
    this.unlisten = documents.onUpdates(path, (version, updates) => this.receive(version, updates));
    this.unshow = documents.showing(path, () => this.state.doc.toString());
    // The listeners above move with the file (Documents.follow); the path
    // this session sends to has to as well.
    this.unfollow = documents.followPath(path, (moved) => {
      if (moved === null) this.stop();
      else this.path = moved;
    });
  }

  private get state(): EditorState {
    return this.headless ?? this.view.state;
  }

  private apply(tr: Transaction) {
    if (this.headless) this.headless = tr.state;
    else this.view.dispatch(tr);
  }

  private receive(version: number, updates: WireUpdate[]) {
    const synced = getSyncedVersion(this.state);
    if (version > synced) {
      void documents.missed(this.path, synced).then((missed) => {
        if (this.stopped) return;
        if (missed) this.receive(synced, missed);
        else this.resync();
      });
      return;
    }
    const fresh = updates.slice(synced - version);
    if (fresh.length === 0) return;
    this.apply(
      receiveUpdates(
        this.state,
        fresh.map((u) => ({ changes: ChangeSet.fromJSON(u.changes), clientID: u.clientId })),
      ),
    );
    this.push();
    this.finishIfDone();
  }

  /** Sends what's been typed and not yet accepted. Called after every local
   *  change and after taking in others' changes. One push at a time; one
   *  that's turned away (another window got in first) is sent again once
   *  its changes have been rebased onto theirs. */
  push() {
    if (this.pushing || this.stopped) return;
    const updates = sendableUpdates(this.state);
    if (updates.length === 0) return this.finishIfDone();
    this.pushing = true;
    const version = getSyncedVersion(this.state);
    const sent = documents
      .push(
        this.path,
        version,
        updates.map((u) => ({ clientId: u.clientID, changes: u.changes.toJSON() })),
      )
      .then(
        (result) => {
          this.pushing = false;
          // Turned away and the missing changes are already in: again now.
          // Otherwise the event that confirms or rebases them calls push.
          if (result === "rejected" && getSyncedVersion(this.state) !== version) this.push();
        },
        () => {
          this.pushing = false;
          this.resync();
        },
      );
    documents.track(sent);
  }

  /** The editor goes away. What's still unsent is sent without it. */
  detach(): Promise<void> {
    this.headless = this.view.state;
    this.unshow();
    const finished = new Promise<void>((resolve) => (this.done = resolve));
    documents.track(finished);
    this.push();
    this.finishIfDone();
    return finished;
  }

  private finishIfDone() {
    if (!this.headless || !this.done || this.pushing || sendableUpdates(this.state).length > 0) return;
    this.stop();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.unlisten();
    this.unshow();
    this.unfollow();
    this.done?.();
    documents.close(this.path);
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
