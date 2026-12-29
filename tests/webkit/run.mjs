/**
 * pnpm test:webkit [words in a scenario's name]
 *
 * Types into the real editor in WebKitGTK (driver.mjs), for what the unit
 * tests can't see: where the caret is drawn, whether text jumps, clicks and
 * focus. The Rust side is played by backend.ts; `pnpm selftest` covers the
 * whole app.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import { launch, missing, sleep } from "./driver.mjs";
import { scenarios } from "./scenarios.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, "../..");
const shots = path.join(repo, "node_modules/.cache/webkit");

const problem = missing();
if (problem) {
  console.error(`test:webkit: ${problem}`);
  process.exit(2);
}

const wanted = process.argv.slice(2).join(" ").toLowerCase();
const selected = scenarios.filter(({ name }) => name.toLowerCase().includes(wanted));
if (selected.length === 0) {
  console.error(`test:webkit: no scenario has "${wanted}" in its name`);
  process.exit(2);
}

const server = await createServer({
  configFile: false,
  root,
  cacheDir: path.join(repo, "node_modules/.cache/vite-webkit"),
  logLevel: "error",
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify("0.0.0") },
  resolve: { alias: { "@": path.join(repo, "src") } },
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, fs: { allow: [repo] } },
  worker: { format: "es" },
});
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;

let browser;
let failed = 0;
const stop = async () => {
  await browser?.close();
  await server.close();
};
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void stop().finally(() => process.exit(130)));

/** What a scenario gets: the browser, and the open editor. */
function editorIn(b) {
  const evaluate = b.evaluate;
  const ready = async (file) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`!!view() && view().dom.isConnected && currentFile() === ${JSON.stringify(file)}`).catch(() => false)) {
        return sleep(250); // drawn, measured, and code highlighted
      }
      await sleep(50);
    }
    throw new Error(`${file} didn't open`);
  };
  return {
    ...b,
    sleep,
    /** Opens a document with the caret at `|` (or the end). */
    async open(marked, { width = "normal", files = {} } = {}) {
      const at = marked.indexOf("|");
      const text = at < 0 ? marked : marked.slice(0, at) + marked.slice(at + 1);
      await b.goto(url);
      const all = JSON.stringify({ "/a.md": text, ...files });
      await evaluate(`localStorage.clear(); sessionStorage.setItem("files", ${JSON.stringify(all)})`);
      await b.goto(`${url}?width=${width}&${Date.now()}`);
      await ready("/a.md");
      await evaluate(`view().focus(); view().dispatch({ selection: { anchor: ${at < 0 ? text.length : at} } }); 0`);
    },
    async openFile(file) {
      await evaluate(`openFile(${JSON.stringify(file)})`);
      await ready(file);
    },
    ready,
    /** The document, with `|` for the caret. */
    doc: () =>
      evaluate(`(() => { const { doc, selection } = view().state; const { head } = selection.main;
        return doc.sliceString(0, head) + "|" + doc.sliceString(head); })()`),
    /** A line as it's drawn. */
    shown: (line = 1) => evaluate(`(() => { const s = view().state; const at = view().domAtPos(s.doc.line(${line}).from).node;
        return (at.nodeType === 1 ? at : at.parentElement).closest(".cm-line").innerText; })()`),
    caret: () => evaluate(`(() => { const { head, assoc } = view().state.selection.main; const c = view().coordsAtPos(head, assoc || 1);
        return { x: Math.round(c.left), y: Math.round(c.top) }; })()`),
    /** How far down `word` is drawn. */
    topOf: (word) => evaluate(`Math.round(view().coordsAtPos(view().state.doc.toString().lastIndexOf(${JSON.stringify(word)})).top)`),
    /** The middle of the first element matching `selector` (with `text`). */
    async middle(selector, text) {
      const box = await evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => ${text === undefined} || e.textContent === ${JSON.stringify(text ?? "")}); if (!el) return null;
        const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (!box) throw new Error(`nothing matches ${selector} ${text ?? ""}`);
      return box;
    },
  };
}

try {
  browser = await launch();
  console.log(`WebKitGTK ${browser.version}\n`);
  const editor = editorIn(browser);
  for (const { name, run } of selected) {
    try {
      await run(editor);
      const errors = await editor.evaluate("page.errors");
      if (errors.length) throw new Error(`errors in the page: ${errors.join("; ")}`);
      console.log(`  ok    ${name}`);
    } catch (error) {
      failed++;
      fs.mkdirSync(shots, { recursive: true });
      const shot = path.join(shots, `${name.replace(/\W+/g, "-")}.png`);
      const saved = await browser.screenshot().then((png) => fs.writeFileSync(shot, png)).then(() => true, () => false);
      console.log(`  FAIL  ${name}\n${String(error.message).replace(/^/gm, "        ")}${saved ? `\n        ${shot}` : ""}`);
    }
  }
  console.log(`\n${selected.length - failed} passed, ${failed} failed`);
} finally {
  await stop();
}
process.exit(failed ? 1 : 0);
