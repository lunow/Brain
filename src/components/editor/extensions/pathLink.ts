import { rangeIndex } from "./rangeIndex";
import type { EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { revealInFinder } from "@/lib/tauri-commands";
import { fileManagerName, modClickLabel } from "@/lib/platform";

export interface DecorationEntry {
  from: number;
  to: number;
  deco: Decoration;
}

// A run of non-whitespace starting with "/" and not containing markdown
// delimiter characters that would make it ambiguous with surrounding syntax
// (parens/brackets/angle brackets already used by links and autolinks).
const PATH_PATTERN = /\/[^\s()<>[\]]+/g;
// What a path can't directly follow: in "and/or", "24/7" or "~/notes" the
// slash belongs to the word before it.
const PART_OF_WORD = /[\p{L}\p{N}\p{M}.~/%-]/u;
// Trailing punctuation is almost never part of the path itself ("see /a/b.").
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

/**
 * Finds absolute filesystem paths in the document's prose text and returns
 * mark decorations for them (Cmd/Ctrl-click reveals the path in the file manager via
 * `pathLinkClickHandler`, below). Follows the same excluded-ranges
 * contract as `collectSmartTypographyDecorations`: the caller collects code,
 * frontmatter, and link-target ranges during its own tree walk so paths
 * inside those are left untouched.
 */
export function collectPathLinkDecorations(
  state: EditorState,
  excludedRanges: { from: number; to: number }[],
  rangeFrom = 0,
  rangeTo = state.doc.length,
): DecorationEntry[] {
  // Whole lines, so a path is never cut off at the range's edge.
  const start = state.doc.lineAt(rangeFrom).from;
  const text = state.doc.sliceString(start, state.doc.lineAt(rangeTo).to);
  const excluded = rangeIndex(excludedRanges);

  const out: DecorationEntry[] = [];
  PATH_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATH_PATTERN.exec(text))) {
    let from = match.index;
    let to = from + match[0].length;
    if (from > 0 && PART_OF_WORD.test(text[from - 1])) continue;
    const trimMatch = text.slice(from, to).match(TRAILING_PUNCTUATION);
    if (trimMatch) to -= trimMatch[0].length;
    if (to <= from + 1) continue; // just "/" or nothing left after trimming
    const path = text.slice(from, to);
    from += start;
    to += start;
    if (from < rangeFrom || to > rangeTo) continue;
    if (excluded.overlaps(from, to)) continue;

    out.push({
      from,
      to,
      deco: Decoration.mark({
        class: "cm-mkPathLink",
        attributes: { title: `${modClickLabel} to reveal in ${fileManagerName}`, "data-path": path },
      }),
    });
  }
  return out;
}

/** Cmd/Ctrl-click on a `cm-mkPathLink` span reveals that path in the system
 *  file manager. */
export const pathLinkClickHandler = EditorView.domEventHandlers({
  mousedown(event) {
    if (!(event.metaKey || event.ctrlKey)) return false;
    const target = event.target as HTMLElement | null;
    const el = target?.closest?.("[data-path]") as HTMLElement | null;
    if (!el) return false;
    const path = el.getAttribute("data-path");
    if (!path) return false;
    event.preventDefault();
    revealInFinder(path);
    return true;
  },
});
