import { describe, expect, it } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { workspaceLanguageFor } from "@/lib/language";
import { detectLocale, fileLanguage, language, languageChange, setWorkspaceLanguage } from "./language";
import type { Locale } from "@/typography/smartText";

const text = (s: string) => Text.of(s.split("\n"));
const set = (doc: string, code: Locale | null) => {
  const change = languageChange(text(doc), code);
  return change ? EditorState.create({ doc }).update({ changes: change }).state.doc.toString() : doc;
};

describe("the language a file names", () => {
  it("is read from the frontmatter, however it's written", () => {
    for (const value of ["de", "DE", '"de"', "de-AT", "de_CH", "German", "Deutsch"]) {
      expect(fileLanguage(text(`---\ntitle: x\nlang: ${value}\n---\n`))).toBe("de");
    }
    expect(fileLanguage(text("---\nlanguage: français\n---"))).toBe("fr");
    expect(fileLanguage(text("---\nlang: es\n---"))).toBe("es");
  });
  it("is only looked for there", () => {
    expect(fileLanguage(text("lang: de"))).toBe(null);
    expect(fileLanguage(text("a\n\n---\nlang: de\n---"))).toBe(null);
    expect(fileLanguage(text("---\na: b\n---\n\nlang: de"))).toBe(null);
    expect(fileLanguage(text("---\nlang:\n---"))).toBe(null);
  });
});

describe("setting it", () => {
  it("adds, replaces and removes just that line", () => {
    expect(set("Text", "de")).toBe("---\nlang: de\n---\n\nText");
    expect(set("", "de")).toBe("---\nlang: de\n---\n\n");
    expect(set("---\na: b\n---\nText", "de")).toBe("---\na: b\nlang: de\n---\nText");
    expect(set("---\nlanguage: en\na: b\n---", "de")).toBe("---\nlang: de\na: b\n---");
    expect(set("---\nlang: en\na: b\n---", null)).toBe("---\na: b\n---");
    expect(set("Text", null)).toBe("Text");
  });
  it("leaves nothing behind", () => {
    for (const doc of ["Text", "", "a\n\nb"]) expect(set(set(doc, "fr"), null)).toBe(doc);
  });
});

describe("files and workspaces", () => {
  it("go by the file first, then by the workspace", () => {
    const locale = (doc: string, workspace: Locale) =>
      detectLocale(EditorState.create({ doc, extensions: language(workspace) }));
    expect(locale("Text", "de")).toBe("de");
    expect(locale("---\nlang: en\n---\n", "de")).toBe("en");
    // Not German quotes for a Spanish file.
    expect(locale("---\nlang: es\n---\n", "de")).toBe("en");
  });
  it("follow a change of the workspace's language", () => {
    const state = EditorState.create({ doc: "Text", extensions: language("en") });
    expect(detectLocale(state.update({ effects: setWorkspaceLanguage("de") }).state)).toBe("de");
  });
  it("use the innermost workspace", () => {
    const root = (path: string, language?: string) => ({ id: path, path, displayName: "", addedAt: 0, language });
    const roots = [root("/w", "de"), root("/w/sub", "fr"), root("/other")];
    expect(workspaceLanguageFor("/w/a.md", roots)).toBe("de");
    expect(workspaceLanguageFor("/w/sub/a.md", roots)).toBe("fr");
    expect(workspaceLanguageFor("/w2/a.md", roots)).toBe("en");
    expect(workspaceLanguageFor("/other/a.md", undefined)).toBe("en");
  });
});
