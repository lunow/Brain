import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { commitActiveEdit, documents } from "@/lib/documents";
import { isMainWindow, STASH_PREFIX_BASE, unregisterOpenWindow } from "@/lib/windowRole";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";

/**
 * Gets every edit made in this window to the document server, which keeps
 * the text safe from there (saves, conflicts, quitting, crash copies; see
 * src-tauri/src/docs/core.rs).
 *
 * Edits go to the server as they're made; what can still be in the window is
 * a table cell being edited and an edit on its way. Both are handed over
 * before the editor goes away (switching files or modes) and before the
 * window closes.
 */
export function useSafeguardDocuments() {
  useEffect(() => {
    // Text an earlier version of Brain stashed in localStorage goes to the
    // server, which takes it up like its own. Once, by the main window.
    if (isMainWindow) adoptLocalStashes();

    // Store subscribers run before React re-renders, so the editor being
    // left is still there to hand over a cell that was being edited.
    const unsubscribeFile = useWorkspaceStore.subscribe((state, prev) => {
      if (state.selectedFilePath !== prev.selectedFilePath) commitActiveEdit();
    });
    const unsubscribeMode = useUiStore.subscribe((state, prev) => {
      if (state.writingMode !== prev.writingMode) commitActiveEdit();
    });

    // The window closes once this is through.
    const unlistenPromise = getCurrentWindow().onCloseRequested(async () => {
      commitActiveEdit();
      await documents.sent();
      // Closed by the user rather than by quitting: not reopened at launch.
      unregisterOpenWindow();
    });

    return () => {
      unsubscribeFile();
      unsubscribeMode();
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);
}

function adoptLocalStashes() {
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return;
  }
  // "write:unsaved:<path>" (the main window) and "write:unsaved@doc-N:<path>"
  // (the windows that had their own store for a while).
  const pattern = new RegExp(`^${STASH_PREFIX_BASE}(?:@doc-\\d+)?:(.+)$`);
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    const path = key ? pattern.exec(key)?.[1] : undefined;
    if (!key || !path) continue;
    try {
      const { base, text } = JSON.parse(storage.getItem(key) ?? "") as { base?: unknown; text?: unknown };
      if (typeof text !== "string") continue;
      void invoke("docs_adopt", { path, base: typeof base === "string" ? base : null, text }).then(
        () => storage.removeItem(key),
        () => {},
      );
    } catch {
      // Not something Brain wrote; leave it alone.
    }
  }
}
