import { EditorSelection, EditorState, SelectionRange, StateEffect, StateField, type Extension } from "@codemirror/state";
import { type Command, type KeyBinding } from "@codemirror/view";

/**
 * Ctrl-Alt-Up grows the selection one step, Ctrl-Alt-Down takes
 * it back. The steps, each strictly larger than the selection it starts from:
 *
 *   1. the text inside the nearest quotes around it, then with the quotes
 *   2. the sentence
 *   3. the paragraph
 *   4. the whole document
 *
 * A step that wouldn't grow the selection is skipped, so the first press
 * inside a quote selects its words and the first press outside one selects
 * the sentence. Ctrl rather than Mod on purpose: the same keys on Linux and
 * macOS, as with Ctrl-Alt-Left/Right for switching files.
 */

interface Span {
  from: number;
  to: number;
}

/** Opening quote → the closing quotes that can end it. German „…“ and the
 *  English “…” share “, which is why that one is resolved by context. */
const CLOSERS: Record<string, string> = {
  '"': '"',
  "„": "“”",
  "“": "”",
  "«": "»",
  "‚": "‘’",
};

/** The quoted stretches of `text`, as [open, close] offsets of the quote
 *  characters. Straight double quotes alternate; typographic ones nest.
 *  Single straight quotes are left out: they're apostrophes far more often. */
export function quotePairs(text: string): [number, number][] {
  const pairs: [number, number][] = [];
  const open: { ch: string; at: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = open[open.length - 1];
    if (top && CLOSERS[top.ch].includes(ch) && !(ch === '"' && top.ch !== '"')) {
      open.pop();
      pairs.push([top.at, i]);
    } else if (ch === '"') {
      // A straight quote closes the innermost open straight quote, if any.
      const idx = open.map((o) => o.ch).lastIndexOf('"');
      if (idx >= 0) {
        pairs.push([open[idx].at, i]);
        open.length = idx;
      } else open.push({ ch, at: i });
    } else if (ch in CLOSERS) {
      open.push({ ch, at: i });
    }
  }
  return pairs;
}

const LINE_PREFIX = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|>\s?)*/;
const SENTENCE = /\S[^]*?(?:[.!?…]+["'“”»)\]]*(?=\s|$)|$)/g;

/** The sentences of one line, past any list, heading or quote marker. */
export function sentencesOfLine(line: string): Span[] {
  const start = line.match(LINE_PREFIX)![0].length;
  const out: Span[] = [];
  SENTENCE.lastIndex = 0;
  const rest = line.slice(start);
  for (const m of rest.matchAll(SENTENCE)) {
    const text = m[0].trimEnd();
    if (text) out.push({ from: start + m.index, to: start + m.index + text.length });
  }
  return out;
}

/** The run of non-blank lines around `pos`, or null on a blank line. */
function paragraphAt(state: EditorState, pos: number): Span | null {
  const doc = state.doc;
  let first = doc.lineAt(pos);
  if (!first.text.trim()) return null;
  let last = first;
  while (first.number > 1 && doc.line(first.number - 1).text.trim()) first = doc.line(first.number - 1);
  while (last.number < doc.lines && doc.line(last.number + 1).text.trim()) last = doc.line(last.number + 1);
  return { from: first.from, to: last.to };
}

function grows(span: Span, range: SelectionRange): boolean {
  return span.from <= range.from && span.to >= range.to && span.to - span.from > range.to - range.from;
}

function smallest(spans: Span[], range: SelectionRange): Span | null {
  let best: Span | null = null;
  for (const s of spans) {
    if (grows(s, range) && (!best || s.to - s.from < best.to - best.from)) best = s;
  }
  return best;
}

/** One step larger than `range`, or null when it already covers everything. */
export function expandRange(state: EditorState, range: SelectionRange): Span | null {
  const para = paragraphAt(state, range.from);
  if (para && para.to >= range.to) {
    const text = state.doc.sliceString(para.from, para.to);
    const quotes = quotePairs(text).flatMap(([o, c]) => [
      { from: para.from + o + 1, to: para.from + c },
      { from: para.from + o, to: para.from + c + 1 },
    ]);
    const quote = smallest(quotes, range);
    if (quote) return quote;

    const line = state.doc.lineAt(range.from);
    if (line.to >= range.to) {
      const sentence = smallest(
        sentencesOfLine(line.text).map((s) => ({ from: line.from + s.from, to: line.from + s.to })),
        range,
      );
      if (sentence) return sentence;
    }
    if (grows(para, range)) return para;
  }
  const all = { from: 0, to: state.doc.length };
  return grows(all, range) ? all : null;
}

/* The selections each expansion started from, so shrinking can walk back
   exactly. Anything else that moves the selection or edits the doc makes the
   trail stale, and it's dropped. */
const pushStep = StateEffect.define<EditorSelection>();
const popStep = StateEffect.define<null>();

const expansionTrail = StateField.define<EditorSelection[]>({
  create: () => [],
  update(trail, tr) {
    for (const e of tr.effects) {
      if (e.is(pushStep)) return [...trail, e.value];
      if (e.is(popStep)) return trail.slice(0, -1);
    }
    return tr.docChanged || tr.selection ? [] : trail;
  },
});

export const expandSelection: Command = (view) => {
  const { state } = view;
  let changed = false;
  const ranges = state.selection.ranges.map((r) => {
    const next = expandRange(state, r);
    if (!next) return r;
    changed = true;
    return EditorSelection.range(next.from, next.to);
  });
  if (!changed) return true;
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    effects: pushStep.of(state.selection),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};

export const shrinkSelection: Command = (view) => {
  const trail = view.state.field(expansionTrail, false);
  const previous = trail?.[trail.length - 1];
  if (!previous) return true;
  view.dispatch({ selection: previous, effects: popStep.of(null), scrollIntoView: true, userEvent: "select" });
  return true;
};

export const expandSelectionKeyBindings: KeyBinding[] = [
  { key: "Ctrl-Alt-ArrowUp", run: expandSelection, preventDefault: true },
  { key: "Ctrl-Alt-ArrowDown", run: shrinkSelection, preventDefault: true },
];

export const expandSelectionExtension: Extension = expansionTrail;
