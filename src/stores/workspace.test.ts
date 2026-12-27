import { describe, expect, it } from "vitest";
import { fileForNewWindow, useWorkspaceStore } from "./workspace";

describe("fileForNewWindow", () => {
  it("takes the open file, else the one the history is on", () => {
    const store = useWorkspaceStore.getState();
    store.selectFile(null);
    useWorkspaceStore.setState({ fileHistory: { entries: [], index: -1 } });
    expect(fileForNewWindow()).toBeNull();

    store.selectFile("/w/a.md");
    store.selectFile("/w/b.md");
    expect(fileForNewWindow()?.file).toBe("/w/b.md");

    // ⌘W: nothing open, the history still remembers it.
    store.selectFile(null);
    expect(fileForNewWindow()?.file).toBe("/w/b.md");

    // Back to b (the file just closed), back again to a, then closed.
    store.goBack();
    store.goBack();
    store.selectFile(null);
    expect(fileForNewWindow()?.file).toBe("/w/a.md");
  });
});
