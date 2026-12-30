import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { livePreviewField } from "./livePreview";

function stateOf(doc: string, cursor: number): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), livePreviewField],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** The blank-line decorations as "<line>:<class>", in document order. */
function blankLines(state: EditorState): string[] {
  const out: string[] = [];
  state.field(livePreviewField).between(0, state.doc.length, (from, _to, deco) => {
    const cls = (deco.spec as { class?: string }).class;
    if (cls?.includes("cm-mkBlank")) out.push(`${state.doc.lineAt(from).number}:${cls}`);
  });
  return out;
}

describe("blank-line decorations", () => {
  it("collapses the blank lines between blocks, sparing the caret's own", () => {
    // "Hello\n\n" with the caret on the empty line just opened with Enter.
    // The gap above it is already the tight one it will have once typed in.
    expect(blankLines(stateOf("Hello\n\n", 7))).toEqual(["2:cm-mkBlank cm-mkGapTight"]);
  });

  it("keeps the gap above a new paragraph the same when its first character is typed", () => {
    const empty = stateOf("Hello\n\n", 7);
    const typed = empty.update({ changes: { from: 7, insert: "x" }, selection: EditorSelection.cursor(8) }).state;
    ensureSyntaxTree(typed, typed.doc.length, 5000);
    expect(blankLines(empty)).toEqual(blankLines(typed));
  });

  it("shows the blank lines between the gaps as real empty lines, wherever the caret is", () => {
    const gaps = ["2:cm-mkBlank cm-mkGapTight", "5:cm-mkBlank cm-mkGapTight"];
    for (const caret of [0, 7, 8, 10]) expect(blankLines(stateOf("Hello\n\n\n\n\nNext", caret))).toEqual(gaps);
    expect(blankLines(stateOf("Hello\n\n\nNext", 0))).toEqual(["2:cm-mkBlank cm-mkGapTight"]);
  });

  it("shows blank lines at the top of the document", () => {
    expect(blankLines(stateOf("\nHello", 6))).toEqual([]);
    expect(blankLines(stateOf("\n\nHello", 7))).toEqual(["2:cm-mkBlank cm-mkGapTight"]);
  });

  it("closes off with a loose gap when nothing but a heading follows", () => {
    expect(blankLines(stateOf("Hello\n\n# Next", 0))).toEqual(["2:cm-mkBlank cm-mkGapLoose"]);
  });

  it("recollapses a line the caret has left, on a selection-only update", () => {
    // Caret on the separator itself: it stays a line, line 3 collapses.
    const state = stateOf("Hello\n\n", 6);
    expect(blankLines(state)).toEqual(["3:cm-mkBlank cm-mkGapLoose"]);
    // A pure caret move: the doc and the syntax tree are untouched, which is
    // exactly the case the run cache has to not answer from a stale result.
    const moved = state.update({ selection: EditorSelection.cursor(0) }).state;
    expect(moved.doc.toString()).toBe(state.doc.toString());
    expect(blankLines(moved)).toEqual(["2:cm-mkBlank cm-mkGapTight"]);
  });

  it("moves the gap onto the line after the caret's own blank line", () => {
    const state = stateOf("Hello\n\n\nworld", 6);
    expect(blankLines(state)).toEqual(["3:cm-mkBlank cm-mkGapTight"]);
  });
});

/** The text left visible once the replace decorations are applied. */
function visibleText(state: EditorState): string {
  let text = state.doc.toString();
  const hidden: [number, number][] = [];
  state.field(livePreviewField).between(0, state.doc.length, (from, to, deco) => {
    if ((deco.spec as { widget?: unknown }).widget === undefined && deco.point) hidden.push([from, to]);
  });
  for (const [from, to] of hidden.reverse()) text = text.slice(0, from) + text.slice(to);
  return text;
}

