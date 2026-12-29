import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ContextMenuChoice } from "@/components/common/ContextMenu";
import { LANGUAGES } from "@/components/editor/extensions/language";
import { readFileLanguage, workspaceLanguageFor, writeFileLanguage } from "@/lib/language";
import type { RootFolder } from "@/lib/tauri-commands";
import type { Locale } from "@/typography/smartText";

/** The Language entry of a file's menu. The file's own language is in its
 *  text, so it's read as the menu opens (`read`), not for every row. */
export function useFileLanguage(path: string): { menuItem: ContextMenuChoice; read: () => void } {
  const queryClient = useQueryClient();
  const [own, setOwn] = useState<string>();
  // Looked up while drawing the menu rather than subscribed to, per row.
  const fallback = workspaceLanguageFor(path, queryClient.getQueryData<RootFolder[]>(["workspaceRoots"]));
  const fallbackLabel = LANGUAGES.find((l) => l.code === fallback)!.label;

  return {
    read: () => {
      setOwn(undefined);
      void readFileLanguage(path).then((code) => setOwn(code ?? "workspace"), () => {});
    },
    menuItem: {
      label: "Language",
      value: own,
      options: [
        { value: "workspace", label: `Same as workspace (${fallbackLabel})` },
        ...LANGUAGES.map(({ code, label }) => ({ value: code as string, label })),
      ],
      onChoose: (value) =>
        void writeFileLanguage(path, value === "workspace" ? null : (value as Locale)).catch(console.error),
    },
  };
}
