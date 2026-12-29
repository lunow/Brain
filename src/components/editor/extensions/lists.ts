import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { indentLess, indentMore } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { type ChangeSpec, EditorSelection, type EditorState, type Text } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

/**
 * Lists on the keyboard: Enter goes on with the list, Enter on an empty item
 * ends it, Tab and Shift-Tab change an item's level.
 */

const isBlank = (text: string) => text.trim() === "";
const isList = (node: SyntaxNode | null) => node?.name === "BulletList" || node?.name === "OrderedList";

function ancestor(node: SyntaxNode | null, name: string): SyntaxNode | null {
  while (node && node.name !== name) node = node.parent;
  return node;
}

/** The innermost list item the line at `pos` belongs to. */
export function itemOfLine(state: EditorState, pos: number): SyntaxNode | null {
  const line = state.doc.lineAt(pos);
  const indent = line.text.length - line.text.trimStart().length;
  return ancestor(syntaxTree(state).resolveInner(line.from + indent, 1), "ListItem");
}

/** Enter on an empty item of an outermost list: the list ends, and what's
 *  typed next is a paragraph of its own. That takes a blank line in between;
 *  directly under the list, markdown counts it as part of the last item.
 *  Nested items go up a level instead, which the next command does. */
const leaveList: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  const marker = /^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?$/.exec(line.text);
  if (!marker) return false;
  const item = itemOfLine(state, line.from);
  if (!item || item.from < line.from || item.to > line.to || item.parent?.parent?.name !== "Document") return false;

  const above = line.number > 1 && !isBlank(state.doc.line(line.number - 1).text) ? "\n" : "";
  const below = line.number < state.doc.lines && !isBlank(state.doc.line(line.number + 1).text) ? "\n" : "";
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: above + below },
    selection: { anchor: line.from + above.length },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
};

/** Backspace at the start of a further line of an item: joins it onto the
 *  line above. Its hidden indentation alone would go otherwise, which looks
 *  like nothing happened. */
const joinItemLines: Command = (view) => {
  const { state } = view;
  const { doc } = state;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = doc.lineAt(sel.head);
  const before = line.text.slice(0, sel.head - line.from);
  const item = itemOfLine(state, sel.head);
  if (before === "" || !isBlank(before) || isBlank(line.text) || !item || item.from >= line.from) return false;
  let above = doc.line(line.number - 1);
  if (isBlank(above.text)) above = doc.line(above.number - 1);
  if (isBlank(above.text)) return false;
  const hardBreak = /(^|[^\\])\\(\\\\)*$/.test(above.text) && above.number === line.number - 1;
  view.dispatch({
    changes: { from: above.to - (hardBreak ? 1 : 0), to: sel.head },
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
};

const MARKER = /^(?:[-+*]|(\d+)[.)])( *)/;

const column = (doc: Text, pos: number) => pos - doc.lineAt(pos).from;

/** The column an item's text starts in: where its sub-items go. */
function contentColumn(doc: Text, item: SyntaxNode): number {
  const line = doc.lineAt(item.from);
  const m = MARKER.exec(line.text.slice(item.from - line.from))!;
  const spaces = m[2].length;
  return column(doc, item.from) + m[0].length - spaces + (spaces >= 1 && spaces <= 4 ? spaces : 1);
}

function firstItemsOfLists(state: EditorState, from: number, to: number): number[] {
  const out: number[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (n) => {
      if (isList(n.node) && n.node.firstChild) out.push(n.node.firstChild.from);
    },
  });
  return out;
}

/** Numbers the ordered lists in [from, to] through after items moved. A list
 *  keeps the number it starts at if it still starts with the same item. */
function renumber(state: EditorState, from: number, to: number, keepStart: Set<number>, moved: { from: number; to: number }): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const tree = ensureSyntaxTree(state, to, 100);
  tree?.iterate({
    from,
    to,
    enter: (n) => {
      if (n.name !== "OrderedList") return;
      const items = n.node.getChildren("ListItem");
      const numbers = items.map((i) => /^\d+/.exec(state.sliceDoc(i.from, i.from + 10))![0]);
      // "1. 1. 1." is numbered by whoever renders it. (Going by the items that
      // were there: one that just moved in may repeat a number by chance.)
      const settled = numbers.filter((_, i) => items[i].from < moved.from || items[i].from > moved.to);
      if (settled.length > 1 && settled.every((x) => x === settled[0])) return;
      const start = keepStart.has(items[0].from) ? Number(numbers[0]) : 1;
      items.forEach((item, i) => {
        const number = String(start + i);
        // Another width would move the text's column away from its sub-items.
        if (number === numbers[i] || number.length !== numbers[i].length) return;
        changes.push({ from: item.from, to: item.from + number.length, insert: number });
      });
    },
  });
  return changes;
}

