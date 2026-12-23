import { EditorView, WidgetType } from "@codemirror/view";
import { findScrollParent } from "../scrollParent";
import { openFrontmatterEvent } from "./frontmatter";

export interface FrontmatterEntry {
  key: string;
  value: string;
}

/**
 * How a value is written in the YAML, so an edit can be written back the
 * same way. `complex` is anything this table can't rewrite faithfully — a
 * nested map, list items with their own structure, a plain scalar folded
 * over several lines, comments inside the value — and is left to the raw
 * source editor.
 */
type EntryKind = "scalar" | "flow" | "list" | "block" | "complex";

interface EntryInfo extends FrontmatterEntry {
  kind: EntryKind;
  /** Line index (in the full source, fences included) of the `key:` line. */
  start: number;
  /** Line index just past the entry's last own line. */
  end: number;
  /** The key as written, quotes and all. */
  rawKey: string;
  /** Quote the scalar was written in, kept when it is rewritten. */
  quote: '"' | "'" | null;
  /** Block-scalar indicator (`|`, `>-`, …). */
  indicator: string;
  /** Indentation of the value's lines. */
  indent: string;
}

/** Drops one layer of matching YAML quotes, decoding the escapes each quote
 *  style has; anything else is shown as written. */
function unquote(value: string): { text: string; quote: '"' | "'" | null } {
  const m = value.match(/^(["'])([\s\S]*)\1$/);
  if (!m) return { text: value, quote: null };
  if (m[1] === "'") return { text: m[2].replace(/''/g, "'"), quote: "'" };
  return { text: m[2].replace(/\\(["\\])/g, "$1"), quote: '"' };
}

function quoteAs(text: string, quote: '"' | "'"): string {
  return quote === "'" ? `'${text.replace(/'/g, "''")}'` : `"${text.replace(/(["\\])/g, "\\$1")}"`;
}

/** Whether a plain scalar would read back as something else, or not parse. */
function needsQuotes(text: string, inFlow: boolean): boolean {
  if (text === "") return false;
  if (/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(text) && !/^-[^\s-]/.test(text)) return true;
  if (/\s$/.test(text) || /:(\s|$)/.test(text) || /\s#/.test(text)) return true;
  return inFlow && /[,[\]{}]/.test(text);
}

function scalarOut(text: string, quote: '"' | "'" | null, inFlow = false): string {
  if (quote) return quoteAs(text, quote);
  return needsQuotes(text, inFlow) ? quoteAs(text, '"') : text;
}

const lineIndent = (line: string) => /^\s*/.exec(line)![0];

function parseEntries(source: string): { lines: string[]; entries: EntryInfo[] } {
  const lines = source.split("\n");
  const first = lines[0] === "---" ? 1 : 0;
  let last = lines.length;
  if (last - 1 > 0 && lines[last - 1] === "---") last--;

  const entries: (EntryInfo & { parts: string[] })[] = [];
  for (let i = first; i < last; i++) {
    const line = lines[i];
    const blank = line.trim() === "";
    const comment = line.trimStart().startsWith("#");
    const current = entries[entries.length - 1];

    if (blank || comment) {
      // A comment between a value's own lines can't survive a rewrite.
      if (comment && current && lineIndent(line) !== "" && i + 1 < last && lineIndent(lines[i + 1]) !== "") {
        current.kind = "complex";
      }
      // A blank line inside a block scalar is part of its text.
      if (blank && current?.kind === "block" && current.end > current.start + 1 && i + 1 < last && lineIndent(lines[i + 1]) !== "") {
        current.parts.push("");
        current.end = i + 1;
      }
      continue;
    }

    const top = /^([^\s#][^:]*?):(?:\s+(.*))?$/.exec(line);
    if (top && !line.startsWith("-")) {
      const raw = (top[2] ?? "").trim();
      const flow = /^\[(.*)\]$/.exec(raw);
      const block = /^([|>][+-]?)$/.exec(raw);
      const { text, quote } = unquote(raw);
      entries.push({
        key: top[1].trim(),
        rawKey: top[1],
        value: "",
        // An empty value means a list (or nested map) follows on the lines
        // below; the kind is settled once those are seen.
        kind: flow ? "flow" : block ? "block" : raw === "" ? "list" : "scalar",
        parts: flow
          ? flow[1].split(",").map((v) => unquote(v.trim()).text).filter(Boolean)
          : block || raw === ""
            ? []
            : [text],
        start: i,
        end: i + 1,
        quote: flow || block ? null : quote,
        indicator: block ? block[1] : "",
        indent: "",
      });
      continue;
    }

    if (!current) continue;
    const indent = lineIndent(line);
    if (current.end === current.start + 1) current.indent = indent;
    if (current.kind === "list") {
      if (indent !== current.indent || !/^\s*-(\s|$)/.test(line)) current.kind = "complex";
    } else if (current.kind === "scalar" || current.kind === "flow") {
      current.kind = "complex";
    }
    current.end = i + 1;
    current.parts.push(
      current.kind === "block" ? line.slice(Math.min(current.indent.length, indent.length)) : unquote(line.trim().replace(/^-\s*/, "")).text,
    );
  }

  return {
    lines,
    entries: entries.map(({ parts, ...e }) => ({
      ...e,
      // A key with nothing below it is an empty scalar, not an empty list.
      kind: e.kind === "list" && parts.length === 0 ? "scalar" : e.kind,
      value: parts.join("\n"),
    })),
  };
}

/**
 * Splits frontmatter source (including the `---` fences) into its top-level
 * `key: value` pairs. Deliberately not a YAML parser: this only decides
 * what goes in which row. Indented lines below a key — a list, a nested
 * map, a block scalar — belong to that key and are kept as their own lines
 * in the value, with `- ` list markers dropped and flow lists `[a, b]`
 * put one item per line, so the cell reads as a column rather than as YAML.
 */
export function parseFrontmatter(source: string): FrontmatterEntry[] {
  return parseEntries(source).entries.map(({ key, value }) => ({ key, value }));
}

/** The YAML lines for `entry` holding `value` (one list item or block line
 *  per line), in the style the entry was written in. A plain scalar that
 *  gains a second line becomes a block list. */
function serializeEntry(entry: EntryInfo, value: string): string[] {
  const head = `${entry.rawKey}:`;
  const indent = entry.indent || "  ";
  if (entry.kind === "block") {
    const body = value.replace(/\s+$/, "").split("\n");
    return [`${head} ${entry.indicator}`, ...body.map((l) => (l.trim() === "" ? "" : indent + l))];
  }

  const items = value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (entry.kind === "flow") return [`${head} [${items.map((t) => scalarOut(t, null, true)).join(", ")}]`];
  if (entry.kind === "list" || items.length > 1) {
    return items.length ? [head, ...items.map((t) => `${indent}- ${scalarOut(t, null)}`)] : [`${head} []`];
  }
  return items.length ? [`${head} ${scalarOut(items[0], entry.quote)}`] : [head];
}

/** The frontmatter source with entry `index`'s value replaced. Returns the
 *  source unchanged when the entry is missing or can't be rewritten. */
export function setFrontmatterValue(source: string, index: number, value: string): string {
  const { lines, entries } = parseEntries(source);
  const entry = entries[index];
  if (!entry || entry.kind === "complex") return source;
  const out = [...lines.slice(0, entry.start), ...serializeEntry(entry, value), ...lines.slice(entry.end)];
  return out.join("\n");
}

/** Reads a contentEditable cell's text the way it looks: line breaks the
 *  browser inserted as <br> or <div> come back as "\n". */
function cellText(cell: HTMLElement): string {
  return (cell.innerText ?? cell.textContent ?? "").replace(/\u00a0/g, " ").replace(/\r/g, "");
}

/** The inner scroll offset of the table being rebuilt by a commit, so the
 *  new one opens where the old one was instead of back at the top. */
let pendingScrollTop: number | null = null;

/**
 * The leading frontmatter block shown as a two-column key/value table that
 * scrolls within a fixed height, so a long list of sources doesn't push the
 * document down a page.
 *
 * Value cells are edited in place: click one, type, and Enter (or clicking
 * away) writes it back into the YAML in the style it was written in. Each
 * line is one list item; Shift+Enter starts a new one. Escape cancels.
 * Clicking a key — or a value too structured to edit here — puts the caret
 * at the end of that entry's line instead, which hands the raw YAML back for
 * editing (livePreview gates this widget on the selection). Any other click
 * on or near the table leaves it a table (frontmatterClickGuard).
 */
export class FrontmatterWidget extends WidgetType {
  constructor(private source: string) {
    super();
  }

  eq(other: FrontmatterWidget) {
    return other.source === this.source;
  }

  toDOM(view: EditorView) {
    // Carries the space below the table: as a margin on the table itself,
    // CodeMirror wouldn't count it (see editor.css).
    const container = document.createElement("div");
    container.className = "cm-mkFrontmatterContainer";
    const scroller = container.appendChild(document.createElement("div"));
    scroller.className = "cm-mkFrontmatterScroll";
    const table = scroller.appendChild(document.createElement("table"));
    table.className = "cm-mkFrontmatterTable";
    const body = table.createTBody();
    if (pendingScrollTop !== null) {
      const top = pendingScrollTop;
      pendingScrollTop = null;
      requestAnimationFrame(() => (scroller.scrollTop = top));
    }

    const commit = (index: number, value: string) => {
      const next = setFrontmatterValue(this.source, index, value);
      if (next === this.source) return false;
      // Where the block is now, not when this DOM was built (see TableWidget).
      const from = view.posAtDOM(container);
      const to = from + this.source.length;
      if (view.state.sliceDoc(from, to) !== this.source) return false;
      // The rebuilt widget may differ in height; keep the page from jumping.
      const scrollParent = findScrollParent(view.dom);
      const scrollTop = scrollParent?.scrollTop;
      // The live preview may redraw the block a moment after the dispatch,
      // so the offset waits briefly for the rebuilt table to pick it up.
      const top = scroller.scrollTop;
      pendingScrollTop = top;
      setTimeout(() => {
        if (pendingScrollTop === top) pendingScrollTop = null;
      }, 1000);
      view.dispatch({ changes: { from, to, insert: next }, userEvent: "input.frontmatter" });
      if (scrollParent && scrollTop !== undefined) scrollParent.scrollTop = scrollTop;
      return true;
    };

    parseEntries(this.source).entries.forEach((entry, index) => {
      const row = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = entry.key;
      row.appendChild(th);
      const td = row.insertCell();
      td.textContent = entry.value;
      if (entry.kind !== "complex") {
        td.classList.add("cm-mkFrontmatterEditable");
        attachValueEditing(td, entry.value, (value) => commit(index, value));
      }
      for (const cell of entry.kind === "complex" ? [th, td] : [th]) {
        cell.classList.add("cm-mkFrontmatterRaw");
        cell.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const first = view.state.doc.lineAt(view.posAtDOM(container)).number;
          const line = view.state.doc.line(Math.min(first + entry.start, view.state.doc.lines));
          view.dispatch({ selection: { anchor: line.to }, userEvent: openFrontmatterEvent });
          view.focus();
        });
      }
    });

    return container;
  }

  // Value edits and the clicks that open the raw YAML are the widget's own,
  // as is its scrollbar; anywhere else CM6 places the caret, which
  // frontmatterClickGuard moves below the block.
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    return (
      !!target?.closest?.(".cm-mkFrontmatterEditable, .cm-mkFrontmatterRaw") ||
      !!target?.classList?.contains("cm-mkFrontmatterScroll")
    );
  }
}

function attachValueEditing(cell: HTMLElement, original: string, commit: (value: string) => boolean) {
  cell.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || cell.isContentEditable) return;
    e.preventDefault();
    try {
      cell.contentEditable = "plaintext-only";
    } catch {
      cell.contentEditable = "true";
    }
    cell.focus();
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });

  cell.addEventListener("keydown", (e) => {
    if (!cell.isContentEditable) return;
    if (e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      // The browser's own select-all picks the outer editing host — the
      // whole editor — and moves focus there; keep it inside the cell.
      e.preventDefault();
      e.stopPropagation();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      cell.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      // Only cancels the edit; the global handler would exit fullscreen.
      e.stopPropagation();
      cell.textContent = original;
      cell.blur();
    }
  });

  // focusout, not blur: WebKit can leave out blur when focus is taken away
  // by code (commitActiveEdit in lib/documents.ts).
  cell.addEventListener("focusout", () => {
    if (!cell.isContentEditable) return;
    const value = cellText(cell);
    cell.contentEditable = "false";
    // An unchanged edit leaves the DOM as typed; restore the clean value.
    // A real change rebuilds the widget from the new source.
    if (value.trim() === original.trim() || !commit(value)) cell.textContent = original;
  });
}
