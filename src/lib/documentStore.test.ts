import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentStore, RETRY_MS, SAVE_DEADLINE_MS, SAVE_DELAY_MS, type StashStorage } from "./documentStore";

/** A disk whose writes take time and can fail. */
class FakeDisk {
  files = new Map<string, string>();
  writes: string[] = [];
  writeMs = 0;
  failing = false;

  io = {
    read: async (path: string) => {
      const text = this.files.get(path);
      if (text === undefined) throw new Error("not found");
      return text;
    },
    readSettled: async (path: string) => this.files.get(path) ?? null,
    write: async (path: string, text: string) => {
      const ms = this.writeMs;
      if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
      if (this.failing) throw new Error("disk full");
      this.files.set(path, text);
      this.writes.push(text);
    },
  };
}

class FakeStorage implements StashStorage {
  items = new Map<string, string>();
  capacity = Infinity;
  get length() {
    return this.items.size;
  }
  key = (i: number) => [...this.items.keys()][i] ?? null;
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => {
    if (value.length > this.capacity) throw new Error("quota");
    this.items.set(key, value);
  };
  removeItem = (key: string) => void this.items.delete(key);
}

const A = "/w/a.md";
let disk: FakeDisk;
let storage: FakeStorage;
let store: DocumentStore;

const newStore = () => new DocumentStore(disk.io, () => storage);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function openEditor(path = A) {
  await store.open(path);
  const shown: string[] = [];
  return { ...store.attach(path, (text) => shown.push(text)), shown };
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = new FakeDisk();
  disk.files.set(A, "one");
  storage = new FakeStorage();
  store = newStore();
});
afterEach(() => vi.useRealTimers());

