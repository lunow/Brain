import { listen } from "@tauri-apps/api/event";
import { queryClient } from "./queryClient";

/**
 * Dev-only: finds the freezes behind "typing comes out a word at a time".
 *
 * A frame loop notices when the main thread was blocked for more than
 * HITCH_MS, and writes one line per freeze, with what happened in the second
 * before it (key presses, query fetches, saves, watcher reports), to
 * node_modules/.cache/hitches.log through the dev server.
 */
const HITCH_MS = 80;
const WINDOW_MS = 1000;

export function installHitchLogger() {
  const recent: { t: number; what: string }[] = [];
  const note = (what: string) => {
    const t = performance.now();
    recent.push({ t, what });
    while (recent.length && recent[0].t < t - 5000) recent.shift();
  };

  window.addEventListener("keydown", (e) => note(`key ${e.key.length === 1 ? "char" : e.key}`), true);
  queryClient.getQueryCache().subscribe((e) => {
    if (e.type === "updated" && e.action.type === "fetch") note(`fetch ${JSON.stringify(e.query.queryKey).slice(0, 80)}`);
    if (e.type === "updated" && e.action.type === "success") note(`fetched ${JSON.stringify(e.query.queryKey).slice(0, 80)}`);
  });
  queryClient.getMutationCache().subscribe((e) => {
    if (e.type === "updated" && e.action.type === "pending") note("mutation (save) start");
    if (e.type === "updated" && e.action.type === "success") note("mutation (save) done");
  });
  listen<{ paths: string[] }>("fs://changed", (e) => note(`fs://changed ${e.payload.paths.length} paths: ${e.payload.paths.slice(0, 2).join(", ")}`)).catch(() => {});

  const send = (line: string) =>
    fetch("/__dev_api/invoke", { method: "POST", body: JSON.stringify({ cmd: "dev_log", args: { line } }) }).catch(() => {});
  send(`--- session ${new Date().toISOString()}`);

  let last = performance.now();
  const frame = (t: number) => {
    const gap = t - last;
    last = t;
    // A hidden window doesn't draw frames at all; that's not a freeze.
    if (gap > HITCH_MS && document.visibilityState === "visible") {
      const before = recent.filter((r) => r.t >= t - gap - WINDOW_MS).map((r) => `${Math.round(r.t - (t - gap))}ms ${r.what}`);
      send(`${new Date().toISOString()} freeze ${Math.round(gap)}ms | ${before.join(" ; ")}`);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
