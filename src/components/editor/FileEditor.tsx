import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { isCsvPath, getWorkspaceRoots } from "@/lib/tauri-commands";
import { documents } from "@/lib/documents";
import { useDocument } from "@/hooks/useDocument";
import { useQuery } from "@tanstack/react-query";
import { workspaceLanguageFor } from "@/lib/language";
import { useWorkspaceStore } from "@/stores/workspace";
import { useUiStore, hasRightSidebar, RIGHT_SIDEBAR_WIDTH_MIN, RIGHT_SIDEBAR_WIDTH_MAX } from "@/stores/ui";
import { useReviewStore, EMPTY_SUGGESTIONS } from "@/stores/review";
import { loadSavedReview } from "@/lib/reviewPersistence";
import { locateSuggestions } from "@/lib/reviewSuggestions";
import { useExport } from "@/hooks/useExport";
import { ModeToggle } from "@/components/mode/ModeToggle";
import { IdeateSidebar } from "@/components/sidebar/IdeateSidebar";
import { ReviewSidebar } from "@/components/sidebar/ReviewSidebar";
import { GraphView } from "@/components/graph/GraphView";
import { ColumnResizer } from "@/components/layout/ColumnResizer";
import { PanelVisibilityToggles } from "@/components/layout/PanelVisibilityToggles";
import { usePaneWidth } from "./usePaneWidth";
import { useTypewriterOverscroll } from "./useTypewriterOverscroll";
import { captureScrollAnchor, loadScrollAnchor, saveScrollAnchor, type ScrollAnchor } from "./scrollMemory";
import { MarkdownEditor } from "./MarkdownEditor";
import { UnsavedBanners } from "./UnsavedBanners";
import { CsvFileEditor } from "@/components/csv/CsvFileEditor";
import { WidthToolbar } from "./WidthToolbar";
import type { ExportKind } from "./ExportMenu";
import styles from "./FileEditor.module.css";

const SCROLL_SAVE_DELAY_MS = 250;

/** Routes the open file to its editor: CSVs to the table view, everything
 *  else to the markdown editor. Explore mode stays with the markdown side,
 *  which owns the graph pane and works without any file open. */
export function FileEditor() {
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const writingMode = useUiStore((s) => s.writingMode);
  if (selectedFilePath && isCsvPath(selectedFilePath) && writingMode !== "explore") {
    return <CsvFileEditor key={selectedFilePath} path={selectedFilePath} />;
  }
  return <MarkdownFileEditor />;
}

