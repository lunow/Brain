import { describe, expect, it } from "vitest";
import { EMPTY_HISTORY, pruneHistory, pushHistory, repointHistory, stepHistory, type FileHistory } from "./fileHistory";

function open(...files: string[]): FileHistory {
  return files.reduce((h, file) => pushHistory(h, { folder: "/ws", file }), EMPTY_HISTORY);
}
const files = (h: FileHistory) => h.entries.map((e) => e.file);

describe("fileHistory", () => {
  it("pushes opened files and ignores reopening the current one", () => {
    const h = pushHistory(open("/ws/a", "/ws/b"), { folder: "/ws", file: "/ws/b" });
    expect(files(h)).toEqual(["/ws/a", "/ws/b"]);
    expect(h.index).toBe(1);
  });

  it("steps back and forward, stopping at either end", () => {
    const h = open("/ws/a", "/ws/b", "/ws/c");
    const back = stepHistory(h, -1, "/ws/c")!;
    expect(back.entries[back.index].file).toBe("/ws/b");
    const fwd = stepHistory(back, 1, "/ws/b")!;
    expect(fwd.entries[fwd.index].file).toBe("/ws/c");
    expect(stepHistory(fwd, 1, "/ws/c")).toBeNull();
    expect(stepHistory(open("/ws/a"), -1, "/ws/a")).toBeNull();
  });

  it("drops the forward entries when a new file is opened after going back", () => {
    const back = stepHistory(open("/ws/a", "/ws/b", "/ws/c"), -1, "/ws/c")!;
    const h = pushHistory(back, { folder: "/ws", file: "/ws/d" });
    expect(files(h)).toEqual(["/ws/a", "/ws/b", "/ws/d"]);
    expect(h.index).toBe(2);
  });

  it("goes back to the closed file itself when nothing is open", () => {
    const h = stepHistory(open("/ws/a", "/ws/b"), -1, null)!;
    expect(h.entries[h.index].file).toBe("/ws/b");
  });

  it("follows renames of files and of the folders holding them", () => {
    const h = repointHistory(open("/ws/notes/a", "/ws/b"), "/ws/notes", "/ws/archive");
    expect(files(h)).toEqual(["/ws/archive/a", "/ws/b"]);
    expect(files(repointHistory(h, "/ws/b", "/ws/c"))).toEqual(["/ws/archive/a", "/ws/c"]);
    // A sibling sharing the prefix is left alone.
    expect(files(repointHistory(open("/ws/bb"), "/ws/b", "/ws/x"))).toEqual(["/ws/bb"]);
  });

  it("prunes deleted files and merges the neighbours left side by side", () => {
    const h = pruneHistory(open("/ws/a", "/ws/b", "/ws/a", "/ws/c"), "/ws/b");
    expect(files(h)).toEqual(["/ws/a", "/ws/c"]);
    expect(h.index).toBe(1);
    const cur = pruneHistory(open("/ws/a", "/ws/b", "/ws/c"), "/ws/c");
    expect(files(cur)).toEqual(["/ws/a", "/ws/b"]);
    expect(cur.index).toBe(1);
    expect(pruneHistory(open("/ws/a"), "/ws/a")).toEqual(EMPTY_HISTORY);
  });
});
