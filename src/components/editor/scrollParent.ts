/** Nearest scrollable ancestor — the actual scroll container is FileEditor's
 *  `.scrollArea`, not CM's own `.cm-scroller` (which has `overflow: visible`
 *  here; see extensions/typewriterScroll.ts). Walked generically rather than matched by
 *  class name since that class is a hashed CSS-module identifier. */
export function findScrollParent(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}
