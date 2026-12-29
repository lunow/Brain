import { syntaxTree } from "@codemirror/language";
import type { EditorState, Line } from "@codemirror/state";
import { Decoration, type EditorView, WidgetType } from "@codemirror/view";

/**
 * How the lines of lists, quotes and open code blocks are laid out.
 *
 * A list item's marker sits in a box of fixed width, and the line is padded
 * by as much, so wrapped rows line up under the text whatever the font.
 * Indentation in the source is hidden and drawn as the level's padding. A
 * quote's ">" is hidden too: a bar along the whole quote stands for it.
 *
 * Everything that makes up a line's start carries `prefix` in its spec:
 * hiddenMarks.ts keeps the caret from stopping in it.
 */

export interface LineDecoration {
  from: number;
  to: number;
  deco: Decoration;
  isLine?: boolean;
}

/** Widths in em. The gap is the space behind the marker. */
const BULLET = 1.5;
const GAP = 0.3;
const QUOTE = 1;

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-mkMarker cm-mkBullet";
    span.style.width = `${BULLET - GAP}em`;
    span.textContent = "•";
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    /** Takes a bullet's place, and its width. */
    readonly isMarker: boolean,
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.isMarker === this.isMarker;
  }
  toDOM(view: EditorView) {
    const span = document.createElement("span");
    span.className = "cm-mkMarker cm-mkCheckbox";
    if (this.isMarker) span.style.width = `${BULLET - GAP}em`;
    span.setAttribute("role", "checkbox");
    span.setAttribute("aria-checked", String(this.checked));
    span.appendChild(document.createElement("span"));
    // Leaves the caret, and the focus, where they are.
    span.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(span));
      const box = /\[[ xX]\]/.exec(view.state.sliceDoc(view.posAtDOM(span), line.to));
      if (!box || view.state.readOnly) return;
      const at = view.posAtDOM(span) + box.index + 1;
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.checked ? " " : "x" }, userEvent: "input.task" });
    });
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

interface Box {
  quote: boolean;
  width: number;
  /** The line number of a list item's marker. */
  markerLine: number;
}

const hidden = Decoration.replace({ prefix: true });
const gap = Decoration.mark({ class: "cm-mkMarkerGap", prefix: true });
const bullet = Decoration.replace({ widget: new BulletWidget(), prefix: true });

const checkbox = (checked: boolean, isMarker: boolean) =>
  Decoration.replace({ widget: new CheckboxWidget(checked, isMarker), prefix: true });

export function collectBlockLines(state: EditorState, from: number, to: number): LineDecoration[] {
  const { doc } = state;
  const out: LineDecoration[] = [];
  const boxes = new Map<number, Box[]>();
  /** Lines that are some other block's own business. */
  const skip = new Set<number>();
  const linesOf = (node: { from: number; to: number }) => [doc.lineAt(node.from).number, doc.lineAt(node.to).number];

  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const { name } = node;
      if (/^(FencedCode|CodeBlock|HTMLBlock|Table|Frontmatter)$/.test(name)) {
        const [first, last] = linesOf(node);
        for (let n = first; n <= last; n++) skip.add(n);
        if (name === "FencedCode" && node.node.parent?.name === "Document") {
          const closed = node.node.getChildren("CodeMark").length > 1;
          out.push(...codeLines(state, first, last, closed));
        }
        return false;
      }
      const isItem = name === "ListItem";
      if (!isItem && name !== "Blockquote") return;
      const [first, last] = linesOf(node);
      let width = QUOTE;
      if (isItem) {
        const list = node.node.parent!;
        // As wide as the list's longest number, so its texts line up.
        const digits =
          list.name === "OrderedList" ? /^\d*/.exec(state.sliceDoc(list.lastChild!.from, list.lastChild!.from + 10))![0].length : 0;
        width = Math.max(BULLET, digits * 0.55 + 0.3 + GAP);
      }
      const box = { quote: !isItem, width, markerLine: isItem ? first : 0 };
      for (let n = first; n <= last; n++) boxes.set(n, [...(boxes.get(n) ?? []), box]);
    },
  });

  for (const [n, around] of boxes) {
    if (!skip.has(n)) out.push(...layOut(state, doc.line(n), around));
  }
  return out;
}

