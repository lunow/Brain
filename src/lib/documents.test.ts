import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tauri-commands", () => ({ readFile: vi.fn(), writeFile: vi.fn() }));

import { adoptOrphanedStashes } from "./documents";

function fakeStorage(entries: Record<string, string>) {
  const items = new Map(Object.entries(entries));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

describe("adoptOrphanedStashes", () => {
  it("moves a closed window's stash to the main window, unless main has one for that file", () => {
    const storage = fakeStorage({
      "write:unsaved@doc-1:/w/a.md": "A",
      "write:unsaved@doc-1:/w/b.md": "B-doc",
      "write:unsaved:/w/b.md": "B-main",
    });
    adoptOrphanedStashes(storage);
    expect(Object.fromEntries(storage.items)).toEqual({
      "write:unsaved:/w/a.md": "A",
      "write:unsaved@doc-1:/w/b.md": "B-doc",
      "write:unsaved:/w/b.md": "B-main",
    });
  });
});
