import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { CodeBlockWidget } from "./codeBlockWidget";
import { FrontmatterWidget } from "./frontmatterWidget";
import { MermaidWidget } from "./mermaidWidget";
import { TableWidget } from "./tableWidget";
import { collectSmartTypographyDecorations, localeChanged } from "./smartTypographyIntegration";
import { collectPathLinkDecorations } from "./pathLink";
import { topLevelBlockAt } from "./paragraphs";
import { modClickLabel } from "@/lib/platform";
import { autolinkHref } from "@/lib/notePaths";
import { linkParts, isLinkOpen } from "./links";

/**
 * WYSIWYG-style "live preview": the document stays plain-text markdown at
 * all times (this is a pure view-layer decoration pass over the Lezer
 * syntax tree CM6 already builds, never mutating the buffer). Raw inline
 * delimiters (`**`, `#`, link brackets, ...) are always hidden in favor of
 * styled content — including on the line the cursor is on — so moving the
 * cursor in and out of formatted text never reflows the line. The hidden
 * marks are real (zero-width) document ranges, so clicking into formatted
 * text still places the cursor in the real text between them, and typing
 * markdown syntax by hand still works: as soon as a construct parses (e.g.
 * the closing `**`), its marks collapse immediately rather than waiting for
 * the cursor to leave the line. Heading marks are the exception: they hang
 * in the left margin (HangingMarkWidget), visible while being typed and
 * while the caret is on the heading, so showing them never moves the text.
 * Links are the other one: with the caret inside, `[text](address)` shows in
 * full, as the only place to see and change the address (links.ts). Toggling formatting on a selection (bold,
 * italic) is expected to go through the Mod-b/Mod-i commands in
 * MarkdownEditor.tsx rather than requiring the marks to be manually typed
 * or deleted while hidden.
 *
 * Fenced code blocks and tables are a different story: editing their
 * contents needs the raw source visible, so those still gate on
 * isLineRangeActive and swap between a rendered widget and raw text.
 *
 * This must be a StateField rather than a ViewPlugin: fenced code blocks
 * and horizontal rules render as block-level widgets, and CM6 requires
 * block decorations to come from a StateField (RangeError otherwise).
 * That means decorations cover the whole document rather than just the
 * viewport. They're built once in full, and after that each transaction
 * rebuilds only the blocks it touched (see dirtyRegions): rebuilding the
 * whole document on every keystroke cost ~35ms in an 80 KB file.
 */

class HrWidget extends WidgetType {
  toDOM() {
    const hr = document.createElement("hr");
    hr.className = "cm-mkHr";
    return hr;
  }
  eq() {
    return true;
  }
}

/**
 * Heading marks ("## ") drawn in the left margin instead of in the line, so
 * the heading text starts at the same left edge as body text whether the
 * marks are shown or not: typing "# " and then the title never shifts it.
 * The widget replaces the marks' real document range, so the caret before
 * or after them both sit at the line's left edge.
 */
class HangingMarkWidget extends WidgetType {
  constructor(
    readonly text: string,
    /** Part of a heading with text, which already carries the styling. */
    readonly settled: boolean,
  ) {
    super();
  }
  get className() {
    if (this.settled) return "cm-mkHangingMark cm-mkHangingMarkSettled";
    // No space after the marks yet: drawn without the gap, so that shows.
    return /\s$/.test(this.text) ? "cm-mkHangingMark" : "cm-mkHangingMark cm-mkHangingMarkNoSpace";
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.className;
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text.trimEnd();
    return span;
  }
  eq(other: HangingMarkWidget) {
    return other.text === this.text && other.settled === this.settled;
  }
  ignoreEvent() {
    return false;
  }
}

/** A heading line that holds nothing but its marks and spaces ("#", "## ",
 *  "# #"): the writer is still typing it and hasn't written a title yet. */
