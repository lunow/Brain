import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";

export interface FsChangedPayload {
  rootId: string;
  paths: string[];
}

/** Reports arriving within this long of each other count as one change. */
const COALESCE_MS = 150;

/**
 * Broad invalidation on any filesystem change reported by the Rust watcher
 * (src-tauri/src/watcher.rs): refreshes the tree and file-list caches
 * wherever they're mounted. Per-open-file conflict detection lives in
 * FileEditor, which needs dirty-state awareness this hook doesn't have.
 */
export function useFsWatcher() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let disposed = false;
    // One refresh per burst. Workspaces can overlap (~/Projects and
    // ~/Projects/notes), so a single save is reported once per workspace
    // that contains it, a few ms apart — and each report used to re-list
    // every folder on screen and re-render both sidebars, right as the user
    // went back to typing after the pause that triggered the autosave.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlistenPromise = listen<FsChangedPayload>("fs://changed", () => {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ["dirChildren"] });
        queryClient.invalidateQueries({ queryKey: ["markdownFiles"] });
      }, COALESCE_MS);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [queryClient]);
}
