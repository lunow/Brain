/** macOS uses an Overlay title bar (traffic lights over the app), so the app
 *  reserves its own titlebar strip there. Other platforms (Linux) get native
 *  window decorations and need no extra strip. */
export const isMac = navigator.userAgent.includes("Mac");

/** How a modifier-click is written on this platform, for hover hints. Cmd
 *  on macOS; Ctrl elsewhere — on Linux the Super key (where Cmd sits) is
 *  the window manager's, and a Super-click moves the window instead. */
export const modClickLabel = isMac ? "⌘-click" : "Ctrl+click";

/** What the system file manager is called, for "Reveal in …". */
export const fileManagerName = isMac ? "Finder" : "File Manager";

/** Releases are "Version N" (see CHANGELOG.md); the trailing .0.0 is only
 *  there for tooling, so the label drops it. */
export const appVersionLabel = `Version ${__APP_VERSION__.split(".")[0]}`;
