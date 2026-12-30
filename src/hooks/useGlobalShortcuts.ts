import { useEffect } from "react";
import { openCurrentInNewWindow, useWorkspaceStore } from "@/stores/workspace";
import { useUiStore, hasRightSidebar } from "@/stores/ui";
import { useAppearanceStore } from "@/stores/appearance";
import { useFileOperations } from "./useFileOperations";
import { queryClient } from "@/lib/queryClient";
import { isCsvPath, listMarkdownFiles } from "@/lib/tauri-commands";
import { byName } from "@/lib/byName";

/** Opens the file above (-1) or below (1) the open one in its folder, in the
 *  tree's order. Reads the same cache entry as the tree's folder row, so an
 *  open folder answers at once. Stops at the first and last file. */
async function openSiblingFile(direction: -1 | 1) {
  const { selectedFilePath, selectFile } = useWorkspaceStore.getState();
  if (!selectedFilePath) return;
  const dir = selectedFilePath.slice(0, selectedFilePath.lastIndexOf("/"));
  const files = byName(
    await queryClient.fetchQuery({
      queryKey: ["markdownFiles", dir, false],
      queryFn: () => listMarkdownFiles(dir, false, false, true),
      staleTime: 5_000,
    }),
  );
  const index = files.findIndex((f) => f.path === selectedFilePath);
  const next = index === -1 ? undefined : files[index + direction];
  // The open file may have changed while the folder was being read.
  if (next && useWorkspaceStore.getState().selectedFilePath === selectedFilePath) selectFile(next.path);
}

/**
 * Cmd+K (jump-to-anything command palette), Cmd+N/Alt+Cmd+N (new file/folder),
 * Shift+Cmd+N (the open file, else the last one in the history, in a new window),
 * Cmd+W (close file), Shift+Cmd+R (rename selected file, else folder), Cmd+1/2/3/4 (writing mode:
 * Ideate/Explore/Write/Review), Cmd+Shift+1/2/3/4 (width presets: Narrow/Width/Full/Page), Cmd+D/Shift+Cmd+D (toggle Workspaces/
 * Content columns), Cmd+J (toggle right sidebar, in the modes that have one), Shift+Cmd+F (toggle fullscreen),
 * Shift+Cmd+B (toggle custom background/contrast colors), Cmd+Comma (Settings),
 * Escape (exit fullscreen), Cmd+Plus/Minus/0 (document text size — deliberately NOT
 * the WKWebView's own pinch/Cmd-zoom, which would zoom UI chrome and prose
 * together at a fixed native step; this resizes only the open document),
 * Ctrl+Alt+Left/Right (back/forward through the files opened), Alt+Shift+Up/Down
 * (previous/next file in the open file's folder), Enter with
 * nothing focused (into the open markdown file, at its end).
 */
/** Elements with their own use for Enter. */
const INTERACTIVE =
  "input, textarea, select, button, a[href], summary, [contenteditable=''], [contenteditable=true], [role=button], [role=link], [role=treeitem], [role=option], [role=menuitem], [role=tab], [tabindex]:not([tabindex='-1'])";