function MarkdownFileEditor() {
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const widthPreset = useUiStore((s) => s.widthPreset);
  const writingMode = useUiStore((s) => s.writingMode);
  const { requestExport } = useExport();

  let rightPanel: ReactNode = null;
  if (hasRightSidebar(writingMode)) {
    rightPanel = writingMode === "ideate" ? <IdeateSidebar /> : <ReviewSidebar />;
  }

  const rightSidebarWidth = useUiStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useUiStore((s) => s.setRightSidebarWidth);
  const rightSidebarVisible = useUiStore((s) => s.rightSidebarVisible);
  const fullscreenActive = useUiStore((s) => s.fullscreenActive);

  const leading = <PanelVisibilityToggles />;
  const center = <ModeToggle />;

  const sidebarSection = rightPanel && rightSidebarVisible && !fullscreenActive && (
    <>
      <ColumnResizer
        width={rightSidebarWidth}
        onChange={setRightSidebarWidth}
        min={RIGHT_SIDEBAR_WIDTH_MIN}
        max={RIGHT_SIDEBAR_WIDTH_MAX}
        invert
      />
      <div className={styles.sidebarPane} style={{ width: rightSidebarWidth }}>
        {rightPanel}
      </div>
    </>
  );

  const suggestions = useReviewStore((s) =>
    selectedFilePath ? (s.suggestionsByFile[selectedFilePath] ?? EMPTY_SUGGESTIONS) : EMPTY_SUGGESTIONS,
  );
  // Only render suggestion decorations while actually in Review mode — they
  // stay in the store (and on disk) so switching back to Review shows them
  // again instantly, but Write/Ideate should read as a clean document.
  const visibleSuggestions = writingMode === "review" ? suggestions : EMPTY_SUGGESTIONS;
  const resolveSuggestion = useReviewStore((s) => s.resolveSuggestion);
  const activeEditorView = useUiStore((s) => s.activeEditorView);
  const setActiveEditorView = useUiStore((s) => s.setActiveEditorView);

  const { loaded, unsaved: dirty } = useDocument(selectedFilePath);
  const { data: roots, isPending: rootsPending } = useQuery({ queryKey: ["workspaceRoots"], queryFn: getWorkspaceRoots });
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  // A new editor means another file was opened: start it at the top rather
  // than wherever the previous file was scrolled to (the scroll area outlives
  // the editor). Declared before useTypewriterOverscroll so that, where that's
  // on, it then scrolls past its blank space onto the sheet's top.
  useEffect(() => {
    if (activeEditorView && scrollAreaRef.current) scrollAreaRef.current.scrollTop = 0;
  }, [activeEditorView]);
  usePaneWidth(scrollAreaRef, activeEditorView);
  // Fullscreen, and the A4 sheet in any view: paper you slide around the desk.
  useTypewriterOverscroll(scrollAreaRef, fullscreenActive || widthPreset === "a4" ? activeEditorView : null);

  // Where this file was left, read once per file: the editor only looks at
  // it when it mounts, and it's keyed by path, so it mounts once per file.
  const initialScroll = useMemo(
    () => (selectedFilePath ? loadScrollAnchor(selectedFilePath) : null),
    [selectedFilePath],
  );

  // Remember where this file is scrolled to, for the next time it's opened:
  // once scrolling pauses, once the text's layout stops changing (lines
  // drawn for the first time get their real heights and the A4 page breaks
  // move after the last scroll event), as the window goes away, and when
  // another file is opened before the pause is up.
  useEffect(() => {
    const view = activeEditorView;
    const area = scrollAreaRef.current;
    const path = selectedFilePath;
    if (!view || !area || !path) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    // The position as of the last frame anything moved, kept so it can
    // still be saved once the editor is gone: by the time this effect is
    // cleaned up on a file switch, the old editor's DOM has been removed
    // and there is nothing left to measure.
    let latest: ScrollAnchor | null = null;
    const capture = () => {
      // Hidden while restoreScroll walks down to the saved place: the
      // positions it passes through on the way aren't where the user is.
      if (!view.dom.isConnected || view.dom.style.visibility === "hidden") return;
      latest = captureScrollAnchor(view, area, path) ?? latest;
    };
    const save = () => {
      capture();
      if (latest) saveScrollAnchor(latest);
      latest = null;
    };
    const onScroll = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          capture();
        });
      }
      clearTimeout(timer);
      timer = setTimeout(save, SCROLL_SAVE_DELAY_MS);
    };
    area.addEventListener("scroll", onScroll, { passive: true });
    const resizeObserver = new ResizeObserver(onScroll);
    resizeObserver.observe(view.contentDOM);
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (latest) saveScrollAnchor(latest);
      area.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
    };
  }, [activeEditorView, selectedFilePath]);

  /** A press on the canvas or the sheet's margins, outside the editor itself,
   *  puts the caret at the nearest point of the text instead of doing nothing
   *  — in fullscreen most of the screen can be canvas. */
  function handleCanvasMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    const view = activeEditorView;
    const area = event.currentTarget;
    if (!view || event.button !== 0 || view.dom.contains(event.target as Node)) return;
    // The scroll area's own scrollbar, which isn't part of its client box.
    const areaBox = area.getBoundingClientRect();
    if (event.clientX >= areaBox.left + area.clientWidth || event.clientY >= areaBox.top + area.clientHeight) return;
    const box = view.contentDOM.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX, box.left + 1), box.right - 1);
    const y = Math.min(Math.max(event.clientY, box.top + 1), box.bottom - 1);
    const pos = view.posAtCoords({ x, y }, false);
    event.preventDefault();
    view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
    view.focus();
  }
  // Read back a saved review sidecar the first time a file is opened this
  // session, so past suggestions survive an app restart. Skipped if the
  // store already has suggestions for this path (an active run, or an
  // earlier load already completed). Positions are relocated against
  // the document store's text rather than the live CM doc, which may not
  // exist yet.
  const attemptedLoads = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedFilePath || !loaded) return;
    if (attemptedLoads.current.has(selectedFilePath)) return;
    attemptedLoads.current.add(selectedFilePath);
    if (useReviewStore.getState().suggestionsByFile[selectedFilePath] !== undefined) return;

    loadSavedReview(selectedFilePath).then((saved) => {
      if (!saved) return;
      if (useReviewStore.getState().suggestionsByFile[selectedFilePath] !== undefined) return;
      const { placed } = locateSuggestions(documents.text(selectedFilePath) ?? "", saved.suggestions);
      useReviewStore.getState().loadSuggestions(selectedFilePath, placed, {
        agentId: saved.agentId,
        agentLabel: saved.agentLabel,
        customInstructions: saved.customInstructions,
        reviewedAt: saved.reviewedAt,
      });
    });
  }, [selectedFilePath, loaded]);

  function handleExport(kind: ExportKind) {
    requestExport(kind, selectedFilePath);
  }

  // Explore mode takes over the pane, and unlike the others it works with no
  // file open at all — so it returns ahead of the "select a file" and
  // "loading" states below rather than through them. The toolbar stays so the
  // mode toggle is still reachable; its width and export controls are
  // meaningless here and go disabled.
  if (writingMode === "explore") {
    return (
      <div className={styles.wrapper}>
        {!fullscreenActive && (
          <WidthToolbar dirty={dirty} onExport={handleExport} disabled leading={leading} center={center} />
        )}
        <div className={styles.body}>
          <GraphView />
        </div>
      </div>
    );
  }

  if (!selectedFilePath) {
    return (
      <div className={styles.wrapper}>
        {!fullscreenActive && (
          <WidthToolbar dirty={false} onExport={handleExport} disabled leading={leading} center={center} />
        )}
        <div className={styles.body}>
          <div className={styles.editorPane}>
            <UnsavedBanners path={null} />
            <div className={styles.emptyState}>
              <p>Select a file to start writing.</p>
            </div>
          </div>
          {sidebarSection}
        </div>
      </div>
    );
  }

  // The workspaces, too: they say which quotes to draw, and drawing others
  // first would show as a flicker. Only ever waited for at launch.
  if (!loaded || rootsPending) {
    return (
      <div className={styles.wrapper}>
        {!fullscreenActive && (
          <WidthToolbar dirty={false} onExport={handleExport} disabled leading={leading} center={center} />
        )}
        <div className={styles.body}>
          <div className={styles.editorPane}>
            <div className={styles.loading}>Loading…</div>
          </div>
          {sidebarSection}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      {!fullscreenActive && <WidthToolbar dirty={dirty} onExport={handleExport} leading={leading} center={center} />}
      <div className={styles.body}>
        <div className={styles.editorPane}>
          <UnsavedBanners path={selectedFilePath} />
          <div
            className={styles.scrollArea}
            ref={scrollAreaRef}
            data-document-editor=""
            onMouseDown={handleCanvasMouseDown}
            data-width={widthPreset}
          >
            <div
              className={`${styles.widthContainer} prose`}
              data-width={widthPreset}
              // Distinct from data-centered below, which is false both when
              // we're not in fullscreen AND in fullscreen on the Full
              // preset — the two want different vertical margins.
              data-fullscreen={fullscreenActive}
              data-centered={fullscreenActive && widthPreset !== "full"}
            >
              <MarkdownEditor
                key={selectedFilePath}
                filePath={selectedFilePath}
                suggestions={visibleSuggestions}
                onResolveSuggestion={(id) => selectedFilePath && resolveSuggestion(selectedFilePath, id)}
                onViewReady={setActiveEditorView}
                scrollParentRef={scrollAreaRef}
                paged={widthPreset === "a4"}
                initialScroll={initialScroll}
                workspaceLanguage={workspaceLanguageFor(selectedFilePath, roots)}
              />
            </div>
          </div>
        </div>
        {sidebarSection}
      </div>
    </div>
  );
}
