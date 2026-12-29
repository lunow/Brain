import { textStart } from "./hiddenMarks";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { type Command, type KeyBinding } from "@codemirror/view";
import { insertNewlineAndIndent } from "@codemirror/commands";

/**
 * Real paragraphs on top of plain markdown.
 *
 * The file keeps the standard `paragraph\n\nparagraph` shape, but the editor
 * never presents the separating blank line as a line: livePreview.ts
 * collapses it into a bit of vertical space, and the pieces here keep the
 * caret and the keyboard from ever treating it as something to land on.
 * Any blank line beyond that one is an empty line kept on purpose, shown
 * and navigable like any other.
 *
 *   Enter        new paragraph  (inserts the "\n\n"); on an empty line, or
 *                at the start of a paragraph with nothing above it, one more
 *                empty line
 *   Shift-Enter  new line inside the paragraph (a markdown hard break, "\\\n")
 *   Backspace    at a paragraph's start, joins it onto the previous one; at a
 *                heading's, makes it a paragraph
 *   Delete       at a paragraph's end, pulls the next one up
 */

/** The top-level block a position sits in, or "Document" when it sits
 *  between blocks — which is exactly where a separating blank line is. */
export function topLevelBlockAt(state: EditorState, pos: number): string {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node.parent && node.parent.name !== "Document") node = node.parent;
  return node.name;
}

function isBlankText(text: string): boolean {
  return text.trim().length === 0;
}

/** An empty line that sits between top-level blocks (as opposed to inside
 *  fenced code, a table, a quote, …, where it is real content). */
export function isSeparatorBlank(state: EditorState, lineNumber: number): boolean {
  const line = state.doc.line(lineNumber);
  return isBlankText(line.text) && topLevelBlockAt(state, line.from) === "Document";
}

/** The one blank line livePreview.ts collapses into a paragraph gap: the
 *  first of a run between blocks, directly under text. The rest of the run,
 *  and blank lines at the top of the document, are real empty lines. */
export function isCollapsedSeparator(state: EditorState, lineNumber: number): boolean {
  return (
    lineNumber > 1 &&
    !isBlankText(state.doc.line(lineNumber - 1).text) &&
    isSeparatorBlank(state, lineNumber)
  );
}

/** Block type of a non-empty line, probed at its first visible character. */
function blockOfLine(state: EditorState, lineNumber: number): string {
  const line = state.doc.line(lineNumber);
  const indent = line.text.length - line.text.trimStart().length;
  return topLevelBlockAt(state, line.from + indent);
}

const isHeading = (block: string) => block.startsWith("ATXHeading");
/** Where a heading's title starts, after "## "; null for a line that isn't a
 *  heading or doesn't have a title yet. The marks hang in the margin, so to
 *  the writer that's the start of the line. */
function titleStart(state: EditorState, lineNumber: number): number | null {
  const line = state.doc.line(lineNumber);
  const marks = /^\s*#{1,6}[ \t]+(?=[^#\s])/.exec(line.text);
  return marks && isHeading(blockOfLine(state, lineNumber)) ? line.from + marks[0].length : null;
}

const isProse = (block: string) => block === "Paragraph" || isHeading(block);

/** Enter: start a new paragraph rather than a new source line. Anything that
 *  isn't plain prose (lists, quotes, code, tables, frontmatter) keeps the
 *  default newline behavior. */
const newParagraph: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;

  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head);
    if (isBlankText(line.text)) {
      if (topLevelBlockAt(state, line.from) !== "Document") return false;
    } else if (!isProse(blockOfLine(state, line.number))) {
      return false;
    }
  }

  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.head);
      if (isBlankText(line.text)) {
        // Already on an empty line: directly under text this completes the
        // separator, anywhere else it adds one more empty line.
        return {
          changes: { from: line.from, insert: "\n" },
          range: EditorSelection.cursor(line.from + 1),
        };
      }
      const aboveIsBlank = line.number === 1 || isBlankText(state.doc.line(line.number - 1).text);
      const title = titleStart(state, line.number);
      if (range.empty && title !== null && range.head <= title) {
        // Before a title: the heading moves down whole, marks and all.
        const insert = aboveIsBlank ? "\n" : "\n\n";
        return {
          changes: { from: line.from, insert },
          range: EditorSelection.cursor(range.head + insert.length),
        };
      }
      if (range.empty && range.head === line.from && aboveIsBlank) {
        // At the start of a paragraph that already has its separator (or
        // the document's top) above it: push it down by one empty line,
        // rather than a separator's worth that would show as two.
        return {
          changes: { from: line.from, insert: "\n" },
          range: EditorSelection.cursor(line.from + 1),
        };
      }
      return {
        changes: { from: range.from, to: range.to, insert: "\n\n" },
        range: EditorSelection.cursor(range.from + 2),
      };
    }),
    { scrollIntoView: true, userEvent: "input" },
  );
  return true;
};

