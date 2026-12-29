import { moveLineDown, moveLineUp } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type ChangeSet, type ChangeSpec, EditorSelection, type EditorState } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { itemOfLine } from "./lists";

/**
 * Alt-Up and Alt-Down swap what the caret is in with its neighbour: a
 * paragraph, heading, table or whole list with the block next to it, a list
 * item (and all in it) with the item next to it, a line of code with the next
 * line. CodeMirror's own command moves one line of source, and the line next
 * to a paragraph is the hidden blank one: the text only shifted a little, and
 * two paragraphs ran together.
 */

interface Lines {
  from: number;
  to: number;
}

/** The whole lines of [from, to], without blank ones at the end. */
function linesOf(state: EditorState, from: number, to: number): Lines {
  const first = state.doc.lineAt(from);
  let last = state.doc.lineAt(to);
  while (last.number > first.number && last.text.trim() === "") last = state.doc.line(last.number - 1);
  return { from: first.from, to: last.to };
}

/** Swaps two neighbours, leaving what's between them. The selected one stays
 *  in the document, so the selection (and another window's caret) in it does. */
function swap(state: EditorState, above: Lines, below: Lines, dir: 1 | -1, between: string): ChangeSet {
  const [still, moved] = dir < 0 ? [below, above] : [above, below];
  const text = state.sliceDoc(moved.from, moved.to);
  const changes: ChangeSpec[] =
    dir < 0
      ? [{ from: above.from, to: below.from }, { from: still.to, insert: between + text }]
      : [{ from: still.from, insert: text + between }, { from: above.to, to: below.to }];
  return state.changes(changes);
}

function dispatchMove(view: Parameters<Command>[0], changes: ChangeSet) {
  const { main } = view.state.selection;
  // Ends that touch the moved text stay with the selected one.
  const at = (pos: number) => changes.mapPos(pos, pos === main.from && !main.empty ? 1 : pos === lineStart(view.state, pos) ? 1 : -1);
  view.dispatch({
    changes,
    selection: EditorSelection.single(at(main.anchor), at(main.head)),
    scrollIntoView: true,
    userEvent: "move.line",
  });
}

const lineStart = (state: EditorState, pos: number) => state.doc.lineAt(pos).from;

/** Gives an ordered list's items the numbers its places had before. */
function keepNumbers(state: EditorState, listAt: number, numbers: string[]): ChangeSpec[] {
  ensureSyntaxTree(state, Math.min(state.doc.length, listAt + 10_000), 100);
  const items = itemOfLine(state, listAt)?.parent?.getChildren("ListItem") ?? [];
  if (items.length !== numbers.length) return [];
  const changes: ChangeSpec[] = [];
  items.forEach((item, i) => {
    const old = /^\d+/.exec(state.sliceDoc(item.from, item.from + 10))?.[0];
    if (old === undefined || old === numbers[i]) return;
    changes.push({ from: item.from, to: item.from + old.length, insert: numbers[i] });
    // Under "10." the item's own lines are indented by one more than under "9.".
    const wider = numbers[i].length - old.length;
    const { from, to } = linesOf(state, item.from, item.to);
    for (let line = state.doc.lineAt(from); wider !== 0 && line.to < to; ) {
      line = state.doc.line(line.number + 1);
      const indent = line.text.length - line.text.trimStart().length;
      if (line.text.trim() === "") continue;
      if (wider > 0) changes.push({ from: line.from, insert: " ".repeat(wider) });
      else changes.push({ from: line.from, to: line.from + Math.min(-wider, indent) });
    }
  });
  return changes;
}

function moveItem(view: Parameters<Command>[0], first: SyntaxNode, last: SyntaxNode, dir: 1 | -1) {
  const { state } = view;
  const neighbour = dir < 0 ? first.prevSibling : last.nextSibling;
  if (neighbour?.name !== "ListItem") return;
  const own = linesOf(state, first.from, last.to);
  const other = linesOf(state, neighbour.from, neighbour.to);
  const [above, below] = dir < 0 ? [other, own] : [own, other];
  const moved = swap(state, above, below, dir, state.sliceDoc(above.to, below.from));
  const list = first.parent!;
  if (list.name !== "OrderedList") return dispatchMove(view, moved);
  const numbers = list.getChildren("ListItem").map((i) => /^\d+/.exec(state.sliceDoc(i.from, i.from + 10))![0]);
  const after = state.update({ changes: moved }).state;
  dispatchMove(view, moved.compose(after.changes(keepNumbers(after, above.from, numbers))));
}

function moveBlock(dir: 1 | -1): Command {
  return (view) => {
    const { state } = view;
    const { doc, selection } = state;
    if (state.readOnly || selection.ranges.length !== 1) return true;
    const sel = selection.main;
    const tree = ensureSyntaxTree(state, doc.length, 100) ?? syntaxTree(state);

    const blocks: SyntaxNode[] = [];
    for (let n = tree.topNode.firstChild; n; n = n.nextSibling) blocks.push(n);
    const lines = blocks.map((n) => linesOf(state, n.from, n.to));
    const first = lines.findIndex((l) => l.to >= lineStart(state, sel.from));
    let last = lines.length - 1;
    while (last >= 0 && lines[last].from > doc.lineAt(sel.to).to) last--;
    // On an empty line between blocks: nothing to move.
    if (first < 0 || last < first) return true;

    if (first === last) {
      const block = blocks[first];
      if (block.name === "Frontmatter" || block.name === "FencedCode") {
        // Inside, line by line, but not past the fences.
        const start = doc.lineAt(sel.from).number;
        const end = doc.lineAt(sel.to).number;
        const open = doc.lineAt(lines[first].from).number;
        const close = doc.lineAt(lines[first].to).number;
        const onFence = start === open || end === close;
        if (!onFence) {
          if (dir < 0 ? start - 1 > open : end + 1 < close) (dir < 0 ? moveLineUp : moveLineDown)(view);
          return true;
        }
      }
      let from = itemOfLine(state, sel.from);
      let to = itemOfLine(state, sel.to);
      // The innermost list both ends are in.
      while (from && to && from.parent!.from !== to.parent!.from) {
        if (from.parent!.from > to.parent!.from) from = parentItem(from);
        else to = parentItem(to);
      }
      if (from && to) {
        moveItem(view, from, to, dir);
        return true;
      }
    }

    const neighbour = dir < 0 ? first - 1 : last + 1;
    // Frontmatter is only that at the very top.
    if (!blocks[neighbour] || blocks[neighbour].name === "Frontmatter" || blocks[first].name === "Frontmatter") return true;
    const own = { from: lines[first].from, to: lines[last].to };
    const [above, below] = dir < 0 ? [lines[neighbour], own] : [own, lines[neighbour]];
    let between = state.sliceDoc(above.to, below.from);
    // Without a blank line, the two could become one the other way round.
    if (between.split("\n").length < 3) between = "\n\n";
    dispatchMove(view, swap(state, above, below, dir, between));
    return true;
  };
}

function parentItem(item: SyntaxNode): SyntaxNode | null {
  const outer = item.parent?.parent;
  return outer?.name === "ListItem" ? outer : null;
}

export const moveKeyBindings: KeyBinding[] = [
  { key: "Alt-ArrowUp", run: moveBlock(-1) },
  { key: "Alt-ArrowDown", run: moveBlock(1) },
];
