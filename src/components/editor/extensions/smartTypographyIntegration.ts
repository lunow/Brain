import type { EditorState, Transaction } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import { findSmartTypographyMatches, type Locale } from "@/typography/smartText";
import { rangeIndex } from "./rangeIndex";

export class SmartTextWidget extends WidgetType {
  constructor(private text: string) {
    super();
  }
  eq(other: SmartTextWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.textContent = this.text;
    return span;
  }
}

/** How far into the document the language is looked for. */
const LOCALE_WITHIN = 500;

/** Whether an edit changed the language, and with it every quote and dash. */
export function localeChanged(tr: Transaction): boolean {
  return !!tr.changes.touchesRange(0, LOCALE_WITHIN) && detectLocale(tr.startState) !== detectLocale(tr.state);
}

/** Reads a `lang:`/`language:` field out of a leading frontmatter block, if any. */
export function detectLocale(state: EditorState): Locale {
  const head = state.doc.sliceString(0, Math.min(state.doc.length, LOCALE_WITHIN));
  const match = head.match(/^---\n[\s\S]*?\blang(?:uage)?:\s*["']?(\w{2})["']?/m);
  const code = match?.[1]?.toLowerCase();
  if (code === "de") return "de";
  if (code === "fr") return "fr";
  return "en";
}

export interface DecorationEntry {
  from: number;
  to: number;
  deco: Decoration;
}

/**
 * Runs smart typography over [from, to] and returns decorations for
 * whichever matches lie inside it and don't fall inside `excludedRanges` —
 * code spans, fenced code, frontmatter, and link targets, collected by the
 * caller during its own tree walk. Applied unconditionally (not gated by
 * active-line like markdown-marker-hiding): the substitutions are meant
 * to be live as you type, the same way word processors auto-correct
 * quotes, not a "preview when unfocused" affordance.
 *
 * The matcher looks at the characters on either side of a match, so it
 * reads a little past both ends of the range, and keeps only what's inside.
 */
export function collectSmartTypographyDecorations(
  state: EditorState,
  excludedRanges: { from: number; to: number }[],
  from = 0,
  to = state.doc.length,
): DecorationEntry[] {
  const locale = detectLocale(state);
  const start = Math.max(0, from - CONTEXT);
  const text = state.doc.sliceString(start, Math.min(state.doc.length, to + CONTEXT));
  const excluded = rangeIndex(excludedRanges);

  const out: DecorationEntry[] = [];
  for (const raw of findSmartTypographyMatches(text, locale)) {
    const m = { from: raw.from + start, to: raw.to + start, replacement: raw.replacement };
    if (m.from < from || m.to > to) continue;
    if (m.from === m.to) {
      if (excluded.contains(m.from)) continue;
      out.push({
        from: m.from,
        to: m.from,
        deco: Decoration.widget({ widget: new SmartTextWidget(m.replacement), side: 1 }),
      });
      continue;
    }
    if (excluded.overlaps(m.from, m.to)) continue;
    out.push({ from: m.from, to: m.to, deco: Decoration.replace({ widget: new SmartTextWidget(m.replacement) }) });
  }
  return out;
}

/** How far past the range the matcher may need to look. */
const CONTEXT = 8;