/** Shift-Enter: a line break that stays inside the paragraph. A bare "\n"
 *  would be folded into a space by every markdown renderer, so this writes a
 *  backslash hard break (livePreview.ts hides the backslash). */
const softLineBreak: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  const inParagraph = state.selection.ranges.every((range) => {
    const line = state.doc.lineAt(range.head);
    return !isBlankText(line.text) && blockOfLine(state, line.number) === "Paragraph";
  });
  if (!inParagraph) return insertNewlineAndIndent(view);

  view.dispatch(
    state.changeByRange((range) => ({
      changes: { from: range.from, to: range.to, insert: "\\\n" },
      range: EditorSelection.cursor(range.from + 2),
    })),
    { scrollIntoView: true, userEvent: "input" },
  );
  return true;
};

/** Backspace before a heading's title makes it a paragraph. Deleting just the
 *  space would leave "##Title", marks showing. The level can still be changed
 *  by itself, with the caret in the marks. */
const removeHeadingMarks: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  if (titleStart(state, line.number) !== sel.head) return false;
  view.dispatch({ changes: { from: line.from, to: sel.head }, scrollIntoView: true, userEvent: "delete.backward" });
  return true;
};

/** Backspace at the very start of a paragraph removes the whole separator,
 *  not just one of its two newlines (which would strand the caret on the
 *  collapsed blank line). Also what undoes an Enter that made an empty
 *  paragraph. */
const joinWithPrevious: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.from || line.number < 3) return false;
  if (!isSeparatorBlank(state, line.number - 1)) return false;
  const before = state.doc.line(line.number - 2);
  if (isBlankText(before.text)) return false;

  const above = blockOfLine(state, before.number);
  const empty = isBlankText(line.text);
  if (!empty && blockOfLine(state, line.number) !== "Paragraph") return false;
  if (above === "HorizontalRule") {
    // Nothing in a rule to join onto: it's what gets deleted.
    view.dispatch({ changes: { from: before.from, to: line.from }, scrollIntoView: true, userEvent: "delete.backward" });
    return true;
  }
  // Text can't be joined onto a table or code, and right below a table it
  // would become a row of it.
  if (above === "Table" || (!empty && !JOINABLE.test(above))) return true;

  view.dispatch({
    changes: { from: before.to, to: line.from },
    selection: EditorSelection.cursor(before.to),
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
};

/** Blocks that end in text a paragraph can go on from. */
const JOINABLE = /^(Paragraph|ATXHeading\d|BulletList|OrderedList|Blockquote)$/;

/** Delete at the end of a paragraph: the mirror of joinWithPrevious. */
const joinWithNext: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.to || line.number + 2 > state.doc.lines || isBlankText(line.text)) return false;
  if (!isSeparatorBlank(state, line.number + 1)) return false;
  const after = state.doc.line(line.number + 2);
  if (isBlankText(after.text)) return false;
  if (!JOINABLE.test(blockOfLine(state, line.number))) return false;
  const title = titleStart(state, after.number);
  if (title === null && blockOfLine(state, after.number) !== "Paragraph") return false;

  view.dispatch({
    changes: { from: line.to, to: title ?? after.from },
    scrollIntoView: true,
    userEvent: "delete.forward",
  });
  return true;
};

/** The line ends in a hard break's backslash: an odd run of trailing
 *  backslashes (an even one is escaped backslashes) in a paragraph. */
function endsInHardBreak(state: EditorState, lineNumber: number): boolean {
  const line = state.doc.line(lineNumber);
  const trailing = line.text.length - line.text.replace(/\\+$/, "").length;
  return trailing % 2 === 1 && topLevelBlockAt(state, line.to - 1) === "Paragraph";
}

/** Backspace at the start of a line opened with Shift-Enter removes the
 *  whole break, backslash included. Deleting only the newline would leave
 *  the backslash (hidden while it was a break, see livePreview.ts) behind as
 *  a visible stray character at the end of the line above. */
const removeHardBreakBackward: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.from || line.number < 2 || !endsInHardBreak(state, line.number - 1)) return false;
  const prev = state.doc.line(line.number - 1);
  view.dispatch({
    changes: { from: prev.to - 1, to: line.from },
    selection: EditorSelection.cursor(prev.to - 1),
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
};

/** Delete at the end of a line ending in a hard break: the mirror of
 *  removeHardBreakBackward. The caret can sit on either side of the hidden
 *  backslash, so both count as the line's end. */
const removeHardBreakForward: Command = (view) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.selection.ranges.length !== 1 || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  if (line.number >= state.doc.lines || !endsInHardBreak(state, line.number)) return false;
  if (sel.head !== line.to && sel.head !== line.to - 1) return false;
  view.dispatch({
    changes: { from: line.to - 1, to: line.to + 1 },
    selection: EditorSelection.cursor(line.to - 1),
    scrollIntoView: true,
    userEvent: "delete.forward",
  });
  return true;
};