function isEmptyHeading(source: string): boolean {
  return /^[#\s]*$/.test(source);
}

const HEADING_CLASS: Record<string, string> = {
  ATXHeading1: "cm-mkH1",
  ATXHeading2: "cm-mkH2",
  ATXHeading3: "cm-mkH3",
  ATXHeading4: "cm-mkH4",
  ATXHeading5: "cm-mkH5",
  ATXHeading6: "cm-mkH6",
};

/** Companion to HEADING_CLASS, applied to the heading's whole LINE rather
 *  than to the heading text. HEADING_CLASS lands on an inline span, which
 *  can't carry vertical space — a block-level line decoration can, and
 *  that's what gives a heading more room above it than below (see the
 *  .cm-mkHeadingLine rules in editor.css). */
const HEADING_LINE_CLASS: Record<string, string> = {
  ATXHeading1: "cm-mkHeadingLine cm-mkHeadingLine1",
  ATXHeading2: "cm-mkHeadingLine cm-mkHeadingLine2",
  ATXHeading3: "cm-mkHeadingLine cm-mkHeadingLine3",
  ATXHeading4: "cm-mkHeadingLine cm-mkHeadingLine4",
  ATXHeading5: "cm-mkHeadingLine cm-mkHeadingLine5",
  ATXHeading6: "cm-mkHeadingLine cm-mkHeadingLine6",
};

function isLineRangeActive(state: EditorState, from: number, to: number): boolean {
  const lineFrom = state.doc.lineAt(from).from;
  const lineTo = state.doc.lineAt(to).to;
  for (const range of state.selection.ranges) {
    if (range.from <= lineTo && range.to >= lineFrom) return true;
  }
  return false;
}

interface PendingDecoration {
  from: number;
  to: number;
  deco: Decoration;
  /** Line decorations must be emitted before any other decoration starting
   *  at the same offset, or RangeSetBuilder rejects the set as unsorted. */
  isLine?: boolean;
}


interface BlankLineRun {
  /** Line numbers of the first and last blank line of the run, inclusive. */
  from: number;
  to: number;
  /** The run is followed by more of the same train of thought, and gets the
   *  tighter gap (see gapIsTight). */
  leadsOn: boolean;
}

/** Whether the block starting at `line` belongs with the text above it: a
 *  paragraph, or the list or quote it introduces. Those are also what a new
 *  paragraph can turn into as it's typed ("- ", "> "), so the line doesn't
 *  jump when it does. A "#" is no heading until it has a title. */
function gapIsTight(state: EditorState, line: number): boolean {
  const { from, to, text } = state.doc.line(line);
  const block = topLevelBlockAt(state, from + text.length - text.trimStart().length);
  if (block in HEADING_CLASS) return isEmptyHeading(state.sliceDoc(from, to));
  return /^(Paragraph|BulletList|OrderedList|Blockquote)$/.test(block);
}

/**
 * Paragraph spacing: the one blank line that separates two blocks is never
 * shown as a line. It collapses to nothing and becomes a gap of
 * paragraph-sized space instead (caret handling for it lives in
 * paragraphs.ts). Paragraphs, lists and quotes read as one block of thought
 * and get the tighter gap; the last of them before something else (a heading,
 * code, the end of the document) gets more room to close the group off.
 *
 * Every further blank line is an empty line the writer put there on purpose
 * — Enter on an empty line adds one — and is shown as a real, full-height
 * line the caret can sit on. So are blank lines at the very top of the
 * document, which separate nothing. When the caret sits on the separator
 * itself (an empty line just opened under text), it stays a full line so
 * there is somewhere to see the caret, and the line after it takes over as
 * the separator. Only blank lines between top-level blocks are touched; a
 * blank line inside fenced code, frontmatter, a table or a quote is real
 * content and left alone.
 *
 * Runs of blank lines are handled as a unit. Looking ahead from every blank
 * line individually made this quadratic in the length of a run: 2000
 * consecutive blank lines (hold Enter, or padding at the end of a pasted
 * file) cost ~164ms per rebuild, and this rebuilds on every keystroke and
 * every cursor move. Skipping the loop past each run makes it linear, and
 * resolving the block type once per run rather than once per line drops the
 * tree lookups from one-per-blank-line to one-per-gap. A run cannot
 * straddle a block boundary — the delimiter that would end a block is
 * itself a non-blank line — so one lookup describes the whole run.
 */
function collectBlankLineRuns(state: EditorState, from: number, to: number): BlankLineRun[] {
  const runs: BlankLineRun[] = [];
  const lineCount = state.doc.lines;
  const isBlank = (n: number) => state.doc.line(n).text.trim().length === 0;
  const last = state.doc.lineAt(to).number;

  // A run is reported by the region holding its first line; regions start
  // where a block ends, so a run never starts before the region's first line.
  for (let i = state.doc.lineAt(from).number; i <= last; i++) {
    if (!isBlank(i)) continue;

    // Extent of this run of blank lines, and the block it sits in, found once.
    let next = i + 1;
    while (next <= lineCount && isBlank(next)) next++;

    if (topLevelBlockAt(state, state.doc.line(i).from) === "Document") {
      runs.push({
        from: i,
        to: next - 1,
        leadsOn: next <= lineCount && gapIsTight(state, next),
      });
    }

    i = next - 1; // the loop's own i++ lands on `next`
  }

  return runs;
}

function collectBlankLineDecorations(state: EditorState, from: number, to: number): PendingDecoration[] {
  const out: PendingDecoration[] = [];
  const hasCaret = (n: number) => {
    const line = state.doc.line(n);
    return state.selection.ranges.some((r) => r.empty && r.head >= line.from && r.head <= line.to);
  };

  const gap = (n: number, tight: boolean) => {
    const at = state.doc.line(n).from;
    const deco = Decoration.line({ class: "cm-mkBlank " + (tight ? "cm-mkGapTight" : "cm-mkGapLoose") });
    out.push({ from: at, to: at, isLine: true, deco });
  };

  for (const run of collectBlankLineRuns(state, from, to)) {
    // Enter between two paragraphs: the caret's empty line, one more blank
    // line, then text. The first letter makes that blank line a separator,
    // so it's drawn as one already; the text below would jump up otherwise.
    const last = run.to;
    const opened = last > run.from && last < state.doc.lines && hasCaret(last - 1);
    if (opened && last - 1 !== run.from) gap(last, run.leadsOn);
    if (opened && run.from === 1 && last === 2) gap(last, run.leadsOn);
    // Blank lines at the top of the document separate nothing.
    if (run.from === 1) continue;
    const separator = hasCaret(run.from) ? run.from + 1 : run.from;
    if (separator > run.to) continue;
    // Anything after the separator in the run — the caret's empty line or
    // empty lines kept on purpose — is a paragraph to come, so the gap above
    // it is the tight one; sizing it by what follows the whole run would
    // make it loose until the first keystroke and then snap tight.
    gap(separator, separator < run.to || run.leadsOn);
  }

  return out;
}

/**
 * Shift-Enter's backslash while the new line is still empty. Markdown only
 * calls "\\\n" a hard break when text follows on the next line, so until the
 * first keystroke the parser sees a stray backslash at the paragraph's end,
 * and the HardBreak rule in buildDecorations never hides it: it would show up
 * on Shift-Enter, vanish on the first character and come back on deleting it.
 * The caret sitting on that empty line is the break in progress, so hide it
 * there too. Once the caret leaves an empty line it really is a stray
 * backslash in the file, and stays visible.
 */
function collectPendingHardBreaks(state: EditorState): PendingDecoration[] {
  const out: PendingDecoration[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    if (!range.empty) continue;
    const line = state.doc.lineAt(range.head);
    if (line.number === 1 || line.text.trim().length > 0) continue;
    const prev = state.doc.line(line.number - 1);
    // An odd run of trailing backslashes: the last one isn't itself escaped.
    const trailing = prev.text.length - prev.text.replace(/\\+$/, "").length;
    if (trailing % 2 === 0 || seen.has(prev.to)) continue;
    if (topLevelBlockAt(state, prev.to - 1) !== "Paragraph") continue;
    seen.add(prev.to);
    out.push({ from: prev.to - 1, to: prev.to, deco: Decoration.replace({}) });
  }
  return out;
}

/** Everything the live preview draws within [from, to]: exactly the
 *  decorations a whole-document pass would produce there (see inRegion). Regions are cut at top-level block
 *  boundaries (see dirtyRegions), so nothing is lost at the edges. */
function decorationsIn(state: EditorState, from: number, to: number): PendingDecoration[] {
  const pending: PendingDecoration[] = [];
  // Ranges smart typography (applied in a separate pass below) must never
  // touch: code, frontmatter, and link targets aren't prose.
  const smartTextExcluded: { from: number; to: number }[] = [];

  const hideMark = (node: { from: number; to: number }) => {
    pending.push({ from: node.from, to: node.to, deco: Decoration.replace({}) });
  };

  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const type = node.type.name;

      if (type === "Frontmatter") {
        smartTextExcluded.push({ from: node.from, to: node.to });
        if (!isLineRangeActive(state, node.from, node.to)) {
          const source = state.doc.sliceString(node.from, node.to);
          pending.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new FrontmatterWidget(source), block: true }),
          });
          return false;
        }
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkFrontmatter" }) });
        return;
      }

      if (type === "FencedCode") {
        smartTextExcluded.push({ from: node.from, to: node.to });
        if (!isLineRangeActive(state, node.from, node.to)) {
          const syntaxNode = node.node;
          const infoNode = syntaxNode.getChild("CodeInfo");
          const lang = infoNode ? state.doc.sliceString(infoNode.from, infoNode.to).trim() : "";
          const codeNodes = syntaxNode.getChildren("CodeText");
          const code = codeNodes.map((n) => state.doc.sliceString(n.from, n.to)).join("\n");

          const widget = lang.toLowerCase() === "mermaid" ? new MermaidWidget(code) : new CodeBlockWidget(code, lang);

          pending.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget, block: true }),
          });
          return false;
        }
        return;
      }

      if (type === "CodeText" || type === "CodeInfo" || type === "CodeMark") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkCodeText" }) });
        return;
      }

      if (type === "Table") {
        // Unlike every other construct here, this widget is never gated by
        // isLineRangeActive: it has its own click-to-edit cells (see
        // tableWidget.ts) rather than falling back to raw source text when
        // the selection is nearby. Entering a cell's edit mode moves the
        // browser's real DOM selection into the widget, which CM6 syncs
        // back as a state.selection change — if the widget were gated the
        // same way headings/bold are, that selection move would itself
        // trigger a rebuild that tears the widget (and the cell being
        // edited) down into raw text. Keeping the widget unconditional
        // means eq() (same source => same widget) keeps that DOM node,
        // and the cell's focus/caret, untouched across such rebuilds.
        smartTextExcluded.push({ from: node.from, to: node.to });
        const source = state.doc.sliceString(node.from, node.to);
        pending.push({
          from: node.from,
          to: node.to,
          deco: Decoration.replace({ widget: new TableWidget(source), block: true }),
        });
        return false;
      }

      if (type in HEADING_CLASS) {
        const line = state.doc.lineAt(node.from);
        if (isEmptyHeading(state.doc.sliceString(node.from, line.to))) {
          // Only marks so far ("#", "## "): not yet a heading to the writer,
          // so no heading styling. The marks stay visible, hung in the left
          // margin, so the caret already sits where the title will start.
          pending.push({
            from: node.from,
            to: line.to,
            deco: Decoration.replace({ widget: new HangingMarkWidget(state.doc.sliceString(node.from, line.to), false) }),
          });
          return false;
        }
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: HEADING_CLASS[type] }) });
        // Zero-length, at the line's start: CM6 requires a line decoration
        // to sit exactly there. isLine marks it for the sort below, which
        // has to emit it ahead of any mark/replace starting at the same
        // offset (the hidden "## " does).
        const lineStart = state.doc.lineAt(node.from).from;
        pending.push({
          from: lineStart,
          to: lineStart,
          isLine: true,
          deco: Decoration.line({ class: HEADING_LINE_CLASS[type] }),
        });
        return;
      }

      if (type === "HeaderMark") {
        let end = node.to;
        if (state.doc.sliceString(end, end + 1) === " ") end += 1;
        const line = state.doc.lineAt(node.from);
        // The opening marks hang in the left margin, out of the text's flow,
        // shown faintly while the caret is on the line (to see and change the
        // level) and hidden otherwise. Either way the title never moves.
        const opening = state.doc.sliceString(line.from, node.from).trim() === "";
        if (opening && isLineRangeActive(state, line.from, line.to)) {
          const text = state.doc.sliceString(node.from, end);
          pending.push({ from: node.from, to: end, deco: Decoration.replace({ widget: new HangingMarkWidget(text, true) }) });
        } else {
          pending.push({ from: node.from, to: end, deco: Decoration.replace({}) });
        }
        return;
      }

      if (type === "EmphasisMark" || type === "CodeMark" || type === "StrikethroughMark") {
        hideMark(node);
        return;
      }

      if (type === "Emphasis") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkEm" }) });
        return;
      }
      if (type === "StrongEmphasis") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkStrong" }) });
        return;
      }
      if (type === "Strikethrough") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkStrike" }) });
        return;
      }
      if (type === "InlineCode") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkInlineCode" }) });
        smartTextExcluded.push({ from: node.from, to: node.to });
        return;
      }

      if (type === "Blockquote") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkQuote" }) });
        return;
      }
      if (type === "QuoteMark") {
        // Always visible: it's the only visual cue a line is quoted, unlike
        // bold/italic markers which have an alternative styled rendering.
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkQuoteMark" }) });
        return;
      }

      if (type === "ListMark") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkListMark" }) });
        return;
      }
      if (type === "TaskMarker") {
        pending.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: "cm-mkTask" }) });
        return;
      }

      if (type === "URL") {
        smartTextExcluded.push({ from: node.from, to: node.to });
        // The address in `[text](address)` is handled with its link (below). A
        // URL anywhere else — a bare email or web address (GFM autolinks), or
        // the inside of `<…>` — IS the text: hiding it made an email vanish as
        // it was typed. Render it as a link to itself instead.
        const parent = node.node.parent?.name;
        if (parent === "Link" || parent === "Image") return;
        const href = autolinkHref(state.doc.sliceString(node.from, node.to));
        pending.push({
          from: node.from,
          to: node.to,
          deco: Decoration.mark({ class: "cm-mkLink", attributes: { "data-href": href, title: `${modClickLabel} to open` } }),
        });
        return;
      }
      if (type === "LinkMark") {
        const parent = node.node.parent?.name;
        if (parent !== "Link" && parent !== "Image") hideMark(node);
        return;
      }
      if (type === "Link" || type === "Image") {
        const link = linkParts(state, node.node);
        // `[text]` on its own is just that, unless the rest is yet to come.
        if (!link) return;
        const { text, href } = link;
        const attributes = href ? { "data-href": href, title: `${modClickLabel} to open` } : undefined;
        if (type === "Link" && text.from < text.to) {
          pending.push({ from: text.from, to: text.to, deco: Decoration.mark({ class: "cm-mkLink", attributes }) });
        }
        const open = isLinkOpen(state, link);
        for (const part of [
          { from: link.from, to: text.from },
          { from: text.to, to: link.to },
        ]) {
          smartTextExcluded.push(part);
          const deco = open ? Decoration.mark({ class: "cm-mkLinkSyntax", attributes }) : Decoration.replace({ link: true });
          pending.push({ ...part, deco });
        }
        return;
      }

      if (type === "HardBreak") {
        // Shift-Enter writes "\\\n"; the backslash is syntax, not text.
        if (state.doc.sliceString(node.from, node.from + 1) === "\\") {
          pending.push({ from: node.from, to: node.from + 1, deco: Decoration.replace({}) });
        }
        return;
      }

      if (type === "HorizontalRule") {
        // Unlike fenced code/tables, there's no raw source worth exposing here
        // (it's always exactly "---"/"***"/"___") — so unlike those, this isn't
        // gated on isLineRangeActive. The widget's margin makes it much taller
        // than a plain text line, so swapping it in/out as the cursor crosses
        // the line would jump the layout underneath the selection.
        pending.push({
          from: node.from,
          to: node.to,
          deco: Decoration.replace({ widget: new HrWidget(), block: false }),
        });
        return;
      }
    },
  });

  pending.push(...collectPendingHardBreaks(state));

  // Defensive: also exclude every range the main pass already replaced
  // (hidden markdown marks, widgets), so a smart-typography match can
  // never overlap them — CM6 throws on overlapping replace decorations.
  for (const p of pending) {
    if (p.from !== p.to) smartTextExcluded.push({ from: p.from, to: p.to });
  }
  const pathLinks = collectPathLinkDecorations(state, smartTextExcluded, from, to);
  smartTextExcluded.push(...pathLinks.map((p) => ({ from: p.from, to: p.to })));
  pending.push(...pathLinks);
  pending.push(...collectSmartTypographyDecorations(state, smartTextExcluded, from, to));
  pending.push(...collectBlankLineDecorations(state, from, to));

  const len = state.doc.length;
  return pending.filter((p) => inRegion(p.from, p.to, from, to, len));
}

