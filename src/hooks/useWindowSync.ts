import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { documents } from "@/lib/documents";
import { openWindow } from "@/lib/tauri-commands";
import { isMainWindow, openWindowLabels, registerOpenWindow } from "@/lib/windowRole";
import { useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";

/** Reopening the windows that were open when the app last quit happens once,
 *  however often the main window's App mounts (StrictMode, a dev reload). */
let restored = false;

/**
 * Keeps this window in step with the others (lib/windowRole.ts):
 * - follows renames, moves and deletions, done here or in another window;
 * - reads the workspace list and the settings again when it comes to the
 *   front, since another window may have changed them;
 * - keeps the list of open windows, and in the main window reopens the ones
 *   that were open at the last quit.
 */
export function useWindowSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    // A rename, move or deletion, from this window or another: the
    // selection, history and scroll memory follow it.
    documents.onRelocated = (from, to) => {
      const { repointPath, forgetPath } = useWorkspaceStore.getState();
      if (to === null) forgetPath(from);
      else repointPath(from, to);
    };
    documents.onSaved = () => void queryClient.invalidateQueries({ queryKey: ["markdownFiles"] });

    const onFocus = () => {
      void queryClient.invalidateQueries({ queryKey: ["workspaceRoots"] });
      void useSettingsStore.getState().refresh().catch(() => {});
    };
    window.addEventListener("focus", onFocus);

    registerOpenWindow();
    if (isMainWindow && !restored) {
      restored = true;
      for (const label of openWindowLabels()) void openWindow({ label }).catch(() => {});
    }

    // A window closed by the user (as opposed to the app quitting) leaves
    // the list in useSafeguardDocuments' close handler, once its text is
    // safe. Not here: every onCloseRequested listener destroys the window
    // as soon as it returns, so a second one would close it mid-save.

    return () => {
      window.removeEventListener("focus", onFocus);
      documents.onRelocated = () => {};
      documents.onSaved = () => {};
    };
  }, [queryClient]);
}
