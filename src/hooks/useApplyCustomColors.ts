import { useEffect } from "react";
import { useAppearanceStore } from "@/stores/appearance";
import { buildPalette, isLightBackground, parseHex, toHex, PALETTE_PROPERTIES } from "@/lib/customColors";
import { setWindowBackground } from "@/lib/tauri-commands";

/** The custom palette as last applied, which the script in index.html puts
 *  back before the first frame. Absent while custom colors are off. */
const LAUNCH_PALETTE_KEY = "write:launchPalette";

function rememberPalette(properties: Record<string, string> | null) {
  try {
    if (properties) localStorage.setItem(LAUNCH_PALETTE_KEY, JSON.stringify(properties));
    else localStorage.removeItem(LAUNCH_PALETTE_KEY);
  } catch {
    // Storage unavailable: the next launch starts in the default colors.
  }
}

/** Tells Rust the background in use, for windows opened from now on
 *  (src-tauri/src/commands/launch.rs). */
function reportBackground() {
  const color = parseHex(getComputedStyle(document.documentElement).getPropertyValue("--bg-app"));
  if (color) void setWindowBackground(toHex(color)).catch(() => {});
}

/** Writes the custom background/contrast palette onto <html> as inline
 *  custom properties while it's enabled (overriding both the light and the
 *  OS-dark token values), and clears them when it's turned off. */
export function useApplyCustomColors() {
  const enabled = useAppearanceStore((s) => s.enabled);
  const background = useAppearanceStore((s) => s.background);
  const contrast = useAppearanceStore((s) => s.contrast);

  useEffect(() => {
    const root = document.documentElement.style;
    const palette = enabled ? buildPalette(background, contrast) : null;
    if (palette) {
      // Native scrollbars and form controls follow the background, not the OS.
      const properties = { ...palette, "color-scheme": isLightBackground(parseHex(background)!) ? "light" : "dark" };
      for (const [name, value] of Object.entries(properties)) root.setProperty(name, value);
      rememberPalette(properties);
    } else {
      rememberPalette(null);
      for (const name of PALETTE_PROPERTIES) root.removeProperty(name);
      root.removeProperty("color-scheme");
    }

    // Not at every step of dragging a slider.
    const timer = setTimeout(reportBackground, 500);
    const osDark = window.matchMedia("(prefers-color-scheme: dark)");
    osDark.addEventListener("change", reportBackground);
    return () => {
      clearTimeout(timer);
      osDark.removeEventListener("change", reportBackground);
    };
  }, [enabled, background, contrast]);
}
