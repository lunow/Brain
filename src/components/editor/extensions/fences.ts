import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { CodeBlockWidget } from "./codeBlockWidget";
import { livePreviewField } from "./livePreview";
import { MermaidWidget } from "./mermaidWidget";

/**
 * Typing code blocks and frontmatter. Markdown reads an opening "```" (or a
 * "---" on the first line) without a closing one as going on to the end of
 * the file, so everything below used to turn into code while a block was
 * being typed. Now the closing fence comes with the opening one, and typing
 * it by hand still works: it takes the place of the one that's there.
 */

const FENCE = /^\s*`{3,}$/;
const RULE = "---";

function rawBlockAt(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node && !/^(FencedCode|CodeBlock|Frontmatter|HTMLBlock)$/.test(node.name)) node = node.parent;
  return node;
}

/** Whether what follows line `n` already closes a block opened on it: the
 *  writer is putting back a fence they had deleted. */
function closedBelow(state: EditorState, n: number, isRule: boolean): boolean {
  const { doc } = state;
  if (!isRule) {
    let fences = 0;
    for (let i = n + 1; i <= doc.lines; i++) if (/^\s*```/.test(doc.line(i).text)) fences++;
    return fences % 2 === 1;
  }
  for (let i = n + 1; i <= doc.lines; i++) {
    const { text } = doc.line(i);
    if (text === RULE) return i > n + 1;
    // Something YAML wouldn't have: that "---" further down is a rule.
    if (!/^(\s+\S.*|#.*|-\s.*|["']?[\w -]+["']?\s*:.*)?$/.test(text)) return false;
  }
  return false;
}

/* A filter rather than an input handler, because it has to see composed text
   too: on German and other layouts "`" is a dead key. For the same reason it
   only ever changes the lines below, never the one being composed. */
const pairFences = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.type")) return tr;
  const { state, startState } = tr;
  const { main } = state.selection;
  if (state.selection.ranges.length !== 1 || !main.empty) return tr;
  const line = state.doc.lineAt(main.head);
  const isRule = line.number === 1 && line.text === RULE;
  if (main.head !== line.to || !(isRule || FENCE.test(line.text) || line.text === RULE)) return tr;
  // This keystroke typed the fence's last character, on a line that was there.
  const before = startState.doc.lineAt(startState.selection.main.head);
  if (before.number !== line.number || before.text === line.text) return tr;

  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const inside = rawBlockAt(startState, before.from);
  if (inside && inside.from < before.from) {
    // Closing the block by hand: this is the closing fence now.
    if (next && next.text.trim() === line.text.trim() && startState.doc.lineAt(inside.to).number === next.number) {
      return [tr, { changes: { from: line.to, to: next.to }, sequential: true }];
    }
    return tr;
  }
  // A fourth backtick on a new, empty block: both fences get it.
  if (inside && next && next.text === before.text && FENCE.test(before.text)) {
    return [tr, { changes: { from: next.from, to: next.to, insert: line.text }, sequential: true }];
  }
  if (inside || (!isRule && !FENCE.test(line.text)) || closedBelow(state, line.number, isRule)) return tr;
  return [tr, { changes: { from: line.to, insert: `\n${line.text}` }, sequential: true }];
});

/** The block of just an opening and a closing fence, with the caret at the
 *  end of the first. */
function emptyBlockAt(state: EditorState): { from: number; to: number } | null {
  const sel = state.selection.main;
  if (state.selection.ranges.length !== 1 || !sel.empty) return null;
  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.to || line.number === state.doc.lines) return null;
  const next = state.doc.line(line.number + 1);
  const fence = FENCE.test(line.text) || (line.number === 1 && line.text === RULE);
  return fence && next.text === line.text && rawBlockAt(state, line.from)?.from === line.from + line.text.search(/\S/)
    ? { from: sel.head, to: next.to }
    : null;
}

/** Backspace on a block nothing was written in: its closing fence came with
 *  the opening one, and goes with it. On its own it would open a block. */
const removeEmptyBlock: Command = (view) => {
  const block = view.state.readOnly ? null : emptyBlockAt(view.state);
  if (!block) return false;
  view.dispatch({
    changes: { from: block.from - 1, to: block.to },
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
};

/** Enter behind a code block's closing fence: a new paragraph, as anywhere. */
const leaveBlock: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  const block = rawBlockAt(state, line.from + Math.max(0, line.text.search(/\S/)));
  if (sel.head !== line.to || block?.name !== "FencedCode" || block.parent?.name !== "Document") return false;
  if (block.to !== line.to || block.getChildren("CodeMark").length < 2) return false;
  const spec: TransactionSpec = { changes: { from: sel.head, insert: "\n\n" }, selection: { anchor: sel.head + 2 } };
  view.dispatch({ ...spec, scrollIntoView: true, userEvent: "input" });
  return true;
};

/** Down into a rendered code block or diagram, which opens it, as Up from
 *  below does. CodeMirror's own command jumps over it. */
const enterBlockBelow: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  const target = view.moveVertically(sel, true).head;
  let block: number | null = null;
  state.field(livePreviewField).between(line.to, Math.max(line.to, target), (from, _to, deco) => {
    const { widget } = deco.spec;
    if (from <= line.to || !(widget instanceof CodeBlockWidget || widget instanceof MermaidWidget)) return;
    block = from;
    return false;
  });
  if (block === null) return false;
  view.dispatch({ selection: EditorSelection.cursor(block), scrollIntoView: true, userEvent: "select" });
  return true;
};

export const fenceKeyBindings: KeyBinding[] = [
  { key: "Backspace", run: removeEmptyBlock },
  { key: "Enter", run: leaveBlock },
  { key: "ArrowDown", run: enterBlockBelow },
];

export const fences: Extension = pairFences;