/** Whether a decoration belongs to the region [from, to]. A point exactly at
 *  `to` is the next block's (a region ends where the next block starts, and
 *  that block's line decorations sit right there), unless the region runs to
 *  the end of the document. */
function inRegion(f: number, t: number, from: number, to: number, len: number): boolean {
  return f >= from && t <= to && !(f === to && t === to && to < len);
}

/* Sorted by CodeMirror itself (Decoration.set's `sort`), which knows every
   decoration kind's side at a shared position. A hand-written order (line
   decorations first, then by end) threw on some documents: a widget and a
   replace starting at the same offset can need the other order. */
/** Exported for the tests, which check the incremental result against it. */
export function buildDecorations(state: EditorState): DecorationSet {
  return Decoration.set(
    decorationsIn(state, 0, state.doc.length).map((p) => p.deco.range(p.from, p.to)),
    true,
  );
}

interface Block {
  from: number;
  to: number;
  type: string;
}

/** The document's top-level blocks, in order. Cheap: one node per block,
 *  nothing inside them is visited. */
function topLevelBlocks(state: EditorState): Block[] {
  const tree = syntaxTree(state);
  const cached = blocksByTree.get(tree);
  if (cached) return cached;
  const out: Block[] = [];
  const cursor = tree.cursor();
  if (cursor.firstChild()) {
    do out.push({ from: cursor.from, to: cursor.to, type: cursor.name });
    while (cursor.nextSibling());
  }
  blocksByTree.set(tree, out);
  return out;
}

