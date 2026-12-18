import { useSyncExternalStore } from "react";
import { documents } from "@/lib/documents";
import { useWorkspaceStore } from "@/stores/workspace";
import styles from "./FileEditor.module.css";

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Everything about unsaved text the user has to know or decide: for the
 *  open file, and for files left behind with text that couldn't be saved. */
export function UnsavedBanners({ path }: { path: string | null }) {
  const attention = useSyncExternalStore(documents.subscribe, documents.needingAttention);
  const { conflict, error } = useSyncExternalStore(documents.subscribe, () => documents.state(path));
  const selectFile = useWorkspaceStore((s) => s.selectFile);

  return (
    <>
      {path && conflict && (
        <div className={styles.conflictBanner}>
          <span>This file changed on disk.</span>
          <button
            type="button"
            onClick={() => void documents.discard(path)}
            title="Discard your local changes and reload from disk"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={() => documents.keepMine(path)}
            title="Dismiss this notice and keep your local changes"
          >
            Keep mine
          </button>
        </div>
      )}
      {path && error && (
        <div className={styles.conflictBanner} role="alert">
          <span>Couldn’t save this file, trying again. Your text is kept. ({error})</span>
          <button type="button" onClick={() => void navigator.clipboard.writeText(documents.text(path) ?? "")}>
            Copy text
          </button>
        </div>
      )}
      {attention
        .filter((other) => other !== path)
        .map((other) => (
          <div key={other} className={styles.conflictBanner}>
            <span title={other}>“{nameOf(other)}” has changes that aren’t saved yet.</span>
            <button type="button" onClick={() => selectFile(other)}>
              Open
            </button>
          </div>
        ))}
    </>
  );
}
