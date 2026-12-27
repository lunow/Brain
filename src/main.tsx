import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { TypographySpecimen } from "./components/specimen/TypographySpecimen";
import { queryClient } from "./lib/queryClient";
import "./styles/reset.css";
import "./styles/tokens.css";
import "./styles/tokens/typography.css";
import "./styles/typography.css";

// Dev-only freeze diagnostics; see the file for what it records and where.
// Uncaught errors go to the same log (node_modules/.cache/hitches.log): the
// app's webview has no console to look at.
if (import.meta.env.DEV) {
  const log = (what: string) => void fetch("/__dev_log", { method: "POST", body: `${new Date().toISOString()} ${what}` }).catch(() => {});
  window.addEventListener("error", (e) => log(`error ${e.message} at ${e.filename}:${e.lineno}\n${e.error?.stack ?? ""}`));
  window.addEventListener("unhandledrejection", (e) => log(`unhandled rejection ${String(e.reason?.stack ?? e.reason)}`));
  void import("./lib/hitchLogger").then((m) => m.installHitchLogger());
  // scripts/selftest.sh: the app drives itself through opening and editing
  // files in a scratch folder (src/dev/selfTest.ts). The main window only.
  const selfTestDir = import.meta.env.VITE_BRAIN_SELFTEST as string | undefined;
  if (selfTestDir) {
    void Promise.all([import("./dev/selfTest"), import("./lib/windowRole")]).then(([m, { isMainWindow }]) => {
      if (isMainWindow) setTimeout(() => void m.runSelfTest(selfTestDir), 1500);
    });
  }
}

// Dev/QA-only route for the typography specimen page. No router dependency
// for one debug page — a hash check at the root is enough.
const isSpecimenRoute = window.location.hash === "#/typography";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>{isSpecimenRoute ? <TypographySpecimen /> : <App />}</QueryClientProvider>
  </React.StrictMode>,
);
