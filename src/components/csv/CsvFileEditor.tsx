import { useCallback, useEffect, useRef, useState } from "react";
import { documents } from "@/lib/documents";
import type { DocumentHandle } from "@/lib/documentStore";
import { useDocument } from "@/hooks/useDocument";
import { UnsavedBanners } from "@/components/editor/UnsavedBanners";
import { CsvModel } from "@/lib/csv";
import { useUiStore } from "@/stores/ui";
import { PanelVisibilityToggles } from "@/components/layout/PanelVisibilityToggles";
import { CsvTable } from "./CsvTable";
import { useCsvPrefs } from "./csvPrefs";
import editorStyles from "@/components/editor/FileEditor.module.css";
import toolbarStyles from "@/components/editor/WidthToolbar.module.css";
import styles from "./CsvTable.module.css";

const numberFormat = new Intl.NumberFormat();

/**
 * A CSV file open in the table view. Mounted per file (keyed by path), so
 * all state below belongs to one file.
 *
 * Loading, saving and changes made by other programs go through the document
 * store (lib/documentStore.ts), as in the markdown editor.
 */
export function CsvFileEditor({ path }: { path: string }) {
  const fullscreenActive = useUiStore((s) => s.fullscreenActive);
  const wrap = useCsvPrefs((s) => s.wrap);
  const toggleWrap = useCsvPrefs((s) => s.toggleWrap);

  const { loaded, unsaved: dirty } = useDocument(path);
  const [model, setModel] = useState<CsvModel | null>(null);
  // The model is mutated in place; this counter is what tells React it changed.
  const [version, setVersion] = useState(0);
  const modelRef = useRef<CsvModel | null>(null);
  const document = useRef<DocumentHandle | null>(null);

  useEffect(() => {
    if (!loaded) return;
    const show = (text: string) => {
      modelRef.current = CsvModel.fromText(text);
      setModel(modelRef.current);
      setVersion((v) => v + 1);
    };
    const handle = documents.attach(path, show);
    document.current = handle;
    show(documents.text(path) ?? "");
    return () => {
      document.current = null;
      handle.detach();
    };
  }, [path, loaded]);

  const handleChange = useCallback(() => {
    const current = modelRef.current;
    // Serialized when it's saved rather than on every edit.
    if (current) document.current?.edit(() => current.serialize());
    setVersion((v) => v + 1);
  }, []);

  return (
    <div className={editorStyles.wrapper}>
      {!fullscreenActive && (
        <div className={toolbarStyles.toolbar} data-tauri-drag-region>
          <div className={toolbarStyles.side}>
            <PanelVisibilityToggles />
            <span className={toolbarStyles.dirtyDot} data-visible={dirty} title="Unsaved changes" />
          </div>
          <div className={`${toolbarStyles.side} ${toolbarStyles.sideEnd}`}>
            <button
              type="button"
              className={styles.toolButton}
              data-active={wrap}
              aria-pressed={wrap}
              onClick={toggleWrap}
              // Keep focus (and the cursor) in the table.
              onMouseDown={(e) => e.preventDefault()}
              title={wrap ? "Word wrap on (⌥Z)" : "Word wrap off (⌥Z)"}
              aria-label="Word wrap"
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4H13.5M2.5 8H11.25A2.25 2.25 0 0 1 11.25 12.5H8.5M2.5 12.5H5.5M9.75 11 8.25 12.5 9.75 14"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {model && (
              <span className={styles.stats}>
                {numberFormat.format(model.rowCount)} {model.rowCount === 1 ? "row" : "rows"}
                <span className={styles.statsSep}>×</span>
                {model.columnCount} {model.columnCount === 1 ? "column" : "columns"}
              </span>
            )}
          </div>
        </div>
      )}
      <div className={editorStyles.body}>
        <div className={editorStyles.editorPane} data-document-editor="">
          <UnsavedBanners path={path} />
          {model ? (
            <CsvTable path={path} model={model} version={version} onChange={handleChange} />
          ) : (
            <div className={editorStyles.loading}>Loading…</div>
          )}
        </div>
      </div>
    </div>
  );
}
