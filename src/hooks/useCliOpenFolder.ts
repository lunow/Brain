import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { addRootFolder, getLaunchFolder } from "@/lib/tauri-commands";
import { useWorkspaceStore } from "@/stores/workspace";
import { isMainWindow } from "@/lib/windowRole";

/** Handles `brain <folder>` typed in a terminal: adds the folder as a
 *  workspace root — a no-op if it's already one, since `add_root_folder` is
 *  idempotent (returns the existing root rather than duplicating it) — and
 *  selects it, same as clicking it in the Workspaces column.
 *
 *  Two delivery paths from the Rust side: a fresh launch carries the folder
 *  as a CLI arg, fetched once by the main window via getLaunchFolder(); a
 *  launch while the app is already running is forwarded live by the
 *  single-instance plugin (src-tauri/src/lib.rs) as a "cli://open-folder"
 *  event to the window used last. `brain -n <folder>` opens a new window on
 *  it instead, which needs nothing from here. */
export function useCliOpenFolder() {
  const queryClient = useQueryClient();

  useEffect(() => {
    async function openFolder(path: string) {
      await addRootFolder(path);
      await queryClient.invalidateQueries({ queryKey: ["workspaceRoots"] });
      useWorkspaceStore.getState().selectFolder(path);
    }

    // The first launch has only the main window.
    if (isMainWindow) {
      getLaunchFolder().then((path) => {
        if (path) void openFolder(path);
      });
    }

    // Sent to this window only (emit_to): a global listen() would hear the
    // ones meant for other windows too.
    const unlistenPromise = getCurrentWebviewWindow().listen<string>("cli://open-folder", (event) => {
      void openFolder(event.payload);
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [queryClient]);
}
