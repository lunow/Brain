/** macOS uses an Overlay title bar (traffic lights over the app), so the app
 *  reserves its own titlebar strip there. Other platforms (Linux) get native
 *  window decorations and need no extra strip. */
export const isMac = navigator.userAgent.includes("Mac");

/** Releases are "Version N" (see CHANGELOG.md); the trailing .0.0 is only
 *  there for tooling, so the label drops it. */
export const appVersionLabel = `Version ${__APP_VERSION__.split(".")[0]}`;
