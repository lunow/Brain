import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type ChangeSpec,
  type SelectionRange,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { type Command, EditorView, type KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { hiddenRuns, stepFrom, textStart } from "./hiddenMarks";

/**
 * Bold and italic as in a word processor, on top of markdown whose `**` and
 * `*` are never shown (livePreview.ts):
 *
 * - Cmd-B / Cmd-I with nothing selected switches the format for what's typed
 *   next. Nothing is written until there's a character to format: an empty
 *   `****` would show up as four asterisks, or as a horizontal rule.
 * - A space typed at the end of bold text goes *after* the closing marks,
 *   and the next letter takes both back inside. `**word **` isn't bold in
 *   markdown, so the marks would flash into view at every space.
 * - Backspace and Delete act on the text that's visible, never on half a
 *   mark, and removing the last character removes the marks with it.
 */

/** The format the next typed character gets. */
interface PendingFormat {
  /** Marks from the outside in, like ["**", "*"]. */
  marks: string[];
  /** The closing marks right before the spaces before the caret, to be moved
   *  behind the next character. Without it, the marks are new ones. */
  close: { from: number; to: number } | null;
  /** Text an input method is still composing; empty, at the caret, otherwise. */
  from: number;
  to: number;
}

const setPending = StateEffect.define<PendingFormat | null>();

export const pendingFormat = StateField.define<PendingFormat | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPending)) return e.value;
    if (!value) return value;
    if (!tr.docChanged) return tr.selection && !tr.selection.eq(tr.startState.selection) ? null : value;
    // Composed text grows the region; a change from another window moves it.
    // Any other edit means the writer went on to something else.
    const composing = tr.isUserEvent("input.type.compose");
    if (!composing && tr.annotation(Transaction.userEvent) !== undefined) return null;
    const mapped = {
      ...value,
      from: tr.changes.mapPos(value.from, composing ? -1 : 1),
      to: tr.changes.mapPos(value.to, 1),
      close: value.close && { from: tr.changes.mapPos(value.close.from, 1), to: tr.changes.mapPos(value.close.to, -1) },
    };
    return tr.state.selection.main.head === mapped.to ? mapped : null;
  },
});

const EMPHASIS = /^(Emphasis|StrongEmphasis|Strikethrough)$/;
const kind = (mark: string) => mark.replace(/_/g, "*");

/** The visible text of a formatted node, between its marks. */
function contentOf(node: SyntaxNode): { from: number; to: number } | null {
  const first = node.firstChild;
  if (!first) return null;
  const last = node.lastChild;
  return last && last.from >= first.to ? { from: first.to, to: last.from } : null;
}

/** The emphasis that ends at `pos`, when only its closing marks follow. */
function closingAt(state: EditorState, pos: number): { to: number; marks: string[] } | null {
  const marks: string[] = [];
  let end = pos;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (EMPHASIS.test(n.name) && contentOf(n)?.to === end) {
      marks.unshift(state.sliceDoc(end, n.to));
      end = n.to;
    } else if (n.to !== end) break;
  }
  return marks.length > 0 ? { to: end, marks } : null;
}

const fresh = (marks: string[], at: number): PendingFormat | null =>
  marks.length > 0 ? { marks, close: null, from: at, to: at } : null;

/** Puts `text` in place of the pending region, formatted. */
function writePending(state: EditorState, pending: PendingFormat, text: string): TransactionSpec {
  const { from, to, close, marks } = pending;
  if (close) {
    const closing = state.sliceDoc(close.from, close.to);
    return {
      changes: [
        { from: close.from, to: close.to },
        { from, to, insert: text + closing },
      ],
      selection: { anchor: from - closing.length + text.length },
      effects: setPending.of(null),
    };
  }
  const open = marks.join("");
  return {
    changes: { from, to, insert: open + text + [...marks].reverse().join("") },
    selection: { anchor: from + open.length + text.length },
    effects: setPending.of(null),
  };
}

/** What typing `text` at the caret should do instead of plainly inserting
 *  it, or null when plain is right. Exported for the tests. */
export function typeFormatted(state: EditorState, text: string): TransactionSpec | null {
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty || /[\r\n]/.test(text)) return null;
  const head = sel.head;
  const typed = { scrollIntoView: true, userEvent: "input.type" };
  const isSpace = /^\s+$/.test(text);

  const pending = state.field(pendingFormat, false);
  if (pending) {
    if (!isSpace) return { ...writePending(state, pending, state.sliceDoc(pending.from, pending.to) + text), ...typed };
    const at = head + text.length;
    return {
      changes: { from: head, insert: text },
      selection: { anchor: at },
      effects: setPending.of({ ...pending, from: at, to: at }),
      ...typed,
    };
  }

  const closing = isSpace ? closingAt(state, head) : null;
  if (!closing) return null;
  const at = closing.to + text.length;
  return {
    changes: { from: closing.to, insert: text },
    selection: { anchor: at },
    effects: setPending.of({ marks: closing.marks, close: { from: head, to: closing.to }, from: at, to: at }),
    ...typed,
  };
}

