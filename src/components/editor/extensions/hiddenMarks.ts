import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, findClusterBreak } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import { linkNodeAt, linkParts } from "./links";
import { livePreviewField } from "./livePreview";
import { SmartTextWidget } from "./smartTypographyIntegration";

/**
 * Keeps the caret from getting stuck in markdown that isn't shown. The live
 * preview hides `**`, `](https://…)` and the like, but they're still
 * characters in the text: without this, every one of them costs a press of
 * an arrow key that moves nothing on screen.
 */

export interface Span {
  from: number;
  to: number;
}

/** What the live preview hides on the line `pos` is on, neighbours merged. */
export function hiddenRuns(state: EditorState, pos: number): Span[] {
  return replacedOn(state, pos, true).hidden;
}

/** `links`: count a link's markdown as well. The caret may go in there: that
 *  makes it show (links.ts), so it's no hidden place to get stuck in. */
function replacedOn(state: EditorState, pos: number, links: boolean): { hidden: Span[]; glyphs: Span[] } {
  const hidden: Span[] = [];
  /** Several characters drawn as one: "..." as an ellipsis. */
  const glyphs: Span[] = [];
  const line = state.doc.lineAt(pos);
  state.field(livePreviewField, false)?.between(line.from, line.to, (from, to, deco) => {
    if (from >= to || !deco.point || from < line.from || to > line.to) return;
    if (deco.spec.widget) {
      if (deco.spec.widget instanceof SmartTextWidget && to - from > 1) glyphs.push({ from, to });
      return;
    }
    if (deco.spec.link && !links) return;
    const last = hidden[hidden.length - 1];
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else hidden.push({ from, to });
  });
  return { hidden, glyphs };
}

/** Where the line's text starts, after its bullet, number or quote marks. */
export function textStart(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(pos);
  let start = line.from;
  state.field(livePreviewField, false)?.between(line.from, line.to, (from, to, deco) => {
    if (deco.spec.prefix && from <= start) start = Math.max(start, to);
  });
  return start;
}

/** One character, or one word, from `pos`; never past the line's end. */
export function stepFrom(state: EditorState, pos: number, dir: 1 | -1, byWord: boolean): number {
  const line = state.doc.lineAt(pos);
  const next = (at: number) => line.from + findClusterBreak(line.text, at - line.from, dir > 0);
  const edge = dir > 0 ? line.to : line.from;
  if (pos === edge) return pos;
  if (!byWord) return next(pos);
  const categorize = state.charCategorizer(pos);
  const charTo = (at: number) => state.sliceDoc(Math.min(at, next(at)), Math.max(at, next(at)));
  let at = pos;
  while (at !== edge && /^\s$/.test(charTo(at))) at = next(at);
  if (at === edge) return at;
  const kind = categorize(charTo(at));
  while (at !== edge && categorize(charTo(at)) === kind) at = next(at);
  return at;
}

/** Where a caret moved from `prev` to `head` by the keyboard should end up:
 *  never inside hidden marks, and never where it looks like it hasn't moved.
 *  The one exception is the edge of a line, where stepping over a closing
 *  mark is how to leave bold text. */
export function settleCaret(state: EditorState, prev: number, head: number): number {
  if (head === prev) return head;
  const dir = head > prev ? 1 : -1;
  const line = state.doc.lineAt(head);
  const sameLine = prev >= line.from && prev <= line.to;
  const { hidden, glyphs } = replacedOn(state, head, false);
  const outOf = (pos: number) => {
    for (const r of [...hidden, ...glyphs]) {
      if (r.from < pos && pos < r.to) return sameLine && dir > 0 ? r.to : r.from;
    }
    return pos;
  };

  // A bullet or number isn't text to stop in. Leftwards from the text's
  // start is the line above; Home has its own binding and never gets here.
  const start = textStart(state, head);
  if (head < start && (!sameLine || prev >= start)) {
    return sameLine && prev === start && line.number > 1 ? line.from - 1 : start;
  }

  const settled = outOf(head);
  if (!sameLine) return settled;
  const lo = Math.min(prev, settled);
  const hi = Math.max(prev, settled);
  const run = hidden.find((r) => r.from <= lo && r.to >= hi);
  if (!run) return settled;
  if (settled === (dir > 0 ? line.to : line.from)) {
    // A Shift-Enter break's backslash: nothing to leave there, go on.
    const isBreak = dir > 0 && state.sliceDoc(run.from, run.to) === "\\";
    return isBreak && line.to < state.doc.length ? line.to + 1 : settled;
  }
  return outOf(stepFrom(state, settled, dir, Math.abs(head - prev) > 1));
}

