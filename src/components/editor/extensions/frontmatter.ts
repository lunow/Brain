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
