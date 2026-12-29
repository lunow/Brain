import { ChangeSet, Text } from "@codemirror/state";
import { fileLanguage, LANGUAGES, languageChange } from "@/components/editor/extensions/language";
import { documents } from "@/lib/documents";
import type { RootFolder } from "@/lib/tauri-commands";
import type { Locale } from "@/typography/smartText";

/** The language of the workspace a file is in; the innermost one, where one
 *  workspace is inside another. */
export function workspaceLanguageFor(path: string, roots: RootFolder[] | null | undefined): Locale {
  const within = (root: RootFolder) => path.startsWith(root.path.endsWith("/") ? root.path : `${root.path}/`);
  const root = (roots ?? []).filter(within).sort((a, b) => b.path.length - a.path.length)[0];
  return LANGUAGES.find((l) => l.code === root?.language)?.code ?? "en";
}

async function withDocument<T>(path: string, use: () => T | Promise<T>): Promise<T> {
  await documents.open(path);
  try {
    return await use();
  } finally {
    documents.close(path);
  }
}

/** The language a file names in its frontmatter, open or not. */
export const readFileLanguage = (path: string): Promise<string | null> =>
  withDocument(path, () => fileLanguage(Text.of((documents.text(path) ?? "").split("\n"))));

/** Writes a file's language into its frontmatter; null leaves it to the
 *  workspace. Goes through the document server like another window's edit
 *  would, so it doesn't matter where the file is open, or whether. */
export const writeFileLanguage = (path: string, code: Locale | null): Promise<void> =>
  withDocument(path, async () => {
    // Refused if someone typed in the meantime: again, on the new text.
    for (let attempt = 0; attempt < 5; attempt++) {
      const snapshot = documents.snapshot(path);
      if (!snapshot) return;
      const doc = Text.of(snapshot.text.split("\n"));
      const change = languageChange(doc, code);
      if (!change) return;
      const changes = ChangeSet.of(change, doc.length).toJSON();
      const clientId = `language-${crypto.randomUUID()}`;
      if ((await documents.push(path, snapshot.version, [{ clientId, changes }])) === "accepted") return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Couldn't set the language of ${path}`);
  });
