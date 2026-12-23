import { describe, expect, it } from "vitest";
import { afterFrontmatter } from "./frontmatter";
import { parseFrontmatter, setFrontmatterValue } from "./frontmatterWidget";

describe("parseFrontmatter", () => {
  it("reads top-level key/value pairs and strips quotes", () => {
    expect(parseFrontmatter('---\ntitle: "Hello: world"\nlang: de\n---')).toEqual([
      { key: "title", value: "Hello: world" },
      { key: "lang", value: "de" },
    ]);
  });

  it("puts list items, flow or block, one per line", () => {
    expect(parseFrontmatter("---\ntags: [a, 'b c']\nauthors:\n  - Ann\n  - Bo\n---")).toEqual([
      { key: "tags", value: "a\nb c" },
      { key: "authors", value: "Ann\nBo" },
    ]);
  });

  it("keeps block scalar lines and skips comments and blanks", () => {
    expect(parseFrontmatter("---\n# note\nsummary: |\n  line one\n  line two\n\ndone: true\n---")).toEqual([
      { key: "summary", value: "line one\nline two" },
      { key: "done", value: "true" },
    ]);
  });

  it("handles an unclosed block", () => {
    expect(parseFrontmatter("---\nid: 1")).toEqual([{ key: "id", value: "1" }]);
  });
});

describe("setFrontmatterValue", () => {
  const src = [
    "---",
    'title: "Old"',
    "tags: [a, b]",
    "sources:",
    "  - https://a.example",
    "  - https://b.example",
    "summary: |",
    "  one",
    "",
    "  two",
    "nested:",
    "  x: 1",
    "---",
  ].join("\n");

  it("keeps a quoted scalar quoted", () => {
    expect(setFrontmatterValue(src, 0, "New")).toContain('title: "New"\ntags');
  });

  it("writes a flow list back as a flow list", () => {
    expect(setFrontmatterValue(src, 1, "a\nb\nc, d")).toContain('tags: [a, b, "c, d"]');
  });

  it("writes a block list one item per line, dropping blank lines", () => {
    const out = setFrontmatterValue(src, 2, "https://a.example\n\nhttps://c.example\n");
    expect(out).toContain("sources:\n  - https://a.example\n  - https://c.example\nsummary: |");
  });

  it("keeps blank lines inside a block scalar", () => {
    expect(parseFrontmatter(src)[3]).toEqual({ key: "summary", value: "one\n\ntwo" });
    expect(setFrontmatterValue(src, 3, "one\n\nthree")).toContain("summary: |\n  one\n\n  three\nnested:");
  });

  it("leaves nested maps alone", () => {
    expect(setFrontmatterValue(src, 4, "x: 2")).toBe(src);
  });

  it("turns a plain scalar with two lines into a list and quotes when needed", () => {
    expect(setFrontmatterValue("---\na: 1\n---", 0, "x\ny: z")).toBe('---\na:\n  - x\n  - "y: z"\n---');
    expect(setFrontmatterValue("---\na: 1\n---", 0, "")).toBe("---\na:\n---");
  });
});

describe("afterFrontmatter", () => {
  it("points at the line after the closing fence", () => {
    expect(afterFrontmatter("---\na: 1\n---\n# Hi")).toBe(13);
    expect(afterFrontmatter("---\r\na: 1\r\n---\r\nx")).toBe(16);
    expect(afterFrontmatter("---\na: 1\n---")).toBe(12);
  });

  it("is 0 without a closed frontmatter block", () => {
    expect(afterFrontmatter("# Hi\n---\n")).toBe(0);
    expect(afterFrontmatter("---\na: 1\n")).toBe(0);
  });
});
