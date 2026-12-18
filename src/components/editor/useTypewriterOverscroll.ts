import { useEffect, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";

/** How much of the sheet stays on screen at the furthest scroll either way,
 *  in lines of text: the page can slide almost off, never out of sight. */
const KEEP_VISIBLE_LINES = 3;

/**
 * Makes room to park any line anywhere on screen before typing. Without it the
 * document's edges pin the scroll range: the first lines can't leave the top
 * of the screen and the last ones can't leave the bottom, so typewriter scroll
 * (extensions/typewriterScroll.ts) has nothing to hold on to at either end of
 * a document — which is where most new writing happens.
 *
 * Adds nearly a screenful of canvas above and below the sheet (margin on
 * FileEditor's .widthContainer, outside the paper so the sheet keeps its own
 * size — like sliding a piece of paper around the desk) and scrolls past the
 * top one, so the text doesn't move when this switches on and the extra space
 * only appears when scrolled to. A strip of the sheet always stays on screen
 * (KEEP_VISIBLE_LINES), so scrolling to either end never leaves only canvas.
 * The space follows the pane's height as the window resizes. Clicks out there
 * still reach the text: see FileEditor's handleCanvasMouseDown.
 *
 * Keyed on the live editor (null when off) so it follows the scroll area the
 * editor is mounted in, which is rebuilt while another file loads.
 */
export function useTypewriterOverscroll(scrollAreaRef: RefObject<HTMLElement | null>, view: EditorView | null) {
  useEffect(() => {
    const area = scrollAreaRef.current;
    if (!view || !area) return;

    let overscroll = 0;
    const apply = () => {
      const next = Math.max(0, Math.round(area.clientHeight - KEEP_VISIBLE_LINES * view.defaultLineHeight));
      if (next === overscroll) return;
      // Grow before moving and move before shrinking, so the browser never
      // clamps the position against a canvas that isn't there yet or anymore.
      const delta = next - overscroll;
      if (delta > 0) area.style.setProperty("--typewriter-overscroll", `${next}px`);
      area.scrollTop += delta;
      if (delta < 0) area.style.setProperty("--typewriter-overscroll", `${next}px`);
      overscroll = next;
    };
    apply();
    const resizeObserver = new ResizeObserver(apply);
    resizeObserver.observe(area);

    return () => {
      resizeObserver.disconnect();
      // In this order: while the blank paper is still there, the browser has
      // no reason to clamp the position the way it would once it's gone.
      area.scrollTop -= overscroll;
      area.style.removeProperty("--typewriter-overscroll");
    };
  }, [scrollAreaRef, view]);
}
