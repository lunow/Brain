import { syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import { findScrollParent } from "./scrollParent";
import { endScrollRestore } from "./scrollMemory";

const MIN_MS = 250;
const MAX_MS = 650;
/** How long after arriving the caret is held in place while the layout
 *  settles (late line heights, A4 page breaks). */
const SETTLE_MS = 300;
/** The longest it's held for a huge file that is still being parsed: text
 *  far down is drawn unparsed first, and shrinks once the parser gets there. */
const PARSE_LIMIT_MS = 4000;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/** Ends the glide in progress, if any. */
let cancelCurrent: (() => void) | null = null;

/**
 * Puts the caret at the end of the document, focuses the editor, and glides
 * the page there so the caret ends up in the middle of the screen.
 *
 * Not the browser's own smooth scrolling: that heads for a fixed offset, and
 * here the end moves while we travel, because CodeMirror only estimates the
 * height of lines it hasn't drawn. So every frame finds the end anew and puts
 * the page the still-remaining distance short of it.
 *
 * Scrolling or clicking on the way stops it; a key finishes it at once, so
 * typing starts where the caret is.
 */
export function glideToEnd(view: EditorView) {
  cancelCurrent?.();

  // Ending the restore also shows text it still has hidden; hidden text
  // can't take focus.
  view.dispatch({
    selection: EditorSelection.cursor(view.state.doc.length),
    effects: endScrollRestore.of(null),
  });
  view.focus();

  const parent = findScrollParent(view.dom);
  if (!parent) return;

  /** Where the page has to be for the caret to sit mid-screen. Reading the
   *  caret's position makes CodeMirror run the measure requested here first,
   *  so the lines at the current scroll position are drawn before the browser
   *  paints. */
  const target = () => {
    view.requestMeasure();
    const end = view.state.doc.length;
    const caret = view.coordsAtPos(end);
    const top = caret?.top ?? view.documentTop + view.lineBlockAt(end).bottom - view.defaultLineHeight;
    const bottom = caret?.bottom ?? top + view.defaultLineHeight;
    const box = parent.getBoundingClientRect();
    const y = parent.scrollTop + (top + bottom) / 2 - (box.top + parent.clientHeight / 2);
    // Sideways only when the caret is out of view (an A4 sheet wider than
    // the pane).
    let dx = 0;
    if (caret && caret.left < box.left) dx = caret.left - box.left - 8;
    else if (caret && caret.left > box.left + parent.clientWidth) dx = caret.left - box.left - parent.clientWidth + 8;
    return { y: Math.min(Math.max(y, 0), parent.scrollHeight - parent.clientHeight), dx };
  };

  /** Puts the page `left` px short of the target. Repeated until it holds,
   *  since drawing the lines at the new position corrects the estimates. */
  const place = (left: number) => {
    for (let i = 0; i < 5; i++) {
      const { y, dx } = target();
      if (left === 0 && dx) parent.scrollLeft += dx;
      const wanted = Math.round(y - left);
      if (Math.abs(parent.scrollTop - wanted) <= 1) return;
      parent.scrollTop = wanted;
    }
  };

  const distance = target().y - parent.scrollTop;
  const duration = matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : Math.min(MAX_MS, MIN_MS + (Math.abs(distance) / parent.clientHeight) * 150);
  const doc = view.state.doc;
  let frame = 0;
  let start: number | null = null;
  let arrived = false;
  let settled = 0;

  const stop = () => {
    cancelAnimationFrame(frame);
    parent.removeEventListener("wheel", stop);
    parent.removeEventListener("pointerdown", stop);
    window.removeEventListener("keydown", onKeyDown, true);
    if (cancelCurrent === stop) cancelCurrent = null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    stop();
    if (!arrived && view.dom.isConnected) place(0);
  };

  const step = (now: number) => {
    // Another file was opened, or the text changed under us.
    if (!view.dom.isConnected || view.state.doc !== doc) return stop();
    start ??= now;
    const elapsed = now - start;
    arrived = elapsed >= duration;
    place(arrived ? 0 : distance * (1 - easeInOut(elapsed / duration)));
    if (elapsed < duration || !syntaxTreeAvailable(view.state)) settled = elapsed + SETTLE_MS;
    if (elapsed >= Math.min(settled, duration + PARSE_LIMIT_MS)) return stop();
    frame = requestAnimationFrame(step);
  };

  cancelCurrent = stop;
  parent.addEventListener("wheel", stop, { passive: true });
  parent.addEventListener("pointerdown", stop);
  window.addEventListener("keydown", onKeyDown, true);
  frame = requestAnimationFrame(step);
}
