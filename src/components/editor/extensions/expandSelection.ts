import { EditorSelection, EditorState, SelectionRange, StateEffect, StateField, type Extension } from "@codemirror/state";
import { type Command, type KeyBinding } from "@codemirror/view";

/**
 * Ctrl-Alt-Up grows the selection one step, Ctrl-Alt-Down takes
 * it back. The steps, each strictly larger than the selection it starts from:
 *
 *   1. the word
 *   2. the section between commas, when the sentence has any
 *   3. the sentence inside the quote, when the quote holds more than one
 *   4. the text inside the nearest quotes around it, then with the quotes
 *   5. the section and sentence the quote is in
 *   6. the paragraph
 *   7. the whole document
 *
 * Each press takes the smallest of these that grows the selection. A sentence never
 * ends inside a quote it doesn't belong to: `He said "Hi. Bye." and left.`
 * is one sentence around the quote, and two inside it. Ctrl rather than Mod on purpose: the same keys on Linux and
 * macOS, as with Ctrl-Alt-Left/Right for switching files.
 */

interface Span {
  from: number;
  to: number;
  /** A caret up to here counts as in it: after the comma or full stop that
   *  a section leaves out. */
  reach?: number;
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

/** The sentences of `text`, offset by `base`. One that goes on in lowercase
 *  hadn't ended: `He said "Hi?" and left.`, `z.B. hier`. */
function splitSentences(text: string, base = 0): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(SENTENCE)) {
    const t = m[0].trimEnd();
    if (!t) continue;
    const prev = out[out.length - 1];
    if (prev && /^\p{Ll}/u.test(t)) prev.to = base + m.index + t.length;
    else out.push({ from: base + m.index, to: base + m.index + t.length });
  }
  return out;
}

/** The sentences of one line, past any list, heading or quote marker. */
export function sentencesOfLine(line: string): Span[] {
  const start = line.match(LINE_PREFIX)![0].length;
  return splitSentences(line.slice(start), start);
}

/** Joins neighbouring sentences whose boundary falls inside a quote that lies
 *  wholly within `[from, to]`: a full stop in a quotation doesn't end the
 *  sentence quoting it. `quotes` are [open, close] in the sentences' offsets. */
function mergeAcrossQuotes(sentences: Span[], quotes: [number, number][], from: number, to: number): Span[] {
  const inner = quotes.filter(([o, c]) => o >= from && c < to);
  const out: Span[] = [];
  for (const s of sentences) {
    const prev = out[out.length - 1];
    if (prev && inner.some(([o, c]) => o < prev.to && c >= prev.to)) prev.to = s.to;
    else out.push({ ...s });
  }
  return out;
}

/** The parts of a sentence between its commas, without those or the full stop
 *  at the end; none for a sentence without commas. A comma inside a quotation
 *  is the quotation's, and one in a number ("3,5") separates nothing. */
function sectionsOf(state: EditorState, sentence: Span, quotes: [number, number][]): Span[] {
  const text = state.doc.sliceString(sentence.from, sentence.to);
  const inner = quotes.filter(([o, c]) => o >= sentence.from && c < sentence.to);
  const commas = [...text.matchAll(/,(?=\s|$)/g)]
    .map((m) => sentence.from + m.index)
    .filter((at) => !inner.some(([o, c]) => o < at && at < c));
  const out: Span[] = [];
  let start = sentence.from;
  for (const end of [...commas, sentence.to]) {
    const part = state.doc.sliceString(start, end);
    const words = part.trim().replace(/[.!?…]+$/, "");
    const from = start + part.length - part.trimStart().length;
    if (words) out.push({ from, to: from + words.length, reach: Math.min(end + 1, sentence.to) });
    start = end + 1;
  }
  return out.length > 1 ? out : [];
}

/** Hyphens and apostrophes inside a word are part of it: "E-Mail", "geht's". */
const WORD = /[\p{L}\p{N}_]+(?:['’-][\p{L}\p{N}_]+)*/gu;

/** The word the caret is in or right next to. */
function wordAt(state: EditorState, pos: number): Span | null {
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(WORD)) {
    const from = line.from + m.index;
    if (from <= pos && pos <= from + m[0].length) return { from, to: from + m[0].length };
  }
  return null;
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
  const to = range.empty ? (span.reach ?? span.to) : span.to;
  return span.from <= range.from && to >= range.to && span.to - span.from > range.to - range.from;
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
  const word = range.empty ? wordAt(state, range.head) : null;
  if (word) return word;
  const para = paragraphAt(state, range.from);
  if (para && para.to >= range.to) {
    const text = state.doc.sliceString(para.from, para.to);
    const pairs = quotePairs(text).map(([o, c]): [number, number] => [para.from + o, para.from + c]);
    const candidates: Span[] = [];
    for (const [o, c] of pairs) {
      candidates.push({ from: o + 1, to: c }, { from: o, to: c + 1 });
      // The sentences inside the quote, when it holds more than one.
      const inside = mergeAcrossQuotes(splitSentences(state.doc.sliceString(o + 1, c), o + 1), pairs, o + 1, c);
      if (inside.length > 1) candidates.push(...inside);
      for (const s of inside) candidates.push(...sectionsOf(state, s, pairs));
    }
    const line = state.doc.lineAt(range.from);
    if (line.to >= range.to) {
      const sentences = sentencesOfLine(line.text).map((s) => ({ from: line.from + s.from, to: line.from + s.to }));
      const whole = mergeAcrossQuotes(sentences, pairs, line.from, line.to);
      candidates.push(...whole, ...whole.flatMap((s) => sectionsOf(state, s, pairs)));
    }
    const next = smallest(candidates, range);
    if (next) return next;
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
