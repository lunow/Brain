import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text, type Transaction } from "@codemirror/state";
import { collab } from "@codemirror/collab";

/* A fake document server with the real one's rules (src-tauri/src/docs/
   core.rs): changes are accepted only when based on the current version,
   and every accepted change is announced to everyone. Answers and events
   arrive asynchronously and in either order, as Tauri's do. */
const server = {
  text: Text.of(["ab"]),
  version: 0,
  history: [] as { clientId: string; changes: unknown }[],
  listener: null as null | ((event: { payload: unknown }) => void),
  /** Delivers events this long after the answer (negative: before). */
  eventLag: 0,
};

function announce(event: unknown) {
  const deliver = () => server.listener?.({ payload: event });
  setTimeout(deliver, Math.max(0, server.eventLag));
}

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: (event: { payload: unknown }) => void) => {
    server.listener = handler;
    return () => {};
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    await new Promise((resolve) => setTimeout(resolve, server.eventLag < 0 ? -server.eventLag : 1));
    switch (cmd) {
      case "docs_attention":
        return [];
      case "docs_open":
        // As the real server does: the file's state is announced before
        // the answer, so it reaches the window while the file is opening.
        server.listener?.({
          payload: { kind: "state", path: args.path, state: { loaded: true, unsaved: false, conflict: false, error: null } },
        });
        return {
          text: server.text.toString(),
          version: server.version,
          state: { loaded: true, unsaved: false, conflict: false, error: null },
        };
      case "docs_push": {
        const { path, version, updates } = args as { path: string; version: number; updates: { clientId: string; changes: unknown }[] };
        if (version !== server.version) return "rejected";
        for (const u of updates) server.text = ChangeSet.fromJSON(u.changes).apply(server.text);
        announce({ kind: "updates", path, version: server.version, updates });
        server.history.push(...updates);
        server.version += updates.length;
        return "accepted";
      }
      case "docs_missed": {
        const { version } = args as { version: number };
        return server.history.slice(version);
      }
      default:
        return null;
    }
  },
}));

vi.mock("@/lib/windowRole", () => ({ windowLabel: "test" }));

// The connection subscribes to the server's events only in a window.
(globalThis as { window?: unknown }).window ??= globalThis;
const { documents, CollabSession, newClientId } = await import("./documents");

/* A file of its own per test: the window's connection is one for the
   whole module, and keeps the files it has open. */
let A = "";
let nextFile = 0;

/** An editor: a state and a dispatch, as the session sees an EditorView. */
function editor() {
  const snapshot = documents.snapshot(A)!;
  const view = {
    state: EditorState.create({ doc: snapshot.text, extensions: collab({ startVersion: snapshot.version, clientID: newClientId() }) }),
    dispatch(tr: Transaction) {
      view.state = tr.state;
      if (tr.docChanged) session.push();
    },
  };
  const session = new CollabSession(A, view, () => {
    throw new Error("resync");
  });
  const type = (at: number, text: string) => view.dispatch(view.state.update({ changes: { from: at, insert: text } }));
  return { view, session, type };
}

const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 5));
};

beforeEach(async () => {
  server.text = Text.of(["ab"]);
  server.version = 0;
  server.history = [];
  server.eventLag = 0;
  A = `/w/${++nextFile}.md`;
  await documents.open(A);
});

describe("CollabSession", () => {
  for (const lag of [0, 10, -10]) {
    it(`keeps both windows' typing when they type at once (events ${lag < 0 ? "before" : "after"} answers)`, async () => {
      server.eventLag = lag;
      const left = editor();
      const right = editor();
      left.type(0, "X");
      right.type(2, "Y");
      left.type(1, "1");
      right.type(0, "Z");
      await settle();
      const text = server.text.toString();
      expect(text.length).toBe(6);
      for (const ch of ["X", "1", "Y", "Z", "a", "b"]) expect(text).toContain(ch);
      expect(left.view.state.doc.toString()).toBe(text);
      expect(right.view.state.doc.toString()).toBe(text);
      // The window's own copy is at the server's version too.
      expect(documents.snapshot(A)).toEqual({ text, version: server.version });
    });
  }

  it("still sends what was typed right before the editor went away", async () => {
    server.eventLag = 10;
    const left = editor();
    const right = editor();
    right.type(0, "R");
    left.type(2, "L");
    const gone = left.session.detach();
    await settle();
    await gone;
    expect(server.text.toString()).toBe("RabL");
    expect(right.view.state.doc.toString()).toBe("RabL");
  });

  it("serves the live editor's text before the mirror has caught up", async () => {
    const left = editor();
    left.type(2, "!");
    expect(documents.text(A)).toBe("ab!");
    await settle();
    expect(documents.text(A)).toBe("ab!");
  });
});

describe("opening", () => {
  it("takes in events that arrived while the file was opening, once", async () => {
    // Every open gets a "state" event before its answer (see the fake
    // docs_open above). Replaying them used to queue them again, forever.
    const B = `/w/${++nextFile}.md`;
    await documents.open(B);
    expect(documents.state(B).loaded).toBe(true);
    expect(documents.snapshot(B)).toEqual({ text: server.text.toString(), version: server.version });
  });

  it("keeps the file open when an editor lets go of it as soon as it's there", async () => {
    // Being told the file is there makes React mount the editor and run its
    // effects at once; StrictMode then unmounts it (a hold taken and let
    // go) before open() returns. That used to close the file under it.
    const B = `/w/${++nextFile}.md`;
    const unsubscribe = documents.subscribe(() => {
      if (!documents.state(B).loaded) return;
      unsubscribe();
      documents.retain(B);
      documents.close(B);
    });
    await documents.open(B);
    expect(documents.state(B).loaded).toBe(true);
    expect(documents.snapshot(B)).not.toBeNull();
  });
});
