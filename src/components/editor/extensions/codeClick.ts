import type { EditorView } from "@codemirror/view";

/** How far into `root`'s text a point on screen is, or null outside it. */
function textOffsetAt(root: HTMLElement, x: number, y: number): number | null {
  // WebKit has only the older of the two until 26.2.
  const at = document.caretPositionFromPoint?.(x, y);
  const old = at ? null : document.caretRangeFromPoint?.(x, y);
  const node = at?.offsetNode ?? old?.startContainer;
  if (!node || !root.contains(node)) return null;
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(node, at?.offset ?? old?.startOffset ?? 0);
  return range.toString().length;
}

/**
 * A click on a rendered code block or diagram opens its source, with the
 * caret where the click was. On `click` rather than `mousedown`, so dragging
 * over code still selects it for copying.
 *
 * `code` is what the block shows: the source without its fences, and without
 * the indentation of a list it may be in.
 */
export function openSourceOnClick(container: HTMLElement, view: EditorView, code: string) {
  container.addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(window.getSelection()?.isCollapsed ?? true)) return;
    const root = container.querySelector<HTMLElement>("pre");
    const offset = Math.min(code.length, (root && textOffsetAt(root, event.clientX, event.clientY)) ?? 0);
    const before = code.slice(0, offset).split("\n");
    const { doc } = view.state;
    const fence = doc.lineAt(view.posAtDOM(container));
    const line = doc.line(Math.min(doc.lines, fence.number + before.length));
    const indent = Math.max(0, line.length - code.split("\n")[before.length - 1].length);
    // An empty block has no line of code: the end of its fence, then.
    const pos = code === "" ? fence.to : Math.min(line.to, line.from + indent + before[before.length - 1].length);
    view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
    view.focus();
  });
}