/** Moves the selected items, with everything in them, a level in or out. */
function moveItems(dir: 1 | -1): Command {
  return (view) => {
    const { state } = view;
    const { doc } = state;
    const sel = state.selection.main;
    const item = itemOfLine(state, sel.from);
    if (!item) return false;
    // From here on the key is ours, even when there's no level to go to.
    const list = item.parent;
    const line = doc.lineAt(item.from);
    if (state.readOnly || !isList(list) || ancestor(item, "Blockquote")) return true;
    if (!isBlank(line.text.slice(0, item.from - line.from)) || line.text.slice(0, item.from - line.from).includes("\t")) return true;

    let target: number;
    if (dir > 0) {
      const prev = item.prevSibling;
      if (prev?.name !== "ListItem") return true;
      const sublist = prev.lastChild;
      target = sublist && isList(sublist) ? column(doc, sublist.from) : contentColumn(doc, prev);
    } else {
      const outer = list!.parent;
      if (outer?.name !== "ListItem") return true;
      target = column(doc, outer.from);
    }
    const delta = target - column(doc, item.from);

    // Down to the last selected item on the same level.
    let last: SyntaxNode | null = itemOfLine(state, sel.to);
    while (last && last.parent?.from !== list!.from) last = ancestor(last.parent, "ListItem");
    const end = doc.lineAt(Math.max(item.to, last?.to ?? 0)).number;
    const changes: ChangeSpec[] = [];
    for (let n = line.number; n <= end; n++) {
      const l = doc.line(n);
      if (isBlank(l.text)) continue;
      if (delta > 0) changes.push({ from: l.from, insert: " ".repeat(delta) });
      else changes.push({ from: l.from, to: l.from + Math.min(-delta, l.text.length - l.text.trimStart().length) });
    }

    let top = list!;
    for (let n: SyntaxNode | null = top; n; n = n.parent) if (isList(n)) top = n;
    const moved = state.changes(changes);
    const keepStart = new Set(
      firstItemsOfLists(state, top.from, top.to)
        .filter((pos) => pos !== item.from)
        .map((pos) => moved.mapPos(pos, 1)),
    );
    const after = state.update({ changes: moved }).state;
    const numbers = after.changes(
      renumber(after, moved.mapPos(top.from, -1), moved.mapPos(top.to, 1), keepStart, {
        from: moved.mapPos(line.from, -1),
        to: moved.mapPos(doc.line(end).to, 1),
      }),
    );
    const all = moved.compose(numbers);
    view.dispatch({
      changes: all,
      selection: EditorSelection.single(all.mapPos(sel.anchor, 1), all.mapPos(sel.head, 1)),
      scrollIntoView: true,
      userEvent: dir > 0 ? "input.indent" : "delete.dedent",
    });
    return true;
  };
}

const RAW = /^(FencedCode|CodeBlock|Frontmatter)$/;

function inRawText(state: EditorState): boolean {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(state.selection.main.head, -1);
  while (node && !RAW.test(node.name)) node = node.parent;
  return !!node;
}

/** Tab never leaves the text: in a list it moves the item, in code it
 *  indents, and anywhere else it does nothing. (Ctrl-M, or Shift-Alt-M on
 *  macOS, is CodeMirror's switch for moving the focus with Tab.) */
const tab: Command = (view) => {
  const { state } = view;
  if (!inRawText(state)) return moveItems(1)(view) || true;
  if (state.readOnly) return true;
  if (!state.selection.main.empty) return indentMore(view) || true;
  view.dispatch(state.replaceSelection("  "), { scrollIntoView: true, userEvent: "input" });
  return true;
};

const shiftTab: Command = (view) => {
  if (inRawText(view.state)) return indentLess(view) || true;
  return moveItems(-1)(view) || true;
};

/** Replaces the keymap markdown() would add itself (addKeymap: false), whose
 *  Enter turns a two-item list into a spaced-out one instead of ending it. */
export const listKeyBindings: KeyBinding[] = [
  { key: "Enter", run: leaveList },
  { key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
  { key: "Backspace", run: joinItemLines },
  { key: "Backspace", run: deleteMarkupBackward },
  { key: "Tab", run: tab, shift: shiftTab },
];
