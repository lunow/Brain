import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { paragraphKeyBindings, paragraphs, skipSeparator } from "./paragraphs";

function stateOf(doc: string, cursor = doc.length): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), paragraphs],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** Run a key binding against a doc with `|` marking the caret. The vitest
 *  environment has no DOM, so a minimal stand-in for EditorView is enough:
 *  the commands only read `state` and call `dispatch`. */
function press(key: string, marked: string): { doc: string; caret: number } | null {
  const cursor = marked.indexOf("|");
  const view = {
    state: stateOf(marked.replace("|", ""), cursor),
    dispatch(...specs: TransactionSpec[]) {
      this.state = this.state.update(...specs).state;
    },
  };
  const binding = paragraphKeyBindings.find((b) => b.key === key)!;
  const handled = binding.run!(view as unknown as EditorView);
  return handled ? { doc: view.state.doc.toString(), caret: view.state.selection.main.head } : null;
}

describe("Enter", () => {
  it("starts a new paragraph", () => {
    expect(press("Enter", "one|")).toEqual({ doc: "one\n\n", caret: 5 });
  });
  it("splits a paragraph at the caret", () => {
    expect(press("Enter", "ab|cd")).toEqual({ doc: "ab\n\ncd", caret: 4 });
  });
  it("adds another empty line on an empty paragraph, as many as pressed", () => {
    expect(press("Enter", "one\n\n|")).toEqual({ doc: "one\n\n\n", caret: 6 });
    expect(press("Enter", "one\n\n\n|")).toEqual({ doc: "one\n\n\n\n", caret: 7 });
  });
  it("adds empty lines between paragraphs", () => {
    expect(press("Enter", "one\n\n|\ntwo")).toEqual({ doc: "one\n\n\n\ntwo", caret: 6 });
  });
  it("adds empty lines at the very beginning", () => {
    expect(press("Enter", "|one")).toEqual({ doc: "\none", caret: 1 });
    expect(press("Enter", "|\none")).toEqual({ doc: "\n\none", caret: 1 });
  });
  it("pushes a paragraph down by one line from its start", () => {
    expect(press("Enter", "one\n\n|two")).toEqual({ doc: "one\n\n\ntwo", caret: 6 });
  });
  it("leaves lists to the default handler", () => {
    expect(press("Enter", "- item|")).toBeNull();
  });
  it("leaves fenced code to the default handler", () => {
    expect(press("Enter", "```\ncode|\n```")).toBeNull();
  });
});

describe("Shift-Enter", () => {
  it("writes a hard break inside a paragraph", () => {
    expect(press("Shift-Enter", "ab|cd")).toEqual({ doc: "ab\\\ncd", caret: 4 });
  });
});

describe("Backspace / Delete", () => {
  it("removes the whole separator at a paragraph start", () => {
    expect(press("Backspace", "one\n\n|two")).toEqual({ doc: "onetwo", caret: 3 });
  });
  it("undoes Enter on an empty paragraph", () => {
    expect(press("Backspace", "one\n\n|")).toEqual({ doc: "one", caret: 3 });
  });
  it("is the default elsewhere", () => {
    expect(press("Backspace", "on|e")).toBeNull();
  });
  it("pulls the next paragraph up", () => {
    expect(press("Delete", "one|\n\ntwo")).toEqual({ doc: "onetwo", caret: 3 });
  });
});

describe("skipSeparator", () => {
  const doc = "one\n\ntwo";
  it("moves forward past the separator", () => {
    expect(skipSeparator(stateOf(doc), 4, 3)).toBe(5);
  });
  it("moves back past the separator", () => {
    expect(skipSeparator(stateOf(doc), 4, 5)).toBe(3);
  });
  it("lands on empty lines kept on purpose, skipping only the separator", () => {
    // "a\n\n\nb": line 2 is the separator, line 3 a real empty line.
    expect(skipSeparator(stateOf("a\n\n\nb"), 2, 1)).toBe(3);
    expect(skipSeparator(stateOf("a\n\n\nb"), 3, 2)).toBeNull();
    expect(skipSeparator(stateOf("\n\na"), 0, 1)).toBeNull();
  });
  it("ignores ordinary lines", () => {
    expect(skipSeparator(stateOf(doc), 1, 0)).toBeNull();
  });
});

describe("hard breaks", () => {
  it("Backspace on the empty line after Shift-Enter removes the backslash too", () => {
    expect(press("Backspace", "Hello\\\n|")).toEqual({ doc: "Hello", caret: 5 });
  });
  it("Backspace at the start of a broken line joins without leaving a backslash", () => {
    expect(press("Backspace", "Hello\\\n|world")).toEqual({ doc: "Helloworld", caret: 5 });
  });
  it("Delete at the end of a line before a break removes the whole break", () => {
    expect(press("Delete", "Hello\\|\nworld")).toEqual({ doc: "Helloworld", caret: 5 });
    expect(press("Delete", "Hello|\\\nworld")).toEqual({ doc: "Helloworld", caret: 5 });
  });
  it("leaves an escaped backslash to the default Backspace", () => {
    expect(press("Backspace", "Hello\\\\\n|world")).toBeNull();
  });
});
