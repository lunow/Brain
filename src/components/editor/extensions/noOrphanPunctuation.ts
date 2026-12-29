import { syntaxTree } from "@codemirror/language";
import { type EditorState, Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { isLinkOpen, linkParts } from "./links";

/**
 * Keeps punctuation on the line of the word it touches, so a wrapped line
 * never starts with a lone closing quote, full stop or bracket.
 *
 * The browser's line breaking gets this wrong for German quotes in
 * particular: the closing “ is the English *opening* quote, and a break is
 * allowed before an opening quote — so „Hallo“ could wrap as „Hallo / “.
 * Rather than second-guess the browser per character, every run of
 * punctuation and symbols is glued to the character before and after it
 * (when those aren't spaces) with a no-wrap span. Dashes and slashes are
 * left out: breaking after them is normal, and gluing them would make long
 * compounds and paths unbreakable.
 */

/* A run of punctuation. A link's target, `](url)` or `](url "title")`, counts
   as punctuation too: the live preview hides it, so a quote after a link
   sits visually right after the link text and has to hold on to that. */
const RUN = /(?:\]\([^)\s]*(?:\s+"[^"]*")?\)|(?![-‐‑‒–—/\\|])[\p{P}\p{S}])+/gu;
const BREAKABLE = /[\s\-‐‑‒–—/\\|]/u;

/** The stretches of `text` to keep on one line: each punctuation run plus
 *  the non-space character on either side of it. Runs with no neighbour to
 *  hold on to are left alone. */
export function gluedRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(RUN)) {
    let from = m.index;
    let to = from + m[0].length;
    if (from > 0 && !BREAKABLE.test(text[from - 1])) from--;
    if (to < text.length && !BREAKABLE.test(text[to])) to++;
    if (to - from === m[0].length) continue;
    const last = out[out.length - 1];
    if (last && last[1] >= from) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

// Inclusive: a smart quote at either end is a widget replacing exactly the
// span's first or last character, and a non-inclusive mark stops short of it.
const glue = Decoration.mark({ class: "cm-nowrap", inclusive: true });

/** Links showing their markdown on this line: an address must be able to
 *  wrap, so nothing in them is glued. */
function openLinks(state: EditorState, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  if (!state.selection.ranges.some((r) => r.from <= to && r.to >= from)) return out;
  syntaxTree(state).iterate({
    from,
    to,
    enter: (n) => {
      if (n.name !== "Link" && n.name !== "Image") return;
      const link = linkParts(state, n.node);
      if (link && isLinkOpen(state, link)) out.push(link);
    },
  });
  return out;
}

/** A list number has a box of its own (blockLines.ts), which gluing only its
 *  last digit to the full stop would cut in two. */
const LIST_NUMBER = /^[\s>]*\d+[.)](?=\s)/;

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  let done = -1; // end of the last line added: visible ranges can share a line
  for (const { from, to } of view.visibleRanges) {
    let pos = Math.max(from, done + 1);
    while (pos <= to) {
      const line = doc.lineAt(pos);
      const open = openLinks(view.state, line.from, line.to);
      const number = LIST_NUMBER.exec(line.text)?.[0].length ?? 0;
      for (const [a, b] of gluedRanges(line.text)) {
        if (b <= number) continue;
        const from = line.from + a;
        const to = line.from + b;
        if (!open.some((l) => l.from < to && l.to > from)) builder.add(from, to, glue);
      }
      done = line.to;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const noOrphanPunctuation = [
  // Lowest precedence so the span wraps the live preview's replacements too
  // (in CodeMirror the higher-precedence decoration nests inside). Smart
  // quotes are drawn as widgets replacing the typed character; at default
  // precedence the span held "o" while the „“ widget sat outside it, free
  // to wrap onto a line of its own (WebKitGTK does; Chrome happens not to).
  Prec.lowest(ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.selectionSet) this.decorations = build(update.view);
      }
    },
    { decorations: (p) => p.decorations },
  )),
  // `pre` rather than `nowrap`: the span never holds spaces, but `nowrap`
  // would also collapse them if it ever did, unlike the editor's pre-wrap.
  EditorView.baseTheme({ ".cm-nowrap": { whiteSpace: "pre" } }),
];