describe("DocumentStore", () => {
  it("saves what was typed right before switching to another file", async () => {
    const editor = await openEditor();
    editor.edit("one two");
    editor.detach();
    await tick();
    expect(disk.files.get(A)).toBe("one two");
  });

  it("shows unsaved text when a file is reopened before its save is through", async () => {
    disk.writeMs = 500;
    const editor = await openEditor();
    editor.edit("one two");
    editor.detach();
    await tick();
    expect(disk.files.get(A)).toBe("one");
    void store.open(A);
    expect(store.text(A)).toBe("one two");
    await tick(1000);
    expect(store.text(A)).toBe("one two");
    expect(store.state(A).unsaved).toBe(false);
  });

  it("saves after a pause, and regularly while typing without one", async () => {
    const editor = await openEditor();
    editor.edit("x");
    await tick(SAVE_DELAY_MS);
    expect(disk.files.get(A)).toBe("x");

    for (let ms = 0; ms <= SAVE_DEADLINE_MS; ms += 100) {
      editor.edit(`typing ${ms}`);
      await tick(100);
    }
    expect(disk.files.get(A)).toMatch(/^typing/);
  });

  it("never lets an older save land on a newer one", async () => {
    const editor = await openEditor();
    disk.writeMs = 1000;
    editor.edit("older");
    void store.flush();
    await tick(10);
    disk.writeMs = 1;
    editor.edit("newer");
    await Promise.all([store.flush(), tick(5000)]);
    expect(disk.writes).toEqual(["older", "newer"]);
    expect(store.state(A).unsaved).toBe(false);
  });

  it("keeps and retries text whose save failed", async () => {
    const editor = await openEditor();
    disk.failing = true;
    editor.edit("precious");
    editor.detach();
    await tick();
    expect(store.state(A)).toMatchObject({ unsaved: true, error: "disk full" });
    expect(store.needingAttention()).toEqual([A]);
    expect(store.text(A)).toBe("precious");
    expect(storage.length).toBe(1);

    disk.failing = false;
    await tick(RETRY_MS);
    expect(disk.files.get(A)).toBe("precious");
    expect(store.state(A)).toMatchObject({ unsaved: false, error: null });
    expect(store.needingAttention()).toEqual([]);
    expect(storage.length).toBe(0);
  });

  it("adopts another program's change only when nothing is unsaved", async () => {
    const editor = await openEditor();
    disk.files.set(A, "theirs");
    await store.refresh(A);
    expect(editor.shown).toEqual(["theirs"]);

    editor.edit("mine");
    disk.files.set(A, "theirs again");
    await store.refresh(A);
    expect(editor.shown).toEqual(["theirs"]);
    expect(store.state(A).conflict).toBe(true);
    expect(store.text(A)).toBe("mine");
  });

  it("doesn't overwrite a change it hasn't been told about yet", async () => {
    const editor = await openEditor();
    disk.files.set(A, "theirs");
    editor.edit("mine");
    await tick(SAVE_DELAY_MS);
    expect(disk.files.get(A)).toBe("theirs");
    expect(store.state(A).conflict).toBe(true);

    store.keepMine(A);
    await tick();
    expect(disk.files.get(A)).toBe("mine");
    expect(store.state(A)).toMatchObject({ unsaved: false, conflict: false });
  });

  it("gives up unsaved text only when told to, and only if there is something to load", async () => {
    const editor = await openEditor();
    disk.files.set(A, "theirs");
    editor.edit("mine");
    await store.refresh(A);
    disk.files.delete(A);
    expect(await store.discard(A)).toBe(false);
    expect(store.text(A)).toBe("mine");
    disk.files.set(A, "theirs");
    expect(await store.discard(A)).toBe(true);
    expect(editor.shown).toEqual(["theirs"]);
  });

  it("ignores a read that was overtaken by our own save", async () => {
    const editor = await openEditor();
    const slowRead = { done: (_: string) => {} };
    const { readSettled } = disk.io;
    disk.io.readSettled = () => new Promise((resolve) => (slowRead.done = resolve as (_: string) => void));
    const refreshed = store.refresh(A);
    await tick();
    editor.edit("new text");
    await store.flush();
    disk.io.readSettled = readSettled;
    slowRead.done("one");
    await refreshed;
    expect(editor.shown).toEqual([]);
    expect(store.text(A)).toBe("new text");
  });

  it("takes unsaved text along when the file or its folder is renamed", async () => {
    const editor = await openEditor();
    editor.edit("before");
    await store.relocate("/w", async () => {
      expect(disk.files.get(A)).toBe("before");
      disk.files.set("/v/a.md", disk.files.get(A)!);
      disk.files.delete(A);
      editor.edit("typed during the rename");
      await tick(SAVE_DELAY_MS * 2);
      return "/v";
    });
    await tick(SAVE_DELAY_MS);
    expect(Object.fromEntries(disk.files)).toEqual({ "/v/a.md": "typed during the rename" });
    editor.edit("and after");
    await store.flush();
    expect(Object.fromEntries(disk.files)).toEqual({ "/v/a.md": "and after" });
  });

  it("keeps the text when a rename fails, and doesn't bring back a deleted file", async () => {
    const editor = await openEditor();
    editor.edit("text");
    await expect(store.relocate(A, () => Promise.reject(new Error("exists")))).rejects.toThrow("exists");
    editor.edit("more text");
    await store.flush();
    expect(disk.files.get(A)).toBe("more text");

    await store.relocate(A, async () => {
      disk.files.delete(A);
      return null;
    });
    editor.detach();
    await tick(10_000);
    expect(disk.files.has(A)).toBe(false);
  });

  it("saves on exit, and stashes what it can't save for the next launch", async () => {
    let editor = await openEditor();
    editor.edit("last words");
    expect(await store.flushForExit()).toBe(true);
    expect(disk.files.get(A)).toBe("last words");
    expect(storage.length).toBe(0);

    disk.failing = true;
    editor.edit("unsaveable");
    expect(await store.flushForExit()).toBe(true);
    vi.clearAllTimers();

    disk.failing = false;
    store = newStore();
    store.recover();
    expect(store.text(A)).toBe("unsaveable");
    await tick();
    expect(disk.files.get(A)).toBe("unsaveable");
    expect(storage.length).toBe(0);

    // With the disk hanging, exit doesn't wait forever.
    editor = await openEditor();
    disk.writeMs = 1e9;
    editor.edit("hanging");
    const exit = store.flushForExit();
    await tick(5000);
    expect(await exit).toBe(true);
    expect(storage.length).toBe(1);
  });

  it("refuses to exit when text is safe nowhere", async () => {
    const editor = await openEditor();
    disk.failing = true;
    storage.capacity = 0;
    editor.edit("unsaveable");
    expect(await store.flushForExit()).toBe(false);
  });

  it("asks when a stashed text's file changed in the meantime", async () => {
    storage.setItem(`write:unsaved:${A}`, JSON.stringify({ base: "zero", text: "stashed" }));
    store.recover();
    await tick();
    expect(disk.files.get(A)).toBe("one");
    expect(store.state(A).conflict).toBe(true);
    expect(store.text(A)).toBe("stashed");
  });

  it("calls a text source only when it's needed", async () => {
    const editor = await openEditor();
    const serialize = vi.fn(() => "a,b");
    for (let i = 0; i < 5; i++) editor.edit(serialize);
    expect(serialize).not.toHaveBeenCalled();
    await tick(SAVE_DELAY_MS);
    expect(disk.files.get(A)).toBe("a,b");
    expect(serialize).toHaveBeenCalledTimes(1);
  });
});

describe("DocumentStore across windows", () => {
  it("saves to the new path when another window renamed the file", async () => {
    const editor = await openEditor();
    editor.edit("one two");
    // The other window renamed it on disk, then told this one.
    disk.files.set("/w/b.md", disk.files.get(A)!);
    disk.files.delete(A);
    store.followRelocation(A, "/w/b.md");
    await tick(SAVE_DELAY_MS);
    expect(disk.files.get("/w/b.md")).toBe("one two");
    expect(disk.files.has(A)).toBe(false);
  });

  it("forgets a deleted file with nothing unsaved, keeps unsaved text", async () => {
    await store.open(A);
    store.followRelocation(A, null);
    expect(store.text(A)).toBeNull();

    const editor = await openEditor();
    editor.edit("keep me");
    store.followRelocation(A, null);
    expect(store.text(A)).toBe("keep me");
  });

  it("recovers only its own window's stash", async () => {
    storage.setItem("write:unsaved@doc-2:" + A, JSON.stringify({ base: "one", text: "theirs" }));
    const mine = new DocumentStore(disk.io, () => storage);
    mine.recover();
    expect(mine.text(A)).toBeNull();

    const other = new DocumentStore(disk.io, () => storage, "write:unsaved@doc-2:");
    other.recover();
    expect(other.text(A)).toBe("theirs");
  });
});
