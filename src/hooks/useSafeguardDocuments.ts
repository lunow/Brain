import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { adoptOrphanedStashes, commitActiveEdit, documents } from "@/lib/documents";
import { unregisterOpenWindow } from "@/lib/windowRole";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";

/** Gets unsaved text to disk at every moment it could otherwise be lost. */
export function useSafeguardDocuments() {
  const queryClient = useQueryClient();

  useEffect(() => {
    documents.onSaved = () => void queryClient.invalidateQueries({ queryKey: ["markdownFiles"] });
    // This window's own stash (lib/windowRole.ts); the main window also
    // takes over what closed windows left behind (lib/documents.ts).
    adoptOrphanedStashes();
    documents.recover();

    // Store subscribers run before React re-renders, so the editor being
    // left is still there to hand over a cell that was being edited.
    const unsubscribeFile = useWorkspaceStore.subscribe((state, prev) => {
      if (state.selectedFilePath !== prev.selectedFilePath) commitActiveEdit();
    });
    const unsubscribeMode = useUiStore.subscribe((state, prev) => {
      if (state.writingMode !== prev.writingMode) commitActiveEdit();
    });

    const flush = () => void documents.flush();
    // A modifier may be the start of Cmd+Q, which on macOS ends the app
    // without the window being asked: save while the second key is coming.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control") flush();
    };
    const onPageHide = () => {
      commitActiveEdit();
      documents.stashAll();
      flush();
    };
    window.addEventListener("blur", flush);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);

    // The window closes once this is through, unless it's prevented.
    const unlistenPromise = getCurrentWindow().onCloseRequested(async (event) => {
      commitActiveEdit();
      if (!(await documents.flushForExit())) event.preventDefault();
      // Closed by the user rather than by quitting: not reopened at launch.
      else unregisterOpenWindow();
    });

    return () => {
      unsubscribeFile();
      unsubscribeMode();
      window.removeEventListener("blur", flush);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [queryClient]);
}
