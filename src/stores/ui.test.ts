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