const formatTyping = EditorView.inputHandler.of((view, from, to, text) => {
  // Rewriting the text an input method is working on would break it off;
  // composed text is formatted once it's done (below).
  if (view.composing || view.compositionStarted) return false;
  const { head } = view.state.selection.main;
  if (from !== head || to !== head) return false;
  const spec = typeFormatted(view.state, text);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
});

const formatComposed = EditorView.domEventObservers({
  compositionend(_event, view) {
    // CodeMirror takes in the final text shortly after the event.
    setTimeout(() => {
      const pending = view.state.field(pendingFormat, false);
      if (!pending || pending.from === pending.to || view.composing) return;
      const text = view.state.sliceDoc(pending.from, pending.to);
      if (text.trim()) view.dispatch({ ...writePending(view.state, pending, text), userEvent: "input.type" });
    }, 80);
  },
});

/** What may be wrapped on a line: the text without its block markup or the
 *  spaces around it, which emphasis marks can't stand next to. */
function wrappableParts(state: EditorState, range: SelectionRange): { from: number; to: number }[] {
  const parts: { from: number; to: number }[] = [];
  for (let pos = range.from; pos <= range.to; ) {
    const line = state.doc.lineAt(pos);
    const markup = /^\s*(?:(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|>\s?|#{1,6}\s+)*/.exec(line.text)![0].length;
    let from = Math.max(range.from, line.from + markup);
    let to = Math.min(range.to, line.to);
    if (to === line.to && /(^|[^\\])\\(\\\\)*$/.test(line.text) && line.number < state.doc.lines) to--;
    while (from < to && /\s/.test(state.sliceDoc(from, from + 1))) from++;
    while (from < to && /\s/.test(state.sliceDoc(to - 1, to))) to--;
    if (from < to) parts.push({ from, to });
    pos = line.to + 1;
  }
  return parts;
}

function toggleRange(state: EditorState, range: SelectionRange, mark: string, nodeType: string) {
  const parts: { from: number; to: number; inner: SyntaxNode[]; covered: boolean }[] = [];
  for (const part of wrappableParts(state, range)) {
    // Take in formatting of the same kind the selection touches, so marks
    // never end up inside marks.
    const inner: SyntaxNode[] = [];
    syntaxTree(state).iterate({
      from: part.from,
      to: part.to,
      enter: (n) => {
        if (n.name === nodeType && n.from < part.to && n.to > part.from) inner.push(n.node);
      },
    });
    const covered = inner.some((n) => n.from <= part.from && n.to >= part.to);
    const from = Math.min(part.from, ...inner.map((n) => n.from));
    const to = Math.max(part.to, ...inner.map((n) => n.to));
    const last = parts[parts.length - 1];
    if (last && last.to > from) continue; // the same node, reached from two lines
    parts.push({ from, to, inner, covered });
  }
  if (parts.length === 0) return { range };

  const remove = parts.every((p) => p.covered);
  const changes: ChangeSpec[] = [];
  for (const p of parts) {
    if (!remove && p.covered) continue;
    for (const n of p.inner) {
      changes.push({ from: n.from, to: n.from + mark.length }, { from: n.to - mark.length, to: n.to });
    }
    if (!remove) changes.push({ from: p.from, insert: mark }, { from: p.to, insert: mark });
  }
  const set = state.changes(changes);
  const inside = parts.length === 1;
  const from = set.mapPos(inside ? Math.max(range.from, parts[0].from) : range.from, 1);
  const to = set.mapPos(inside ? Math.min(range.to, parts[0].to) : range.to, -1);
  return { changes: set, range: EditorSelection.range(from, Math.max(from, to)) };
}

/** Cmd-B with only a caret: see the top of the file. */
function toggleAtCaret(state: EditorState, mark: string, nodeType: string): TransactionSpec {
  const { head } = state.selection.main;
  const without = (marks: string[]) => marks.filter((m) => kind(m) !== mark);
  const pend = (marks: string[], at = head): TransactionSpec => ({
    selection: { anchor: at },
    effects: setPending.of(fresh(marks, at)),
  });

  const pending = state.field(pendingFormat, false);
  if (pending) {
    const rest = without(pending.marks);
    return pend(rest.length < pending.marks.length ? rest : [...pending.marks, mark]);
  }

  // At the end of bold text: the bold stops here.
  const closing = closingAt(state, head);
  if (closing) {
    const rest = without(closing.marks);
    if (rest.length < closing.marks.length) return pend(rest, closing.to);
  }

  // Right behind bold text: carry it on.
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1); n && n.to === head; n = n.parent) {
    if (n.name === nodeType) return { selection: { anchor: contentOf(n)?.to ?? head } };
  }

  // Within bold text: it all goes back to normal.
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(head, 1); n; n = n.parent) {
    if (n.name !== nodeType || n.from === head) continue;
    return {
      changes: [
        { from: n.from, to: n.from + mark.length },
        { from: n.to - mark.length, to: n.to },
      ],
    };
  }

  const word = state.wordAt(head);
  if (word && word.from < head && head < word.to) {
    return {
      changes: [
        { from: word.from, insert: mark },
        { from: word.to, insert: mark },
      ],
    };
  }
  return pend([mark]);
}

