import { useEffect, useSyncExternalStore } from "react";
import { documents, type DocumentState } from "@/lib/documents";
import { useWorkspaceStore } from "@/stores/workspace";

/** Opens the file in this window (lib/documents.ts) for as long as it's
 *  shown, and reports how it stands. The document server keeps it up to
 *  date with what other windows and programs do to it. */
export function useDocument(path: string | null): DocumentState {
  const state = useSyncExternalStore(documents.subscribe, () => documents.state(path));

  useEffect(() => {
    if (!path) return;
    let disposed = false;
    let opened = false;
    // A file that can't be read — most likely the one remembered from the
    // last launch, deleted or moved since — would otherwise sit at
    // "Loading…" forever. Back to "Select a file" instead.
    documents.open(path).then(
      () => {
        opened = true;
        if (disposed) documents.close(path);
      },
      () => {
        if (!disposed) useWorkspaceStore.getState().selectFile(null);
      },
    );
    // The file watcher may miss changes (a network share): look again
    // whenever the window comes to the front.
    const onFocus = () => documents.refresh(path);
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      if (opened) documents.close(path);
    };
  }, [path]);

  return state;
}
