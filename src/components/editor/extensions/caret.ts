import { EditorView, layer, RectangleMarker } from "@codemirror/view";

/**
 * The text cursor, drawn by the editor instead of the browser: steady, a
 * little muted, and the same height along a whole line. The browser's own is
 * as tall as whatever it stands next to, so it shrank beside a quote drawn by
 * smart typography, and WebKitGTK at times leaves the old one standing when
 * the last letter of a line is deleted.
 *
 * Only the cursor: selected text keeps the browser's look (tokens.css), which
 * is why this isn't CodeMirror's drawSelection. The cells of tables and the
 * frontmatter are fields of their own and show the browser's cursor.
 */

/** Height, in font sizes of the text the cursor is in. */
const HEIGHT = 1.25;

/** The font size around `pos`: that of the line, or of what's in it where
 *  that is set larger, as in a heading. */
function fontSizeAt(view: EditorView, pos: number): number {
  const { node, offset } = view.domAtPos(pos);
  const near = node.nodeType === Node.TEXT_NODE ? node : (node.childNodes[offset - 1] ?? node.childNodes[offset] ?? node);
  const element = near instanceof HTMLElement ? near : near.parentElement;
  const line = element?.closest<HTMLElement>(".cm-line");
  if (!element || !line) return parseFloat(getComputedStyle(view.contentDOM).fontSize);
  // Marks set in small type don't make the cursor small.
  return Math.max(...[line, element].map((el) => parseFloat(getComputedStyle(el).fontSize)));
}

const caretLayer = layer({
  above: true,
  class: "cm-caretLayer",
  update: (update) => update.docChanged || update.selectionSet || update.focusChanged,
  markers(view) {
    return view.state.selection.ranges
      .filter((range) => range.empty)
      .flatMap((range) => RectangleMarker.forRange(view, "cm-caret", range).map((box) => ({ box, pos: range.head })))
      .map(({ box, pos }) => {
        const height = Math.round(fontSizeAt(view, pos) * HEIGHT);
        const middle = box.top + box.height / 2;
        // Whole pixels, or it wobbles by half a one between fonts on a line.
        return new RectangleMarker("cm-caret", box.left, Math.round(middle - height / 2), null, height);
      });
  },
});

export const caret = [
  caretLayer,
  EditorView.theme({
    ".cm-content": { caretColor: "transparent" },
    ".cm-caretLayer": { pointerEvents: "none", display: "none" },
    "&.cm-focused .cm-caretLayer": { display: "block" },
    ".cm-caret": { width: "2px", borderRadius: "1px", background: "var(--text-secondary)" },
    // Not ours to draw: see above.
    ".cm-content [contenteditable]:not([contenteditable=false])": { caretColor: "var(--text-secondary)" },
  }),
];
