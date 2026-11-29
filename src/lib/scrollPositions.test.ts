import { describe, expect, it } from "vitest";
import { forgetScrollPositions, loadScrollPosition, repointScrollPositions, saveScrollPosition } from "./scrollPositions";

describe("scrollPositions", () => {
  it("keeps one position per file, of whatever shape the editor stores", () => {
    saveScrollPosition("/ws/a.md", { pos: 120, offset: -4 });
    saveScrollPosition("/ws/t.csv", { row: 40, offset: 3, left: 200 });
    expect(loadScrollPosition("/ws/a.md")).toEqual({ pos: 120, offset: -4 });
    expect(loadScrollPosition("/ws/t.csv")).toEqual({ row: 40, offset: 3, left: 200 });
    expect(loadScrollPosition("/ws/other.md")).toBeNull();
  });

  it("follows renames of a folder to the files inside it, and forgets deleted ones", () => {
    saveScrollPosition("/ws/notes/b.md", { pos: 1, offset: 0 });
    saveScrollPosition("/ws/notesX/c.md", { pos: 2, offset: 0 });
    repointScrollPositions("/ws/notes", "/ws/archive");
    expect(loadScrollPosition("/ws/notes/b.md")).toBeNull();
    expect(loadScrollPosition("/ws/archive/b.md")).toEqual({ pos: 1, offset: 0 });
    expect(loadScrollPosition("/ws/notesX/c.md")).toEqual({ pos: 2, offset: 0 });
    forgetScrollPositions("/ws/archive");
    expect(loadScrollPosition("/ws/archive/b.md")).toBeNull();
  });
});