function makeToggleWrap(mark: string, nodeType: string): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    const { ranges, main } = state.selection;
    const spec =
      ranges.length === 1 && main.empty
        ? toggleAtCaret(state, mark, nodeType)
        : state.changeByRange((range) => toggleRange(state, range, mark, nodeType));
    view.dispatch(state.update(spec, { scrollIntoView: true, userEvent: "input" }));
    return true;
  };
}

/** Backspace and Delete next to hidden marks. Where the plain command does
 *  the right thing once the caret is past the marks, it only moves the caret
 *  there and leaves the key to the bindings after it. */
function makeDelete(dir: 1 | -1, byWord: boolean): Command {
  return (view) => {
    const { state } = view;
    const sel = state.selection.main;
    if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
    const { head } = sel;
    const event = { scrollIntoView: true, userEvent: dir < 0 ? "delete.backward" : "delete.forward" };

    // Taking back a space typed at the end of bold text: still in the bold.
    const pending = state.field(pendingFormat, false);
    if (pending?.close && dir < 0 && !byWord && pending.from === pending.to && head > pending.close.to) {
      const at = head - 1;
      const back = at === pending.close.to;
      view.dispatch({
        changes: { from: at, to: head },
        selection: { anchor: back ? pending.close.from : at },
        effects: setPending.of(back ? null : { ...pending, from: at, to: at }),
        ...event,
      });
      return true;
    }

    const runs = hiddenRuns(state, head);
    const at = runs.find((r) => (dir < 0 ? r.from < head && head <= r.to : r.from <= head && head < r.to));
    // A Shift-Enter break is removed whole by its own command.
    if (at && state.sliceDoc(at.from, at.to) === "\\") return false;
    // Quote marks and indentation belong to the block: that's for lists.ts.
    if (at && dir < 0 && head === textStart(state, head)) return false;
    const pos = at ? (dir < 0 ? at.from : at.to) : head;
    const reach = stepFrom(state, pos, dir, byWord);
    // A word's worth of deleting stops at marks, too.
    const target = runs.reduce(
      (t, r) => (dir < 0 ? (r.to <= pos && r.from < pos ? Math.max(t, r.to) : t) : r.from >= pos && r.to > pos ? Math.min(t, r.from) : t),
      reach,
    );
    const [from, to] = dir < 0 ? [target, pos] : [pos, target];

    if (from < to) {
      // Nothing left between the marks: they go as well.
      let emptied: SyntaxNode | null = null;
      for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, dir < 0 ? -1 : 1); n; n = n.parent) {
        const content = EMPHASIS.test(n.name) ? contentOf(n) : null;
        if (!content) continue;
        const gone: { from: number; to: number } = emptied ?? { from, to };
        const rest =
          state.sliceDoc(content.from, Math.max(content.from, gone.from)) +
          state.sliceDoc(Math.min(content.to, gone.to), content.to);
        if (rest.trim() !== "") break;
        emptied = n;
      }
      if (emptied) {
        view.dispatch({ changes: { from: emptied.from, to: emptied.to }, selection: { anchor: emptied.from }, ...event });
        return true;
      }

      // The text would end in a space, which marks can't follow: that space
      // goes behind them, as when it's typed.
      const closing = dir < 0 ? closingAt(state, pos) : null;
      const spaces = closing ? /\s+$/.exec(state.sliceDoc(state.doc.lineAt(from).from, from))?.[0] : undefined;
      if (closing && spaces) {
        const marks = state.sliceDoc(pos, closing.to);
        const start = from - spaces.length;
        const end = start + marks.length + spaces.length;
        view.dispatch({
          changes: { from: start, to: closing.to, insert: marks + spaces },
          selection: { anchor: end },
          effects: setPending.of({
            marks: closing.marks,
            close: { from: start, to: start + marks.length },
            from: end,
            to: end,
          }),
          ...event,
        });
        return true;
      }
    }

    if (target !== reach) {
      view.dispatch({ changes: { from, to }, selection: { anchor: from }, ...event });
      return true;
    }
    if (pos !== head) view.dispatch({ selection: { anchor: pos }, userEvent: event.userEvent });
    return false;
  };
}

const backspace = makeDelete(-1, false);
const deleteForward = makeDelete(1, false);

/** Merged into MarkdownEditor's own keymap.of(...) call so precedence
 *  against defaultKeymap is unambiguous (facet precedence between separate
 *  keymap.of extensions depends on extension ordering, which is easy to
 *  get wrong; a shared array sidesteps that). */
export const formattingKeyBindings: KeyBinding[] = [
  { key: "Mod-b", run: makeToggleWrap("**", "StrongEmphasis"), preventDefault: true },
  { key: "Mod-i", run: makeToggleWrap("*", "Emphasis"), preventDefault: true },
  { key: "Backspace", run: backspace, shift: backspace },
  { key: "Delete", run: deleteForward },
  { key: "Ctrl-Backspace", mac: "Alt-Backspace", run: makeDelete(-1, true) },
  { key: "Ctrl-Delete", mac: "Alt-Delete", run: makeDelete(1, true) },
];

export const formatting: Extension = [pendingFormat, formatTyping, formatComposed];