/** data-href of each link decoration, in document order. */
function linkHrefs(state: EditorState): string[] {
  const out: string[] = [];
  state.field(livePreviewField).between(0, state.doc.length, (_from, _to, deco) => {
    const href = (deco.spec as { attributes?: Record<string, string> }).attributes?.["data-href"];
    if (href) out.push(href);
  });
  return out;
}

describe("links", () => {
  it("keeps a bare email visible and links it via mailto", () => {
    const state = stateOf("Write to me@example.com today", 0);
    expect(visibleText(state)).toBe("Write to me@example.com today");
    expect(linkHrefs(state)).toEqual(["mailto:me@example.com"]);
  });

  it("keeps bare and angle-bracket URLs visible, hiding only the brackets", () => {
    expect(visibleText(stateOf("see www.example.com", 0))).toBe("see www.example.com");
    expect(visibleText(stateOf("see <https://example.com>", 0))).toBe("see https://example.com");
  });

  it("still hides the url half of a markdown link", () => {
    const state = stateOf("a [site](https://example.com) b", 0);
    expect(visibleText(state)).toBe("a site b");
    expect(linkHrefs(state)).toEqual(["https://example.com"]);
  });
});

describe("hard breaks", () => {
  it("hides Shift-Enter's backslash before and after the new line gets text", () => {
    // "Hello\\\n" with the caret on the empty line Shift-Enter just opened.
    expect(visibleText(stateOf("Hello\\\n", 7))).toBe("Hello\n");
    expect(visibleText(stateOf("Hello\\\nx", 8))).toBe("Hello\nx");
  });

  it("leaves an escaped backslash alone", () => {
    expect(visibleText(stateOf("Hello\\\\\n", 8))).toBe("Hello\\\\\n");
  });

  it("shows a stray trailing backslash once the caret leaves the empty line", () => {
    expect(visibleText(stateOf("Hello\\\n", 0))).toBe("Hello\\\n");
  });
});

/** Heading-related decorations on line 1: classes and hanging-mark text. */
function headingDecos(state: EditorState): string[] {
  const out: string[] = [];
  state.field(livePreviewField).between(0, state.doc.line(1).to, (from, to, deco) => {
    const spec = deco.spec as { class?: string; widget?: { text?: string; settled?: boolean } };
    if (spec.class?.startsWith("cm-mkH")) out.push(spec.class);
    else if (spec.widget?.text !== undefined) out.push(`hang:${spec.widget.text}:${spec.widget.settled ? "settled" : "typing"}`);
    else if (!spec.class && !spec.widget && to > from) out.push("hidden");
  });
  return out.sort();
}

describe("heading marks", () => {
  it("keeps a lone # visible, hung in the margin, without heading styling", () => {
    expect(headingDecos(stateOf("#", 1))).toEqual(["hang:#:typing"]);
    expect(headingDecos(stateOf("## ", 3))).toEqual(["hang:## :typing"]);
  });

  it("leaves a gap after the marks only once the space is typed", () => {
    const markClass = (doc: string) => {
      let widget: { className: string } | undefined;
      stateOf(doc, doc.length).field(livePreviewField).between(0, doc.length, (_from, _to, deco) => {
        widget ??= (deco.spec as { widget?: { className: string } }).widget;
      });
      return widget!.className;
    };
    expect(markClass("##")).toContain("cm-mkHangingMarkNoSpace");
    expect(markClass("## ")).not.toContain("cm-mkHangingMarkNoSpace");
  });

  it("styles the heading once it has text, showing the marks while the caret is on it", () => {
    expect(headingDecos(stateOf("## Title", 8))).toEqual([
      "cm-mkH2",
      "cm-mkHeadingLine cm-mkHeadingLine2",
      "hang:## :settled",
    ]);
  });

  it("hides the marks when the caret is elsewhere", () => {
    expect(headingDecos(stateOf("# Title\n\nBody", 13))).toEqual([
      "cm-mkH1",
      "cm-mkHeadingLine cm-mkHeadingLine1",
      "hidden",
    ]);
  });
});