export const paragraphKeyBindings: KeyBinding[] = [
  { key: "Enter", run: newParagraph },
  { key: "Shift-Enter", run: softLineBreak },
  { key: "Backspace", run: (view) => removeHardBreakBackward(view) || removeHeadingMarks(view) || joinWithPrevious(view) },
  { key: "Delete", run: (view) => removeHardBreakForward(view) || joinWithNext(view) },
];

/** The blank line under the caret's own empty line, with text right after it:
 *  drawn as the gap it's about to become (livePreview.ts). */
function isGapBelowCaret(state: EditorState, lineNumber: number, previousHead: number): boolean {
  const from = state.doc.lineAt(previousHead).number;
  return (
    from === lineNumber - 1 &&
    from > 2 &&
    lineNumber < state.doc.lines &&
    isBlankText(state.doc.line(from).text) &&
    isBlankText(state.doc.line(from - 1).text) &&
    !isBlankText(state.doc.line(lineNumber + 1).text) &&
    isSeparatorBlank(state, lineNumber)
  );
}

/**
 * Where a navigation-only selection change should put a caret that landed on
 * a collapsed separator line: the next paragraph when moving forward, the
 * end of the previous one when moving back. Null when `head` isn't on one.
 * Exported for tests.
 */
export function skipSeparator(state: EditorState, head: number, previousHead: number): number | null {
  const line = state.doc.lineAt(head);
  if (!isCollapsedSeparator(state, line.number) && !isGapBelowCaret(state, line.number, previousHead)) return null;

  const forward = head > previousHead;
  const scan = (step: 1 | -1): number | null => {
    // The nearest line that's shown: text, or an empty line kept on purpose.
    for (let n = line.number + step; n >= 1 && n <= state.doc.lines; n += step) {
      if (!isCollapsedSeparator(state, n)) {
        const candidate = state.doc.line(n);
        return step === 1 ? textStart(state, candidate.from) : candidate.to;
      }
    }
    return null;
  };
  return (forward ? scan(1) ?? scan(-1) : scan(-1) ?? scan(1));
}

/** Arrow keys and clicks step over the collapsed separator instead of
 *  parking an invisible caret on it. Only pure navigation is filtered: a
 *  typed Enter legitimately leaves the caret on a fresh, visible empty line.
 *  Of selections only those being extended by a key are: a triple click ends
 *  on the separator too, and taking that further would select the break. */
const keepCaretOffSeparators = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection) return tr;
  const before = tr.startState.selection.main;
  const byKey = tr.isUserEvent("select") && !tr.isUserEvent("select.pointer") && tr.selection.ranges.length === 1;
  let changed = false;
  const ranges = tr.selection.ranges.map((range) => {
    if (!range.empty && !(byKey && range.anchor === before.anchor)) return range;
    const target = skipSeparator(tr.state, range.head, before.head);
    if (target === null) return range;
    changed = true;
    return range.empty ? EditorSelection.cursor(target) : EditorSelection.range(range.anchor, target);
  });
  if (!changed) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});

/** Up and Down over a separator, staying in the same column. (The filter
 *  above only knows the line to go to, not where in it.) */
function acrossSeparator(forward: boolean, extend: boolean): Command {
  return (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    // Without Shift, a selection first collapses to its end.
    if (ranges.length !== 1 || (!extend && !main.empty)) return false;
    const onto = view.moveVertically(main, forward);
    const target = skipSeparator(state, onto.head, main.head);
    if (target === null) return false;
    const beyond = view.moveVertically(onto, forward);
    // Not on that line: it's drawn as a block, which a vertical move jumps.
    const sameLine = state.doc.lineAt(beyond.head).from === state.doc.lineAt(target).from;
    const head = sameLine ? beyond.head : target;
    const { goalColumn } = beyond;
    view.dispatch({
      selection: extend
        ? EditorSelection.range(main.anchor, head, goalColumn)
        : EditorSelection.cursor(head, beyond.assoc, undefined, goalColumn),
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };
}

export const separatorKeyBindings: KeyBinding[] = [
  { key: "ArrowUp", run: acrossSeparator(false, false), shift: acrossSeparator(false, true) },
  { key: "ArrowDown", run: acrossSeparator(true, false), shift: acrossSeparator(true, true) },
];

export const paragraphs: Extension = keepCaretOffSeparators;