function layOut(state: EditorState, line: Line, around: Box[]): LineDecoration[] {
  if (line.text.trim() === "") return [];
  const out: LineDecoration[] = [];
  const hide = (from: number, to: number) => from < to && out.push({ from, to, deco: hidden });
  let at = line.from;
  const rest = () => line.text.slice(at - line.from);

  let padding = 0;
  /** The markers' share of it, which the first row reaches back over. */
  let hanging = 0;
  const bars: string[] = [];
  const classes = new Set<string>();

  for (const box of around) {
    if (box.quote) {
      const mark = /^[ \t]*>[ \t]?/.exec(rest());
      // A ">" just typed: shown until the space, so that shows, too.
      const typing = mark && rest().trim() === ">" && !/\s$/.test(line.text) && caretOn(state, line);
      if (typing) return out;
      if (mark) {
        hide(at, at + mark[0].length);
        at += mark[0].length;
      }
      bars.push(`linear-gradient(var(--border-hairline), var(--border-hairline)) ${padding}em 0 / 2px 100% no-repeat`);
      classes.add("cm-mkQuoteLine");
      padding += box.width;
      continue;
    }

    if (box.markerLine === line.number) {
      const m = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(\[[ xX]\](?=[ \t]))?/.exec(rest());
      if (!m) return out; // "-" without its space: not yet a list to the writer
      const [, indent, marker, space, task] = m;
      const checked = /[xX]/.test(task ?? "");
      hide(at, at + indent.length);
      at += indent.length;
      const isBullet = marker.length === 1;
      if (isBullet && task) {
        const end = at + marker.length + space.length + task.length;
        out.push({ from: at, to: end, deco: checkbox(checked, true) });
        out.push({ from: end, to: end + 1, deco: gap });
        at = end + 1;
      } else {
        const end = at + marker.length;
        const width = `min-width: ${box.width - GAP}em`;
        const number = Decoration.mark({ class: "cm-mkMarker cm-mkNumber", attributes: { style: width }, prefix: true });
        out.push({ from: at, to: end, deco: isBullet ? bullet : number });
        // Any more spaces than one would push the text out of line.
        hide(end, end + space.length - 1);
        at = end + space.length;
        out.push({ from: at - 1, to: at, deco: gap });
        if (task) {
          out.push({ from: at, to: at + task.length, deco: checkbox(checked, false) });
          at += task.length;
        }
      }
      if (checked) classes.add("cm-mkDoneLine");
      hanging += box.width;
    }
    padding += box.width;
  }
  // A further line of an item, indented in the source to belong to it.
  if (hanging === 0) {
    const indent = /^[ \t]*/.exec(rest())![0].length;
    hide(at, at + indent);
  }

  const round = (em: number) => Math.round(em * 100) / 100;
  let style = `padding-left: ${round(padding)}em;`;
  if (hanging) style += ` text-indent: ${-round(hanging)}em;`;
  if (bars.length) style += ` background: ${bars.join(", ")};`;
  out.push({
    from: line.from,
    to: line.from,
    isLine: true,
    deco: Decoration.line({ class: [...classes].join(" ") || undefined, attributes: { style } }),
  });
  return out;
}

const caretOn = (state: EditorState, line: Line) =>
  state.selection.ranges.some((r) => r.empty && r.head >= line.from && r.head <= line.to);

/** A code block being edited looks like the rendered one (codeBlockWidget.ts):
 *  its fences fit into the space above and below the code there, so opening
 *  a block doesn't move the code. */
function codeLines(state: EditorState, first: number, last: number, closed: boolean): LineDecoration[] {
  const { doc } = state;
  const active = state.selection.ranges.some((r) => r.from <= doc.line(last).to && r.to >= doc.line(first).from);
  if (!active) return [];
  const out: LineDecoration[] = [];
  for (let n = first; n <= last; n++) {
    const at = doc.line(n).from;
    const fence = n === first ? " cm-mkCodeOpen" : n === last && closed ? " cm-mkCodeClose" : "";
    out.push({ from: at, to: at, isLine: true, deco: Decoration.line({ class: `cm-mkCodeLine${fence}` }) });
  }
  return out;
}
