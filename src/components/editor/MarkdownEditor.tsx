import { useEffect, useRef, type RefObject } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { livePreviewField } from "./extensions/livePreview";
import { formattingKeyBindings } from "./extensions/formatting";
import { paragraphKeyBindings, paragraphs } from "./extensions/paragraphs";
import { noOrphanPunctuation } from "./extensions/noOrphanPunctuation";
import { expandSelectionExtension, expandSelectionKeyBindings } from "./extensions/expandSelection";
import { pathLinkClickHandler } from "./extensions/pathLink";
import { mdLinkClickHandler } from "./extensions/mdLink";
import { pasteLinkHandler } from "./extensions/pasteLink";
import { afterFrontmatter, frontmatterClickGuard, frontmatterExtension } from "./extensions/frontmatter";
import { editorTheme } from "./extensions/theme";
import { reviewSuggestionsExtension, setSuggestionsEffect, type SuggestionAction } from "./extensions/reviewSuggestions";
import { typewriterScroll } from "./extensions/typewriterScroll";
import { pagination, setPaged } from "./extensions/pagination";
import { restoreScroll, type ScrollAnchor } from "./scrollMemory";
import { externalReload, externalReloadAnnotation } from "./externalSync";
import { documents } from "@/lib/documents";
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
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onResolveSuggestionRef = useRef(onResolveSuggestion);
  onResolveSuggestionRef.current = onResolveSuggestion;

  useEffect(() => {
    if (!hostRef.current) return;

    // Connected before the view exists, in one go with reading the text, so
    // there's no moment in which a change could pass the editor by.
    const document = documents.attach(filePath, (text) => {
      const view = viewRef.current;
      if (!view) return;
      // Patch only the bytes that actually differ, so the editor stays
      // exactly where the user left it.
      const reload = externalReload(view.state.doc.toString(), text);
      if (reload) view.dispatch(reload);
    });

    const text = documents.text(filePath) ?? "";
    const state = EditorState.create({
      doc: text,
      // Past the frontmatter, so it opens as a table rather than raw YAML.
      // (CodeMirror counts a CRLF as one character.)
      selection: { anchor: afterFrontmatter(text.replace(/\r\n?/g, "\n")) },
      extensions: [
        history(),
        keymap.of([
          ...formattingKeyBindings,
          ...expandSelectionKeyBindings,
          ...paragraphKeyBindings,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        expandSelectionExtension,
        markdown({ base: markdownLanguage, extensions: [GFM, frontmatterExtension] }),
        frontmatterClickGuard,
        EditorView.lineWrapping,
        noOrphanPunctuation,
        livePreviewField,
        paragraphs,
        pathLinkClickHandler,
        mdLinkClickHandler(() => filePath),
        pasteLinkHandler,
        editorTheme,
        reviewSuggestionsExtension((id, action) => onResolveSuggestionRef.current?.(id, action)),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          // A reload from disk is not a user edit: reporting it would mark the
          // file dirty and schedule an autosave of what we just read back.
          if (update.transactions.every((tr) => tr.annotation(externalReloadAnnotation))) return;
          document.edit(update.state.doc.toString());
        }),
        typewriterScroll(() => scrollParentRef?.current ?? null),
        pagination(paged),
        initialScroll ? restoreScroll(initialScroll, () => scrollParentRef?.current ?? null, paged) : [],
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    onViewReady?.(view);

    return () => {
      viewRef.current = null;
      onViewReady?.(null);
      view.destroy();
      document.detach();
    };
    // Mount once per instance; remounting on file switch is handled by the
    // parent via a `key` prop rather than syncing the text into this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
