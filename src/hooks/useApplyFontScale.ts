import { useEffect } from "react";
import { useUiStore } from "@/stores/ui";

/** Reflects the fontScale setting onto the root --editor-font-scale custom
 *  property that the editor's type sizes scale from. */
export function useApplyFontScale() {
  const fontScale = useUiStore((s) => s.fontScale);

  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-scale", String(fontScale));
  }, [fontScale]);
}
