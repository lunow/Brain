import { useEffect, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { documents } from "@/lib/documents";
import type { DocumentState } from "@/lib/documentStore";
import { useWorkspaceStore } from "@/stores/workspace";
import type { FsChangedPayload } from "./useFsWatcher";

/** Loads the open file into the document store, keeps it up to date with
 *  changes other programs make, and reports how it stands. */
export function useDocument(path: string | null): DocumentState {
  const state = useSyncExternalStore(documents.subscribe, () => documents.state(path));

  useEffect(() => {
    if (!path) return;
    let disposed = false;
    // A file that can't be read — most likely the one remembered from the
    // last launch, deleted or moved since — would otherwise sit at
    // "Loading…" forever. Back to "Select a file" instead.
    documents.open(path).catch(() => {
      if (!disposed && !documents.state(path).loaded) useWorkspaceStore.getState().selectFile(null);
    });

    // Overlapping workspaces report the same change once each, a few ms
    // apart: read the file once per burst, not once per report.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlistenPromise = listen<FsChangedPayload>("fs://changed", (event) => {
      if (disposed || !event.payload.paths.includes(path)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void documents.refresh(path), 150);
    });
    const onFocus = () => void documents.refresh(path);
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [path]);

  return state;
}
