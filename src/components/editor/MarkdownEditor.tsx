import { useEffect, useRef, useState, type RefObject } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { livePreviewField } from "./extensions/livePreview";
import { caret } from "./extensions/caret";
import { fenceKeyBindings, fences } from "./extensions/fences";
import { formatting, formattingKeyBindings } from "./extensions/formatting";
import { homeKeyBindings, leaveMarksBeforeEnter, skipHiddenMarks } from "./extensions/hiddenMarks";
import type { Locale } from "@/typography/smartText";
import { language, setWorkspaceLanguage } from "./extensions/language";
import { listKeyBindings } from "./extensions/lists";
import { moveKeyBindings } from "./extensions/moveBlocks";
import { paragraphKeyBindings, separatorKeyBindings, paragraphs } from "./extensions/paragraphs";
import { noOrphanPunctuation } from "./extensions/noOrphanPunctuation";
import { expandSelectionExtension, expandSelectionKeyBindings } from "./extensions/expandSelection";
import { pathLinkClickHandler } from "./extensions/pathLink";
import { mdLinkClickHandler, openLinkKeyBinding } from "./extensions/mdLink";
import { pasteLinkHandler } from "./extensions/pasteLink";
import { afterFrontmatter, frontmatterClickGuard, frontmatterExtension } from "./extensions/frontmatter";
import { editorTheme } from "./extensions/theme";
import { reviewSuggestionsExtension, setSuggestionsEffect, type SuggestionAction } from "./extensions/reviewSuggestions";
import { typewriterScroll } from "./extensions/typewriterScroll";
import { pagination, setPaged } from "./extensions/pagination";
import { restoreScroll, type ScrollAnchor } from "./scrollMemory";
import { collab } from "@codemirror/collab";
import { CollabSession, documents, newClientId } from "@/lib/documents";
import type { PlacedSuggestion } from "@/lib/reviewSuggestions";
import "./editor.css";
import styles from "./MarkdownEditor.module.css";

interface MarkdownEditorProps {
  filePath: string;
  /** Review-mode suggestions for this file, rendered as inline decorations
   *  via reviewSuggestionsExtension. Empty outside Review mode. */
  suggestions?: PlacedSuggestion[];
  onResolveSuggestion?: (id: string, action: SuggestionAction) => void;
  /** Exposes the mounted view so a sibling (the Review sidebar) can trigger
   *  the same accept/reject transaction as the inline buttons — see
   *  useReviewStore.activeView. */
  onViewReady?: (view: EditorView | null) => void;
  /** The actual scrollable ancestor (FileEditor's `.scrollArea`), used for
   *  the typewriter-scroll extension. Read fresh on every relevant update
   *  rather than captured once, so it doesn't need to be a dependency. */
  scrollParentRef?: RefObject<HTMLElement | null>;
  /** Lay the text out on separate A4 sheets (the A4 width preset). */
  paged?: boolean;
  /** Scroll to this point once the editor is up (the app restarting on the
   *  file it closed with). Read once at mount. */
  initialScroll?: Pick<ScrollAnchor, "pos" | "offset"> | null;
  /** The language of a file that doesn't name one. */
  workspaceLanguage?: Locale;
}

/**
 * One CodeMirror EditorView per mounted instance. The parent keys this
 * component by file path so switching files remounts a fresh editor rather
 * than trying to hot-swap the document into a live EditorState. A file
 * changing *underneath* an open editor is not a remount: it's patched into
 * the live document so the view keeps its scroll
 * position, selection and undo history.
 */
export function MarkdownEditor({
  filePath,
  suggestions = [],
  onResolveSuggestion,
  onViewReady,
  scrollParentRef,
  paged = false,
  initialScroll = null,
  workspaceLanguage = "en",
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onResolveSuggestionRef = useRef(onResolveSuggestion);
  onResolveSuggestionRef.current = onResolveSuggestion;
  /** Counts starting over from the server's text (see CollabSession). */
  const [resyncs, setResyncs] = useState(0);

  useEffect(() => {
    if (!hostRef.current) return;

    // The text and its version from this window's copy, which the server
    // keeps current: changes made from here on reach the session below.
    const snapshot = documents.snapshot(filePath) ?? { text: "", version: 0 };
    const text = snapshot.text;
    const state = EditorState.create({
      doc: text,
      // Past the frontmatter, so it opens as a table rather than raw YAML.
      // (CodeMirror counts a CRLF as one character.)
      selection: { anchor: afterFrontmatter(text.replace(/\r\n?/g, "\n")) },
      extensions: [
        // Changes go to the document server as numbered updates, and other
        // windows' changes (and the file's, when another program writes it)
        // come back the same way — see CollabSession in lib/documents.ts.
        collab({ startVersion: snapshot.version, clientID: newClientId() }),
        history(),
        keymap.of([
          // In this order: a key's bindings run until one handles it.
          { key: "Enter", run: leaveMarksBeforeEnter, shift: leaveMarksBeforeEnter },
          ...homeKeyBindings,
          ...fenceKeyBindings,
          ...moveKeyBindings,
          ...formattingKeyBindings,
          openLinkKeyBinding(() => filePath),
          ...expandSelectionKeyBindings,
          ...listKeyBindings,
          ...paragraphKeyBindings,
          ...separatorKeyBindings,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        expandSelectionExtension,
        markdown({ base: markdownLanguage, extensions: [GFM, frontmatterExtension], addKeymap: false }),
        frontmatterClickGuard,
        EditorView.lineWrapping,
        noOrphanPunctuation,
        language(workspaceLanguage),
        livePreviewField,
        paragraphs,
        skipHiddenMarks,
        formatting,
        fences,
        pathLinkClickHandler,
        mdLinkClickHandler(() => filePath),
        pasteLinkHandler,
        editorTheme,
        caret,
        reviewSuggestionsExtension((id, action) => onResolveSuggestionRef.current?.(id, action)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) session?.push();
        }),
        typewriterScroll(() => scrollParentRef?.current ?? null),
        pagination(paged),
        initialScroll ? restoreScroll(initialScroll, () => scrollParentRef?.current ?? null, paged) : [],
      ],
    });

    let session: CollabSession | null = null;
    const view = new EditorView({ state, parent: hostRef.current });
    session = new CollabSession(filePath, view, () => {
      // The server can't place this editor's changes, or it fell too far
      // behind (neither should happen): start over from the server's text.
      // Rare enough that losing the scroll position and the undo history
      // is fine; losing text isn't, and the server has all it accepted.
      setResyncs((n) => n + 1);
    });
    viewRef.current = view;
    onViewReady?.(view);

    return () => {
      viewRef.current = null;
      onViewReady?.(null);
      void session?.detach();
      view.destroy();
    };
    // Mount once per instance (and again only to start over from the
    // server's text); remounting on file switch is handled by the parent
    // via a `key` prop rather than syncing the text into this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resyncs]);

  const appliedLanguage = useRef(workspaceLanguage);
  useEffect(() => {
    if (workspaceLanguage === appliedLanguage.current) return;
    appliedLanguage.current = workspaceLanguage;
    viewRef.current?.dispatch({ effects: setWorkspaceLanguage(workspaceLanguage) });
  }, [workspaceLanguage]);

  const appliedPaged = useRef(paged);
  useEffect(() => {
    if (paged === appliedPaged.current) return;
    appliedPaged.current = paged;
    viewRef.current?.dispatch({ effects: setPaged.of(paged) });
  }, [paged]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setSuggestionsEffect.of(suggestions) });
  }, [suggestions]);

  return <div className={styles.host} ref={hostRef} />;
}
