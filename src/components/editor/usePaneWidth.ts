import { useLayoutEffect, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";

/**
 * Keeps --pane-width on the scroll area at its inner width, which tables use
 * to break out of the text's measure (.cm-mkTableContainer in editor.css).
 * CSS's own unit for this, cqw, makes the scroll position jump in WebKit: see
 * .scrollArea in FileEditor.module.css.
 *
 * Keyed on the live editor because the scroll area is rebuilt while another
 * file loads.
 */
export function usePaneWidth(scrollAreaRef: RefObject<HTMLElement | null>, view: EditorView | null) {
  useLayoutEffect(() => {
    const area = scrollAreaRef.current;
    if (!view || !area) return;
    const update = () => area.style.setProperty("--pane-width", `${area.clientWidth}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => observer.disconnect();
  }, [scrollAreaRef, view]);
}
