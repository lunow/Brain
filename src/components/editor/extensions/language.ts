import { type ChangeSpec, Compartment, EditorState, type Extension, Facet, type StateEffect, type Text, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Locale } from "@/typography/smartText";

/**
 * The language a file is written in: it picks the quotes and dashes
 * (smartText.ts) and how words are hyphenated. A file says so itself with
 * `lang:` in its frontmatter; the others follow their workspace.
 */

export const LANGUAGES: { code: Locale; label: string }[] = [
  { code: "en", label: "English" },
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
];

const NAMES: Record<string, string> = {
  english: "en",
  englisch: "en",
  german: "de",
  deutsch: "de",
  french: "fr",
  français: "fr",
  französisch: "fr",
};

/** Frontmatter is short; an opening `---` nobody closed shouldn't have the
 *  whole document searched on every key. */
const MAX_LINES = 200;
const FIELD = /^lang(?:uage)?[ \t]*:[ \t]*(.*)$/i;

function findField(doc: Text): { line: number | null; value: string; close: number } | null {
  if (doc.line(1).text !== "---") return null;
  let field: { line: number; value: string } | null = null;
  for (let n = 2; n <= Math.min(doc.lines, MAX_LINES); n++) {
    const { text } = doc.line(n);
    if (text === "---") return { line: field?.line ?? null, value: field?.value ?? "", close: n };
    const m: RegExpExecArray | null = field ? null : FIELD.exec(text);
    if (m) field = { line: n, value: m[1] };
  }
  return null;
}

/** The language the file itself names, as a code like "de", or null. */
export function fileLanguage(doc: Text): string | null {
  const word = /^["']?(\p{L}+)/u.exec(findField(doc)?.value ?? "")?.[1].toLowerCase();
  if (!word) return null;
  return NAMES[word] ?? word.slice(0, 2);
}

/** The edit that makes a file name `code` as its language, or with null
 *  leaves it to the workspace again. */
export function languageChange(doc: Text, code: Locale | null): ChangeSpec | null {
  const found = findField(doc);
  if (!code) {
    if (!found?.line) return null;
    if (found.close === 3) {
      // Nothing else in there: the block goes, with the blank line after it.
      let next = 4;
      if (next <= doc.lines && doc.line(next).text.trim() === "") next++;
      return { from: 0, to: next <= doc.lines ? doc.line(next).from : doc.length };
    }
    return { from: doc.line(found.line).from, to: doc.line(found.line + 1).from };
  }
  if (!found) return { from: 0, insert: `---\nlang: ${code}\n---\n\n` };
  if (!found.line) return { from: doc.line(found.close).from, insert: `lang: ${code}\n` };
  const line = doc.line(found.line);
  return { from: line.from, to: line.to, insert: `lang: ${code}` };
}

const workspaceLanguage = Facet.define<Locale, Locale>({ combine: (values) => values[0] ?? "en" });
const compartment = new Compartment();

/** The file's language as a code: also ones smart text has no rules for. */
const languageOf = (state: EditorState): string => fileLanguage(state.doc) ?? state.facet(workspaceLanguage);

export function detectLocale(state: EditorState): Locale {
  const code = languageOf(state);
  return LANGUAGES.find((l) => l.code === code)?.code ?? "en";
}

/** Whether the language changed, and with it every quote and dash. */
export function localeChanged(tr: Transaction): boolean {
  return (tr.docChanged || tr.reconfigured) && detectLocale(tr.startState) !== detectLocale(tr.state);
}

/** `workspace` is the language of files that don't name one. */
export const language = (workspace: Locale): Extension => [
  compartment.of(workspaceLanguage.of(workspace)),
  // For hyphenation, which goes by the element's language.
  EditorView.contentAttributes.compute(["doc", workspaceLanguage], (state) => ({ lang: languageOf(state) })),
];

export const setWorkspaceLanguage = (workspace: Locale): StateEffect<unknown> =>
  compartment.reconfigure(workspaceLanguage.of(workspace));
