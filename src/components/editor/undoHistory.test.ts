import { ChangeSet, EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, historyKeymap, redo, undo } from "@codemirror/commands";
import { collab, receiveUpdates } from "@codemirror/collab";
import { describe, expect, it } from "vitest";

/** The editor's history setup (MarkdownEditor) without a DOM: commands only
 *  read `state` and call `dispatch`. */
function editor(doc = "") {
  const ed = {
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [collab({ clientID: "me" }), history()],
    }),
    dispatch(spec: TransactionSpec | Transaction) {
      ed.state = spec instanceof Transaction ? spec.state : ed.state.update(spec).state;
    },
    /** One keystroke at the caret, `at` ms into the session. */
    type(text: string, at: number) {
      const head = ed.state.selection.main.head;
      ed.dispatch({
        changes: { from: head, insert: text },
        selection: EditorSelection.cursor(head + text.length),
        userEvent: "input.type",
        annotations: Transaction.time.of(at),
      });
    },
    typeAll(text: string, start: number, gap: number) {
      [...text].forEach((ch, i) => ed.type(ch, start + i * gap));
    },
    undo: () => undo(ed),
    redo: () => redo(ed),
    text: () => ed.state.doc.toString(),
  };
  return ed;
}

describe("undo history", () => {
  it("undoes a run of typing without a half-second pause as one step", () => {
    const ed = editor();
    ed.typeAll("Hello world", 0, 150);
    ed.typeAll(" again", 1500 + 600, 150);
    ed.undo();
    expect(ed.text()).toBe("Hello world");
    ed.undo();
    expect(ed.text()).toBe("");
    ed.redo();
    expect(ed.text()).toBe("Hello world");
    ed.redo();
    expect(ed.text()).toBe("Hello world again");
  });

  it("starts a new step when the caret moved in between", () => {
    const ed = editor("ab");
    ed.type("X", 0);
    ed.dispatch({ selection: EditorSelection.cursor(0), userEvent: "select.pointer" });
    ed.type("Y", 100);
    ed.undo();
    expect(ed.text()).toBe("abX");
  });

  it("leaves changes from elsewhere out of the history, and keeps earlier edits undoable", () => {
    const ed = editor("mine\n\nfooter");
    ed.dispatch({ selection: EditorSelection.cursor(4) });
    ed.type("!", 0);
    // Another window, or the file changing on disk, as the document server
    // passes it on (lib/documents.ts): based on the text before the "!".
    const elsewhere = ChangeSet.of({ from: 12, insert: " from elsewhere" }, 12);
    ed.dispatch(receiveUpdates(ed.state, [{ changes: elsewhere, clientID: "disk" }]));
    ed.undo();
    expect(ed.text()).toBe("mine\n\nfooter from elsewhere");
    expect(ed.undo()).toBe(false);
  });

  it("binds Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y on Linux", () => {
    const linux = historyKeymap.flatMap((b) => [b.key, b.linux]).filter(Boolean);
    expect(linux).toEqual(expect.arrayContaining(["Mod-z", "Ctrl-Shift-z", "Mod-y"]));
    const mac = historyKeymap.map((b) => b.mac).filter(Boolean);
    expect(mac).toContain("Mod-Shift-z");
  });
});
