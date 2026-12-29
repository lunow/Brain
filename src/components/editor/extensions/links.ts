import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { autolinkHref } from "@/lib/notePaths";

/**
 * `[text](address)`: only the text shows, until the caret goes inside. Then
 * all of it does, to be read and edited like any other text.
 */

export interface LinkParts {
  from: number;
  to: number;
  text: { from: number; to: number };
  href: string | undefined;
}

/** The parts of a Link or Image node, or null for a plain `[text]`, which
 *  the parser also calls a link in case it's defined somewhere. */
export function linkParts(state: EditorState, node: SyntaxNode): LinkParts | null {
  const marks = node.getChildren("LinkMark");
  if (marks.length < 2 || marks[1].to === node.to) return null;
  const url = node.getChild("URL");
  return {
    from: node.from,
    to: node.to,
    text: { from: marks[0].to, to: marks[1].from },
    href: url ? state.sliceDoc(url.from, url.to) : undefined,
  };
}

/** Whether a link shows its markdown: the caret, or a selection, is within
 *  it. Right before or after it isn't, so writing next to a link leaves it
 *  alone. One without any text always does; it couldn't be seen otherwise. */
export function isLinkOpen(state: EditorState, link: LinkParts): boolean {
  if (link.text.from === link.text.to) return true;
  return state.selection.ranges.some((r) =>
    r.empty ? link.from < r.head && r.head < link.to : link.from <= r.from && r.to <= link.to,
  );
}

/** The link the caret is in or right next to, closest around it first. */
export function linkNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
      if (n.name === "Link" || n.name === "Image") return n;
    }
  }
  return null;
}

/** Where the link at `pos` leads, bare web and email addresses included. */
export function hrefAt(state: EditorState, pos: number): string | null {
  const link = linkNodeAt(state, pos);
  if (link) return linkParts(state, link)?.href ?? null;
  for (const side of [1, -1] as const) {
    let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    if (n.name === "Autolink") n = n.getChild("URL");
    else if (n.parent?.name === "Autolink") n = n.parent.getChild("URL");
    if (n?.name === "URL") return autolinkHref(state.sliceDoc(n.from, n.to));
  }
  return null;
}
