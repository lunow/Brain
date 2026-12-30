import { defaultKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { fenceKeyBindings, fences } from "./fences";
import { frontmatterExtension } from "./frontmatter";
import { formatting, formattingKeyBindings, typeFormatted } from "./formatting";
import { leaveMarksBeforeEnter, settleCaret, skipHiddenMarks } from "./hiddenMarks";
import { hrefAt } from "./links";
import { listKeyBindings } from "./lists";
import { livePreviewField } from "./livePreview";
import { moveKeyBindings } from "./moveBlocks";
import { paragraphKeyBindings, paragraphs } from "./paragraphs";
import { collectPathLinkDecorations } from "./pathLink";

/** The editor's bindings, in MarkdownEditor's order. */
const BINDINGS = [
  { key: "Enter", run: leaveMarksBeforeEnter },
  ...fenceKeyBindings,
  ...moveKeyBindings,
  ...formattingKeyBindings,
  ...listKeyBindings,
  ...paragraphKeyBindings,
];

function stateOf(marked: string): EditorState {
  const anchor = marked.indexOf("|");
  const head = marked.lastIndexOf("|");
  const state = EditorState.create({
    doc: marked.replace(/\|/g, ""),
    selection: head > anchor ? EditorSelection.range(anchor, head - 1) : EditorSelection.cursor(anchor),
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM, frontmatterExtension], addKeymap: false }),
      livePreviewField,
      paragraphs,
      skipHiddenMarks,
      formatting,
      fences,
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** Presses keys and types text ("Mod-b", "Enter", or anything else as text)
 *  in a doc with `|` for the caret, and shows the result the same way. */
function write(marked: string, ...input: string[]): string {
  const view = {
    state: stateOf(marked),
    // Some of CodeMirror's commands take it off the view, so no `this`.
    dispatch: (...specs: TransactionSpec[]) => {
      view.state = view.state.update(...specs).state;
    },
  };
  const v = view as unknown as EditorView;
  const insert = (text: string) => {
    const spec = typeFormatted(view.state, text);
    if (spec) return view.dispatch(spec);
    view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
  };
  for (const item of input) {
    const shifted = item === "Shift-Tab";
    const key = shifted ? "Tab" : item;
    const own = BINDINGS.filter((b) => b.key === key);
    if (own.length === 0) {
      for (const char of item) insert(char);
      continue;
    }
    if (own.some((b) => (shifted ? (b as { shift?: typeof b.run }).shift : b.run)?.(v))) continue;
    if (key === "Enter") insert("\n");
    else defaultKeymap.find((b) => b.key === key)?.run?.(v);
  }
  const { anchor, head } = view.state.selection.main;
  const doc = view.state.doc.toString();
  if (anchor === head) return `${doc.slice(0, head)}|${doc.slice(head)}`;
  return `${doc.slice(0, anchor)}|${doc.slice(anchor, head)}|${doc.slice(head)}`;
}

describe("moving over hidden marks", () => {
  /** Every position the right (or left) arrow visits. */
  function walk(doc: string, dir: 1 | -1): number[] {
    const state = stateOf(`${doc}|`);
    const out: number[] = [];
    let at = dir > 0 ? 0 : doc.length;
    while (at !== (dir > 0 ? doc.length : 0)) out.push((at = settleCaret(state, at, at + dir)));
    return out;
  }

  it("moves one visible character per press", () => {
    expect(walk("a **bc** d", 1)).toEqual([1, 2, 5, 6, 9, 10]);
    expect(walk("a **bc** d", -1)).toEqual([9, 8, 5, 4, 1, 0]);
  });
  it("steps out of formatting at the end of the line", () => {
    expect(walk("a **b**", 1)).toEqual([1, 2, 5, 7]);
  });
  it("goes into a link's markdown, which shows then", () => {
    expect(walk("[a](b)", 1)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(walk("[a](b)", -1)).toEqual([5, 4, 3, 2, 1, 0]);
  });
  it("crosses an ellipsis in one press", () => {
    expect(walk("a...b", 1)).toEqual([1, 4, 5]);
  });
});

describe("Backspace and Delete at hidden marks", () => {
  it("delete the visible character", () => {
    expect(write("a **bc**|", "Backspace")).toBe("a **b|**");
    expect(write("a [bc](https://e.com)|", "Backspace")).toBe("a [b|](https://e.com)");
    expect(write("a |**bc**", "Delete")).toBe("a **|c**");
    expect(write("a **|bc**", "Backspace")).toBe("a|**bc**");
  });
  it("take the marks away with the last character", () => {
    expect(write("a **b|**", "Backspace")).toBe("a |");
    expect(write("a ***b***|", "Backspace")).toBe("a |");
    expect(write("a [b|](https://e.com)", "Backspace")).toBe("a [|](https://e.com)");
  });
  it("keep text bold that would end in a space", () => {
    expect(write("**a b|**", "Backspace")).toBe("**a** |");
    expect(write("**a b|**", "Backspace", "c")).toBe("**a c|**");
  });
  it("delete words, not marks", () => {
    expect(write("a **b c**|", "Ctrl-Backspace")).toBe("a **b** |");
    expect(write("a **b**.|", "Ctrl-Backspace")).toBe("a **b**|");
  });
});

describe("Mod-b and Mod-i", () => {
  it("write nothing until there's something to format", () => {
    expect(write("|", "Mod-b")).toBe("|");
    expect(write("|", "Mod-b", "a")).toBe("**a|**");
    expect(write("|", "Mod-b", "Mod-i", "a")).toBe("***a|***");
    expect(write("|", "Mod-b", "Mod-b", "a")).toBe("a|");
  });
  it("never leave a space in front of the closing marks", () => {
    expect(write("|", "Mod-b", "one ")).toBe("**one** |");
    expect(write("|", "Mod-b", "one two")).toBe("**one two|**");
    expect(write("|", "Mod-b", "one ", "Backspace", "s")).toBe("**ones|**");
  });
  it("switch the format off for what comes next", () => {
    expect(write("|", "Mod-b", "one", "Mod-b", " two")).toBe("**one** two|");
    expect(write("|", "Mod-b", "one ", "Mod-b", "two")).toBe("**one** two|");
    expect(write("**one**|", "Mod-b", "s")).toBe("**ones|**");
  });
  it("format a selection without the spaces around it", () => {
    expect(write("a |b |c", "Mod-b")).toBe("a **|b|** c");
    expect(write("a |b|", "Mod-b", "Mod-b")).toBe("a |b|");
  });
  it("format each paragraph and list item of a selection", () => {
    expect(write("|a\n\n- b|", "Mod-b")).toBe("**|a**\n\n- **b|**");
    expect(write("**|a**\n\n- **b|**", "Mod-b")).toBe("|a\n\n- b|");
  });
  it("take in bold text inside the selection", () => {
    expect(write("|a **b** c|", "Mod-b")).toBe("**|a b c|**");
  });
  it("still work on the word around the caret", () => {
    expect(write("o|ne", "Mod-b")).toBe("**o|ne**");
  });
});

describe("Enter at the edge of formatting", () => {
  it("doesn't cut the marks off", () => {
    expect(write("**a|**", "Enter")).toBe("**a**\n\n|");
    expect(write("[a|](https://e.com)", "Enter")).toBe("[a](https://e.com)\n\n|");
    expect(write("[a](https://e.com|)", "Enter")).toBe("[a](https://e.com)\n\n|");
    expect(write("a\n\n**|b**", "Enter")).toBe("a\n\n\n\n|**b**");
  });
});

describe("lists", () => {
  it("end at an empty item, with the next text a paragraph of its own", () => {
    expect(write("- a|", "Enter", "Enter", "b")).toBe("- a\n\nb|");
    expect(write("1. a\n2. b|", "Enter", "Enter", "c")).toBe("1. a\n2. b\n\nc|");
    expect(write("- a\n- |\n- c", "Enter")).toBe("- a\n\n|\n\n- c");
  });
  it("go back into the list with Backspace", () => {
    expect(write("- a|", "Enter", "Enter", "Backspace")).toBe("- a|");
  });
  it("go up a level at an empty nested item", () => {
    expect(write("- a\n  - |", "Enter")).toBe("- a\n- |");
  });
  it("change level with Tab and Shift-Tab", () => {
    expect(write("- a\n- b|", "Tab")).toBe("- a\n  - b|");
    expect(write("- a\n  - b|", "Shift-Tab")).toBe("- a\n- b|");
    expect(write("- a\n- b|\n  - c", "Tab")).toBe("- a\n  - b|\n    - c");
    expect(write("- a\n- |b\n- c|", "Tab")).toBe("- a\n  - |b\n  - c|");
  });
  it("number items through as they move", () => {
    expect(write("1. a\n2. b|\n3. c", "Tab")).toBe("1. a\n   1. b|\n2. c");
    expect(write("1. a\n   1. b|\n2. c", "Shift-Tab")).toBe("1. a\n2. b|\n3. c");
  });
  it("number an item that was the first of its sublist", () => {
    expect(write("1. a\n   1. b|", "Shift-Tab")).toBe("1. a\n2. b|");
    expect(write("1. a\n1. b\n   1. c|", "Shift-Tab")).toBe("1. a\n1. b\n1. c|");
  });
  it("do nothing where there's no level to go to", () => {
    expect(write("- a|", "Tab")).toBe("- a|");
    expect(write("- a|", "Shift-Tab")).toBe("- a|");
    expect(write("text|", "Tab")).toBe("text|");
  });
  it("leave Tab to indent code", () => {
    expect(write("```\n|a\n```", "Tab")).toBe("```\n  |a\n```");
  });
});

describe("path links", () => {
  const paths = (doc: string) =>
    collectPathLinkDecorations(EditorState.create({ doc }), []).map((d) => doc.slice(d.from, d.to));
  it("are paths, not words with a slash", () => {
    expect(paths("and/or 24/7 km/h ~/notes ./a größe/maß")).toEqual([]);
    expect(paths("see /usr/bin, (/etc/hosts) or \"/a/b\".")).toEqual(["/usr/bin", "/etc/hosts", '/a/b"']);
  });
});

describe("links", () => {
  /** The document as shown: what's hidden is left out. */
  function shown(marked: string): string {
    const state = stateOf(marked);
    let out = "";
    let at = 0;
    state.field(livePreviewField).between(0, state.doc.length, (from, to, deco) => {
      if (from === to || !deco.point || deco.spec.widget) return;
      out += state.sliceDoc(at, from);
      at = to;
    });
    return out + state.sliceDoc(at);
  }

  it("show their markdown while the caret is inside", () => {
    expect(shown("a [b|c](https://e.com) d")).toBe("a [bc](https://e.com) d");
    expect(shown("a [bc](https://e|.com) d")).toBe("a [bc](https://e.com) d");
    expect(shown("a [|bc|](https://e.com) d")).toBe("a [bc](https://e.com) d");
  });
  it("show only their text otherwise, right next to them too", () => {
    expect(shown("a| [bc](https://e.com) d")).toBe("a bc d");
    expect(shown("a |[bc](https://e.com) d")).toBe("a bc d");
    expect(shown("a [bc](https://e.com)| d")).toBe("a bc d");
    expect(shown('a [bc](https://e.com "title")| d')).toBe("a bc d");
  });
  it("are only links once there's an address", () => {
    expect(shown("a [bc]|")).toBe("a [bc]");
  });
  it("stay visible without any text", () => {
    expect(shown("[](https://e.com) a|")).toBe("[](https://e.com) a");
  });
  it("lead somewhere from anywhere in or next to them", () => {
    const href = (marked: string) => {
      const state = stateOf(marked);
      return hrefAt(state, state.selection.main.head);
    };
    expect(href("a [b|c](https://e.com) d")).toBe("https://e.com");
    expect(href("a [bc](https://e.com)|")).toBe("https://e.com");
    expect(href("a [**b|c**](https://e.com)")).toBe("https://e.com");
    expect(href("see www.e|.com")).toBe("https://www.e.com");
    expect(href("see <https://e|.com>")).toBe("https://e.com");
    expect(href("a| [bc](https://e.com)")).toBeNull();
  });
});

describe("the text below the caret", () => {
  /** The blank lines drawn as gaps, by line number. */
  function gaps(marked: string): string[] {
    const state = stateOf(marked);
    const out: string[] = [];
    state.field(livePreviewField).between(0, state.doc.length, (from, _to, deco) => {
      const m = /cm-mkGap(\w+)/.exec((deco.spec as { class?: string }).class ?? "");
      if (m) out.push(`${state.doc.lineAt(from).number} ${m[1]}`);
    });
    return out;
  }

  it("doesn't move when a new paragraph gets its first letter", () => {
    expect(gaps("a\n\n|\n\nb")).toEqual(["2 Tight", "4 Tight"]);
    expect(gaps("a\n\nx|\n\nb")).toEqual(["2 Tight", "4 Tight"]);
    expect(gaps("a\n\n|\n\n# B")).toEqual(["2 Tight", "4 Loose"]);
    expect(gaps("|\n\nb")).toEqual(["2 Tight"]);
    expect(gaps("x|\n\nb")).toEqual(["2 Tight"]);
  });
  it("doesn't move with the caret", () => {
    for (const doc of ["a|\n\n\n\nb", "a\n\n|\n\nb", "a\n\n\n\n|b"]) expect(gaps(doc)).toEqual(["2 Tight", "4 Tight"]);
  });
  it("doesn't move the line when it becomes a list, a quote or a heading", () => {
    for (const start of ["x", "-", "- ", "1. ", "> ", "#", "## "]) expect(gaps(`a\n\n${start}|`)).toEqual(["2 Tight"]);
    expect(gaps("a\n\n# B|")).toEqual(["2 Loose"]);
  });
});

describe("code blocks and frontmatter", () => {
  it("get their closing fence with the opening one", () => {
    expect(write("|\n\nbelow", "```")).toBe("```|\n```\n\nbelow");
    expect(write("|", "```js", "Enter", "a")).toBe("```js\na|\n```");
    expect(write("|\n\nbelow", "---")).toBe("---|\n---\n\nbelow");
    expect(write("a\n\n|", "---")).toBe("a\n\n---|");
    expect(write("|", "````")).toBe("````|\n````");
  });
  it("can be closed by hand", () => {
    expect(write("|", "```", "Enter", "a", "Enter", "```")).toBe("```\na\n```|");
    expect(write("|", "---", "Enter", "a: b", "Enter", "---")).toBe("---\na: b\n---|");
  });
  it("aren't closed twice when a fence is put back", () => {
    expect(write("``|\na\n```", "`")).toBe("```|\na\n```");
    expect(write("--|\na: b\n---", "-")).toBe("---|\na: b\n---");
  });
  it("aren't closed by a rule or a block further down", () => {
    expect(write("|\n\nSome text.\n\n---", "---")).toBe("---|\n---\n\nSome text.\n\n---");
    expect(write("|\n\n```js\na\n```", "```")).toBe("```|\n```\n\n```js\na\n```");
  });
  it("go away with Backspace while empty", () => {
    expect(write("|\n\nbelow", "```", "Backspace")).toBe("``|\n\nbelow");
    expect(write("```\na|\n```", "Backspace")).toBe("```\n|\n```");
  });
  it("are followed by a paragraph", () => {
    expect(write("```\na\n```|", "Enter", "b")).toBe("```\na\n```\n\nb|");
  });
});

describe("Alt-Up and Alt-Down", () => {
  it("swap whole blocks and keep the caret in its text", () => {
    expect(write("one\n\ntw|o\n\nthree", "Alt-ArrowUp")).toBe("tw|o\n\none\n\nthree");
    expect(write("one\n\ntw|o\n\nthree", "Alt-ArrowDown")).toBe("one\n\nthree\n\ntw|o");
    expect(write("|one\n\ntwo", "Alt-ArrowDown")).toBe("two\n\n|one");
    expect(write("one\n\ntwo|", "Alt-ArrowUp")).toBe("two|\n\none");
    expect(write("one\n\ntwo|", "Alt-ArrowUp", "Alt-ArrowDown")).toBe("one\n\ntwo|");
  });
  it("move everything selected", () => {
    expect(write("a\n\n|b\n\nc|\n\nd", "Alt-ArrowUp")).toBe("|b\n\nc|\n\na\n\nd");
    expect(write("a\n\n|b\n\nc|\n\nd", "Alt-ArrowDown")).toBe("a\n\nd\n\n|b\n\nc|");
  });
  it("pass a list or code in one step, and never glue blocks together", () => {
    expect(write("- a\n- b\n\nte|xt", "Alt-ArrowUp")).toBe("te|xt\n\n- a\n- b");
    expect(write("# T\nte|xt", "Alt-ArrowUp")).toBe("te|xt\n\n# T");
    expect(write("```\na\n\nb\n```\n\nte|xt", "Alt-ArrowUp")).toBe("te|xt\n\n```\na\n\nb\n```");
  });
  it("keep empty lines where they are", () => {
    expect(write("a\n\n\n\nb|", "Alt-ArrowUp")).toBe("b|\n\n\n\na");
  });
  it("move a list item with what's in it", () => {
    expect(write("- a\n- b|\n  - c\n- d", "Alt-ArrowUp")).toBe("- b|\n  - c\n- a\n- d");
    expect(write("- a\n- b|\n  - c\n- d", "Alt-ArrowDown")).toBe("- a\n- d\n- b|\n  - c");
    expect(write("- a|\n- b", "Alt-ArrowUp")).toBe("- a|\n- b");
  });
  it("keep numbers in order", () => {
    expect(write("1. a\n2. b|\n3. c", "Alt-ArrowUp")).toBe("1. b|\n2. a\n3. c");
    expect(write("9. a\n   - x\n10. b|", "Alt-ArrowUp")).toBe("9. b|\n10. a\n    - x");
  });
  it("move lines of code within their block", () => {
    expect(write("```\na\nb|\n```", "Alt-ArrowUp")).toBe("```\nb|\na\n```");
    expect(write("```\na|\nb\n```", "Alt-ArrowUp")).toBe("```\na|\nb\n```");
  });
  it("leave frontmatter at the top", () => {
    expect(write("---\na: b\n---\n\ntext|", "Alt-ArrowUp")).toBe("---\na: b\n---\n\ntext|");
  });
});

describe("the start of a heading", () => {
  it("Backspace makes it a paragraph, then joins it", () => {
    expect(write("a\n\n## |Title", "Backspace")).toBe("a\n\n|Title");
    expect(write("a\n\n## |Title", "Backspace", "Backspace")).toBe("a|Title");
  });
  it("Backspace still takes marks one by one before there's a title", () => {
    expect(write("## |", "Backspace")).toBe("##|");
  });
  it("Enter moves the heading down", () => {
    expect(write("a\n\n# |Title", "Enter")).toBe("a\n\n\n\n# |Title");
    expect(write("# Ti|tle", "Enter")).toBe("# Ti\n\n|tle");
  });
});

describe("joining onto other blocks", () => {
  it("goes on from headings, lists and quotes", () => {
    expect(write("# T\n\n|x", "Backspace")).toBe("# T|x");
    expect(write("- a\n\n|x", "Backspace")).toBe("- a|x");
    expect(write("a|\n\n# T", "Delete")).toBe("a|T");
  });
  it("removes a rule, and leaves tables and code alone", () => {
    expect(write("a\n\n---\n\n|x", "Backspace")).toBe("a\n\n|x");
    expect(write("```\na\n```\n\n|x", "Backspace")).toBe("```\na\n```\n\n|x");
  });
});
