import { useEffect } from "react";
import { useWorkspaceStore } from "@/stores/workspace";
import { useUiStore, hasRightSidebar } from "@/stores/ui";
import { useAppearanceStore } from "@/stores/appearance";
import { useFileOperations } from "./useFileOperations";
import { isMac } from "@/lib/platform";

/**
 * Cmd+K (jump-to-anything command palette), Cmd+N/Shift+N (new file/folder),
 * Cmd+W (close file), Shift+Cmd+R (rename selected file, else folder), Cmd+1/2/3/4 (writing mode:
 * Ideate/Explore/Write/Review), Cmd+Shift+1/2/3/4 (width presets: Narrow/Width/Full/Page), Cmd+D/Shift+Cmd+D (toggle Workspaces/
 * Content columns), Cmd+J (toggle right sidebar, in the modes that have one), Shift+Cmd+F (toggle fullscreen),
 * Shift+Cmd+B (toggle custom background/contrast colors), Cmd+Comma (Settings),
 * Escape (exit fullscreen), Cmd+Plus/Minus/0 (app font scale — deliberately NOT
 * the WKWebView's own pinch/Cmd-zoom, which would zoom UI chrome and prose
 * together at a fixed native step; this scales the app's own rem tokens),
 * Ctrl+Left/Right (back/forward through the files opened; also Cmd+[ / Cmd+]
 * on macOS, where Ctrl+arrows switch Spaces and never reach the app).
 */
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

  // Back/forward. Listens in the capture phase: the editor binds
  // Ctrl+Left/Right to jumping a word, and would otherwise see the key first
  // and move the caret on the way out of the file. Text fields (rename,
  // palette search, table cells) keep the word jump.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.altKey || e.shiftKey) return;
      let direction: -1 | 1 | null = null;
      if (e.ctrlKey && !e.metaKey && e.key === "ArrowLeft") direction = -1;
      else if (e.ctrlKey && !e.metaKey && e.key === "ArrowRight") direction = 1;
      else if (isMac && e.metaKey && !e.ctrlKey && e.code === "BracketLeft") direction = -1;
      else if (isMac && e.metaKey && !e.ctrlKey && e.code === "BracketRight") direction = 1;
      if (direction === null) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      // The editor itself is contentEditable; a table cell being edited inside
      // it is too, and keeps its word jump.
      if (target?.isContentEditable && !target.classList.contains("cm-content")) return;
      e.preventDefault();
      e.stopPropagation();
      const { goBack, goForward } = useWorkspaceStore.getState();
      if (direction === -1) goBack();
      else goForward();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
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
      } else if (key === "n" && e.shiftKey) {
        e.preventDefault();
        if (selectedFolderPath) createFolderMutation.mutate(selectedFolderPath);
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
        incrementFontScale();
      } else if (e.key === "-") {
        e.preventDefault();
        decrementFontScale();
      } else if (e.key === "0") {
        e.preventDefault();
        resetFontScale();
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
    toggleCommandPalette,
  ]);
}