/** Each transaction's new tree is the next one's old tree: list it once. */
const blocksByTree = new WeakMap<object, Block[]>();

interface Region {
  from: number;
  to: number;
}

/**
 * The parts of the new document whose decorations may differ from the old
 * ones mapped through the change, as merged regions, or null when it's
 * simpler to rebuild everything.
 *
 * A top-level block's decorations depend only on its own text and parse,
 * plus whether a selection touches it. So a block is still right if the
 * old tree had the same block (same type and extent once mapped) that the
 * change didn't touch, and no selection entered or left it. Everything else
 * is dirty: what the change touched, the lines the old and new selections
 * are on (and the line above, where a pending hard break hides its
 * backslash), and every block that appeared, vanished or moved in the parse
 * — which also covers an edit that reparses far beyond itself, like opening
 * a fenced code block. Each dirty spot grows to the blank-line gaps on both
 * sides of its blocks, which hold the paragraph-spacing decorations that
 * depend on those blocks: from the end of the block before to the start of
 * the line the block after begins on.
 */
function dirtyRegions(tr: Transaction): Region[] | null {
  const { state, startState, changes } = tr;
  const spots: Region[] = [];

  const oldBlocks = topLevelBlocks(startState);
  const newBlocks = topLevelBlocks(state);

  // Walk both lists in step (each is in document order): an old block the
  // change didn't touch, mapped into the new document, either lines up with
  // an identical new block or is dirty, and so is every new block nothing
  // lines up with.
  let j = 0;
  for (const b of oldBlocks) {
    const touched = changes.touchesRange(b.from, b.to);
    const from = changes.mapPos(b.from, touched ? -1 : 1);
    const to = changes.mapPos(b.to, touched ? 1 : -1);
    while (j < newBlocks.length && newBlocks[j].from < from) spots.push(newBlocks[j++]);
    const n = newBlocks[j];
    if (!touched && n && n.from === from && n.to === to && n.type === b.type) j++;
    else spots.push({ from, to });
  }
  while (j < newBlocks.length) spots.push(newBlocks[j++]);

  changes.iterChangedRanges((_fa, _ta, fromB, toB) => spots.push({ from: fromB, to: toB }));

  if (tr.docChanged || !startState.selection.eq(state.selection)) {
    const lineSpot = (head: number, anchor: number) => {
      const lo = state.doc.lineAt(Math.min(head, anchor));
      const above = lo.number > 1 ? state.doc.line(lo.number - 1).from : lo.from;
      spots.push({ from: above, to: state.doc.lineAt(Math.max(head, anchor)).to });
    };
    for (const r of state.selection.ranges) lineSpot(r.head, r.anchor);
    for (const r of startState.selection.ranges) lineSpot(changes.mapPos(r.head), changes.mapPos(r.anchor));
  }

  // Grow each spot to the gaps around its blocks: from the end of the block
  // before it to the start of the block after it.
  const len = state.doc.length;
  /** Index of the first new block ending at or after `pos`. */
  const firstEndingFrom = (pos: number) => {
    let lo = 0;
    let hi = newBlocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newBlocks[mid].to < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const regions = spots.map(({ from, to }) => {
    const i = firstEndingFrom(from);
    const start = i > 0 ? newBlocks[i - 1].to : 0;
    let k = i;
    while (k < newBlocks.length && newBlocks[k].from <= to) k++;
    let end = k < newBlocks.length ? newBlocks[k].from : len;
    // Up to the start of that block's line, not the block itself: a block
    // indented by a space or two (" > ## Quote") puts its heading's line
    // decoration before the block's own start.
    if (end < len) end = Math.max(start, state.doc.lineAt(end).from);
    return { from: start, to: end };
  });
  if (regions.length === 0) return [];

  regions.sort((a, b) => a.from - b.from);
  const merged: Region[] = [regions[0]];
  for (const r of regions.slice(1)) {
    const last = merged[merged.length - 1];
    if (r.from <= last.to) last.to = Math.max(last.to, r.to);
    else merged.push({ ...r });
  }

  const covered = merged.reduce((n, r) => n + r.to - r.from, 0);
  return covered > len / 2 ? null : merged;
}

/** Rebuild only the regions that changed. An old decoration that straddles a
 *  region's edge (a block the parse split or merged) widens that region, so
 *  no stale piece of it survives next to the rebuilt part. */
function patchDecorations(old: DecorationSet, tr: Transaction, regions: Region[]): DecorationSet {
  let set = old.map(tr.changes);
  for (const region of regions) {
    let { from, to } = region;
    set.between(from, to, (f, t) => {
      if (f < from && t > from) from = f;
      if (t > to && f < to) to = t;
    });
    const fresh = decorationsIn(tr.state, from, to).map((p) => p.deco.range(p.from, p.to));
    const keep = (f: number, t: number) => !inRegion(f, t, from, to, tr.state.doc.length);
    try {
      set = set.update({ filter: keep, filterFrom: from, filterTo: to, add: fresh, sort: true });
    } catch {
      // RangeSet.update can refuse a merge it should accept: rarely, when a
      // block widget (the frontmatter box) is replaced next to ranges an
      // earlier update spilled into a second layer. Building the set from
      // scratch out of the same ranges always works; it's just slower.
      const kept = [];
      for (const c = set.iter(); c.value; c.next()) if (keep(c.from, c.to)) kept.push(c.value.range(c.from, c.to));
      set = Decoration.set([...kept, ...fresh], true);
    }
  }
  return set;
}

function selectionChanged(tr: Transaction): boolean {
  return !tr.startState.selection.eq(tr.state.selection);
}

export const livePreviewField = StateField.define<DecorationSet>({
  create(state) {
    return buildDecorations(state);
  },
  update(decorations, tr) {
    // Lezer parses large documents incrementally across idle-callback
    // chunks rather than all at once on mount — @codemirror/language
    // dispatches an empty transaction each time background parsing makes
    // further progress (see its parseWorker), specifically so consumers
    // like this get a chance to rebuild. Without this check, headings/bold
    // past whatever synchronously parsed on load stay as raw "##"/"**"
    // until an unrelated doc or selection change happens to trigger one.
    if (tr.docChanged || selectionChanged(tr) || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      const regions = localeChanged(tr) ? null : dirtyRegions(tr);
      return regions ? patchDecorations(decorations, tr, regions) : buildDecorations(tr.state);
    }
    return decorations.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});
