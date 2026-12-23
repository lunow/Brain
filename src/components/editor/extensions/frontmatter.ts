import { EditorState, type Text } from "@codemirror/state";
import type { BlockParser, MarkdownConfig } from "@lezer/markdown";

/**
 * Recognizes a leading `---\n...\n---` YAML frontmatter block as a single
 * opaque "Frontmatter" node. Runs before the built-in HorizontalRule parser
 * so the opening `---` isn't mistaken for a thematic break, and — critically
 * — its content is never handed to the inline parser, so stray `[...]` or
 * `**...**` inside frontmatter values can't be misread as markdown syntax
 * (e.g. YAML `tags: [a, b]`).
 */
const frontmatterBlockParser: BlockParser = {
  name: "Frontmatter",
  before: "HorizontalRule",
  parse(cx, line) {
    if (cx.lineStart !== 0 || line.text !== "---") return false;

    const from = cx.lineStart;
    let to = cx.lineStart + line.text.length;

    while (cx.nextLine()) {
      to = cx.lineStart + line.text.length;
      if (line.text === "---") {
        cx.nextLine();
        break;
      }
    }

    cx.addElement(cx.elt("Frontmatter", from, to));
    return true;
  },
};

export const frontmatterExtension: MarkdownConfig = {
  defineNodes: ["Frontmatter"],
  parseBlock: [frontmatterBlockParser],
};

/**
 * Where the text after a leading frontmatter block starts (the line after
 * its closing `---`), or 0 when the document has none. A freshly opened
 * file puts the cursor here: at 0 it would sit inside the block, which
 * shows the raw YAML instead of the table.
 */
export function afterFrontmatter(text: string): number {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return 0;
  const close = /\r?\n---(\r?\n|$)/.exec(text.slice(3));
  if (!close) return 0;
  return Math.min(text.length, 3 + close.index + close[0].length);
}

/** The leading frontmatter block of `doc`: its end (the closing fence's line
 *  end) and where the text after it starts. Null without a closed block. */
export function frontmatterRange(doc: Text): { to: number; after: number } | null {
  if (doc.lines < 2 || doc.line(1).text !== "---") return null;
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (line.text === "---") return { to: line.to, after: n < doc.lines ? doc.line(n + 1).from : line.to };
  }
  return null;
}

/** The userEvent of a click that is meant to open the raw frontmatter: a key
 *  in the table, or a value too nested to edit there (frontmatterWidget). */
export const openFrontmatterEvent = "select.frontmatter";

/**
 * While the frontmatter shows as a table, a click that only lands in it by
 * being close — above the table, in the space below it, on the canvas
 * around the page — puts the cursor on the first line after it instead of
 * opening the raw YAML. The raw YAML stays a click on a key away, or the
 * arrow keys from the text below; drag selections are left alone.
 */
export const frontmatterClickGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select.pointer")) return tr;
  const main = tr.selection.main;
  if (!main.empty) return tr;
  const range = frontmatterRange(tr.startState.doc);
  if (!range || main.head > range.to) return tr;
  // Already editing the raw YAML: clicks inside it go where they land.
  const before = tr.startState.selection.main;
  if (before.from <= range.to) return tr;
  return { selection: { anchor: range.after }, userEvent: "select.pointer", scrollIntoView: tr.scrollIntoView };
});
