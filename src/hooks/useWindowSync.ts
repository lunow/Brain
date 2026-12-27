import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { emit, listen } from "@tauri-apps/api/event";
import { documents } from "@/lib/documents";
import { openWindow } from "@/lib/tauri-commands";
import { isMainWindow, openWindowLabels, registerOpenWindow, windowLabel } from "@/lib/windowRole";
import { useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";

const RELOCATED_EVENT = "brain://relocated";

interface RelocatedPayload {
  /** The window that did it, which has already followed along itself. */
  from: string;
  path: string;
  /** Null when the entry was deleted. */
  newPath: string | null;
}

/** Tells the other windows a file or folder was renamed, moved or deleted
 *  here (hooks/useFileOperations.ts), so they don't save to the old path. */
export function announceRelocation(path: string, newPath: string | null) {
  void emit(RELOCATED_EVENT, { from: windowLabel, path, newPath } satisfies RelocatedPayload).catch(() => {});
}

/** Reopening the windows that were open when the app last quit happens once,
 *  however often the main window's App mounts (StrictMode, a dev reload). */
let restored = false;

/**
 * Keeps this window in step with the others (lib/windowRole.ts):
 * - follows renames, moves and deletions done in another window;
 * - reads the workspace list and the settings again when it comes to the
 *   front, since another window may have changed them;
 * - keeps the list of open windows, and in the main window reopens the ones
 *   that were open at the last quit.
 */
export function useWindowSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const unlistenRelocated = listen<RelocatedPayload>(RELOCATED_EVENT, ({ payload }) => {
      if (payload.from === windowLabel) return;
      documents.followRelocation(payload.path, payload.newPath);
      const { repointPath, forgetPath } = useWorkspaceStore.getState();
      if (payload.newPath === null) forgetPath(payload.path);
      else repointPath(payload.path, payload.newPath);
    });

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
      unlistenRelocated.then((unlisten) => unlisten());
    };
  }, [queryClient]);
}