/** Keyboard movement only: a click puts the caret where it lands. */
export const skipHiddenMarks = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || !tr.isUserEvent("select") || tr.isUserEvent("select.pointer")) return tr;
  const before = tr.startState.selection.ranges;
  if (before.length !== tr.selection.ranges.length) return tr;
  let changed = false;
  const ranges = tr.selection.ranges.map((range, i) => {
    if (!range.empty && range.anchor !== before[i].anchor) return range;
    const head = settleCaret(tr.startState, before[i].head, range.head);
    if (head === range.head) return range;
    changed = true;
    return range.empty ? EditorSelection.cursor(head) : EditorSelection.range(range.anchor, head);
  });
  if (!changed) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});

/** Home goes to the start of the text, not of its bullet. */
function toTextStart(extend: boolean): Command {
  return (view) => {
    const { state } = view;
    const sel = state.selection.main;
    const start = textStart(state, sel.head);
    if (state.selection.ranges.length !== 1 || start === state.doc.lineAt(sel.head).from || sel.head < start) return false;
    // On a wrapped line's further rows, Home is the row's start first.
    const row = view.moveToLineBoundary(sel, false).head;
    const head = Math.max(row, start);
    view.dispatch({
      selection: extend ? EditorSelection.range(sel.anchor, head) : EditorSelection.cursor(head, 1),
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };
}

export const homeKeyBindings: KeyBinding[] = [
  { key: "Home", run: toTextStart(false), shift: toTextStart(true) },
  { mac: "Cmd-ArrowLeft", run: toTextStart(false), shift: toTextStart(true) },
];

const FORMATTED = /^(Emphasis|StrongEmphasis|Strikethrough|InlineCode|Link)$/;

/** Bound ahead of Enter's own commands, and never handles the key itself:
 *  steps out of formatting the caret is at the very edge of, so the new line
 *  isn't put between the text and its closing mark, breaking both. */
export const leaveMarksBeforeEnter: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.selection.ranges.length !== 1 || !sel.empty) return false;
  // In a link's address, Enter goes on after the link.
  const node = linkNodeAt(state, sel.head);
  const link = node && linkParts(state, node);
  if (link && sel.head > link.from && sel.head < link.to) {
    const { text } = link;
    const to = sel.head >= text.to ? link.to : sel.head === text.from ? link.from : null;
    if (to !== null) view.dispatch({ selection: EditorSelection.cursor(to), userEvent: "input" });
    return false;
  }
  for (const run of hiddenRuns(state, sel.head)) {
    if (run.from !== sel.head && run.to !== sel.head) continue;
    let target: number | null = null;
    syntaxTree(state).iterate({
      from: run.from,
      to: run.to,
      enter: (n) => {
        if (!FORMATTED.test(n.name)) return;
        if (run.from === sel.head && n.from < run.from && n.to > run.from && n.to <= run.to) target = run.to;
        if (run.to === sel.head && n.to > run.to && n.from >= run.from && n.from < run.to) target = run.from;
      },
    });
    if (target === null) continue;
    view.dispatch({ selection: EditorSelection.cursor(target), userEvent: "input" });
    return false;
  }
  return false;
};
