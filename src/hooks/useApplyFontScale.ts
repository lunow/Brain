import { useEffect } from "react";
import { useUiStore } from "@/stores/ui";

/** Reflects the size of text documents onto the root --editor-font-scale custom
 *  property that the editor's type sizes scale from. */
export function useApplyFontScale() {
  const fontScale = useUiStore((s) => s.fontScales.text);

  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-scale", String(fontScale));
  }, [fontScale]);
}
