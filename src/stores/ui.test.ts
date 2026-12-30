import { describe, expect, it } from "vitest";
import { useUiStore } from "./ui";

describe("panel visibility in fullscreen", () => {
  it("ignores the column toggles while fullscreen is on", () => {
    const before = useUiStore.getState();
    const { treeVisible, fileListVisible, rightSidebarVisible } = before;
    before.toggleFullscreen();
    const s = useUiStore.getState();
    s.toggleTreeVisible();
    s.toggleFileListVisible();
    s.toggleRightSidebarVisible();
    expect(useUiStore.getState()).toMatchObject({ treeVisible, fileListVisible, rightSidebarVisible });

    useUiStore.getState().exitFullscreen();
    useUiStore.getState().toggleTreeVisible();
    expect(useUiStore.getState().treeVisible).toBe(!treeVisible);
  });
});

describe("text size", () => {
  it("is kept apart for text and tables, and within bounds", () => {
    const { incrementFontScale, decrementFontScale, resetFontScale } = useUiStore.getState();
    for (let i = 0; i < 20; i++) incrementFontScale("table");
    decrementFontScale("text");
    expect(useUiStore.getState().fontScales).toEqual({ text: 0.9, table: 1.6 });
    resetFontScale("table");
    expect(useUiStore.getState().fontScales).toEqual({ text: 0.9, table: 1 });
    for (let i = 0; i < 20; i++) decrementFontScale("text");
    expect(useUiStore.getState().fontScales.text).toBe(0.8);
    resetFontScale("text");
  });
});