export function useGlobalShortcuts() {
  const selectedFolderPath = useWorkspaceStore((s) => s.selectedFolderPath);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const selectFile = useWorkspaceStore((s) => s.selectFile);
  const startRename = useWorkspaceStore((s) => s.startRename);
  const treeVisible = useUiStore((s) => s.treeVisible);
  const fileListVisible = useUiStore((s) => s.fileListVisible);
  const writingMode = useUiStore((s) => s.writingMode);
  const setWidthPreset = useUiStore((s) => s.setWidthPreset);
  const setWritingMode = useUiStore((s) => s.setWritingMode);
  const incrementFontScale = useUiStore((s) => s.incrementFontScale);
  const decrementFontScale = useUiStore((s) => s.decrementFontScale);
  const resetFontScale = useUiStore((s) => s.resetFontScale);
  const toggleCommandPalette = useUiStore((s) => s.toggleCommandPalette);
  // What the zoom keys are for, as FileEditor decides it: Explore shows no table.
  const csvSelected = useWorkspaceStore((s) => !!s.selectedFilePath && isCsvPath(s.selectedFilePath));
  const shownKind = csvSelected && writingMode !== "explore" ? "table" : "text";
  const toggleTreeVisible = useUiStore((s) => s.toggleTreeVisible);
  const toggleFileListVisible = useUiStore((s) => s.toggleFileListVisible);
  const toggleRightSidebarVisible = useUiStore((s) => s.toggleRightSidebarVisible);
  const fullscreenActive = useUiStore((s) => s.fullscreenActive);
  const toggleFullscreen = useUiStore((s) => s.toggleFullscreen);
  const exitFullscreen = useUiStore((s) => s.exitFullscreen);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const openSettings = useUiStore((s) => s.openSettings);
  const toggleCustomColors = useAppearanceStore((s) => s.toggleCustomColors);
  const { createFileMutation, createFolderMutation } = useFileOperations();

  // Back/forward with Ctrl+Alt+Left/Right — the same keys on Linux and
  // macOS, and clear of both Ctrl+arrows and Option+arrows, which move by
  // word while writing. Listens in the capture phase so nothing on the way
  // (the editor, the CSV table) can take the keys first. Text fields
  // (rename, palette search, a cell being edited) are left alone.
  // Alt+Shift+Up/Down, the previous/next file in the open file's folder,
  // goes the same way, for the same reasons. It takes the keys from the
  // editor's copy-line-up/down, which nothing here relies on.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || !e.altKey) return;
      let action: (() => void) | null = null;
      if (e.ctrlKey && !e.shiftKey) {
        if (e.key === "ArrowLeft") action = () => useWorkspaceStore.getState().goBack();
        else if (e.key === "ArrowRight") action = () => useWorkspaceStore.getState().goForward();
      } else if (e.shiftKey && !e.ctrlKey) {
        if (e.key === "ArrowUp") action = () => void openSiblingFile(-1);
        else if (e.key === "ArrowDown") action = () => void openSiblingFile(1);
      }
      if (!action) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      // The CSV table's hidden key-catching textarea isn't a text field.
      if (target?.closest("input, textarea, select") && !target.closest("[data-keyboard-sink]")) return;
      // The editor itself is contentEditable; so is a table cell being
      // edited inside it, which is a text field like any other.
      if (target?.isContentEditable && !target.classList.contains("cm-content")) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Enter while nothing in particular has focus — the file was opened with
  // a click and the keyboard isn't in anything yet — goes into the open
  // markdown file, at its end. Bubble phase, after everything that might
  // have a use for the key: a focused button, link or row, any field, the
  // palette and open menus all keep their Enter.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Enter" || e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const ui = useUiStore.getState();
      if (ui.commandPaletteOpen || ui.settingsOpen || ui.activeEditorView?.hasFocus) return;
      if (document.querySelector("[role=menu], [data-table-menu]")) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && target !== document.body && target.closest(INTERACTIVE)) return;
      if (ui.focusEditorAtEnd()) e.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        // Other Escape handlers exist across the app (command palette, table
        // context menu) and don't call stopPropagation, so this listener
        // sees the same keydown they do. Only exit fullscreen if none of those are
        // currently the intended target of Escape — otherwise dismissing
        // one of them would also silently kick the user out of fullscreen.
        const tableContextMenuOpen = !!document.querySelector("[data-table-menu]");
        if (fullscreenActive && !commandPaletteOpen && !settingsOpen && !tableContextMenuOpen) {
          exitFullscreen();
        }
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();

      if (key === "k") {
        e.preventDefault();
        toggleCommandPalette();
      } else if (e.code === "KeyN" && e.altKey) {
        // e.code: with Option held, macOS reports e.key as "˜".
        e.preventDefault();
        if (selectedFolderPath) createFolderMutation.mutate(selectedFolderPath);
      } else if (key === "n" && e.shiftKey) {
        e.preventDefault();
        openCurrentInNewWindow();
      } else if (key === "n") {
        e.preventDefault();
        if (selectedFolderPath) createFileMutation.mutate(selectedFolderPath);
      } else if (key === "w") {
        e.preventDefault();
        selectFile(null);
      } else if (key === "r" && e.shiftKey) {
        // Shift+Cmd+R rather than F2 (which only works with a row focused)
        // or Cmd+R (WebKit reload during dev). The inline rename input is
        // rendered by the row itself, so only start one when the column
        // holding that row is actually on screen — otherwise the input
        // would pop up unasked the next time the column is shown.
        e.preventDefault();
        if (selectedFilePath && fileListVisible) startRename(selectedFilePath);
        else if (selectedFolderPath && treeVisible) startRename(selectedFolderPath);
      } else if (key === "d" && e.shiftKey) {
        e.preventDefault();
        toggleFileListVisible();
      } else if (key === "d") {
        e.preventDefault();
        toggleTreeVisible();
      } else if (key === "j") {
        // Only in the modes that render a right sidebar: elsewhere the
        // toggle controls nothing on screen, and flipping it would still
        // change what the next mode switch shows.
        e.preventDefault();
        if (hasRightSidebar(writingMode)) toggleRightSidebarVisible();
      } else if (key === "b" && e.shiftKey) {
        // Shift+Cmd+B: Cmd+B alone is bold in the editor.
        e.preventDefault();
        toggleCustomColors();
      } else if (e.key === ",") {
        e.preventDefault();
        openSettings();
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.shiftKey && /^Digit[1-4]$/.test(e.code)) {
        // e.code, not e.key: with Shift held e.key is the shifted character
        // ("!", "\"", "§"… depending on the keyboard layout), never the digit.
        e.preventDefault();
        const presets = ["narrow", "normal", "full", "a4"] as const;
        setWidthPreset(presets[Number(e.code.slice(5)) - 1]);
      } else if (e.key === "1") {
        e.preventDefault();
        setWritingMode("ideate");
      } else if (e.key === "2") {
        e.preventDefault();
        setWritingMode("explore");
      } else if (e.key === "3") {
        e.preventDefault();
        setWritingMode("write");
      } else if (e.key === "4") {
        e.preventDefault();
        setWritingMode("review");
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        incrementFontScale(shownKind);
      } else if (e.key === "-") {
        e.preventDefault();
        decrementFontScale(shownKind);
      } else if (e.key === "0") {
        e.preventDefault();
        resetFontScale(shownKind);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedFolderPath,
    selectedFilePath,
    selectFile,
    startRename,
    treeVisible,
    fileListVisible,
    writingMode,
    setWidthPreset,
    setWritingMode,
    createFileMutation,
    createFolderMutation,
    toggleTreeVisible,
    toggleFileListVisible,
    toggleRightSidebarVisible,
    fullscreenActive,
    toggleFullscreen,
    exitFullscreen,
    commandPaletteOpen,
    settingsOpen,
    openSettings,
    toggleCustomColors,
    incrementFontScale,
    decrementFontScale,
    resetFontScale,
    shownKind,
    toggleCommandPalette,
  ]);
}
