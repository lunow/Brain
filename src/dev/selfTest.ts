import { queryClient } from "@/lib/queryClient";
import { documents } from "@/lib/documents";
import { addRootFolder } from "@/lib/tauri-commands";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";

/**
 * Dev-only: drives the real app through opening, switching and typing into
 * files, and reports to node_modules/.cache/selftest.log. Run by
 * scripts/selftest.sh, which sets VITE_BRAIN_SELFTEST to a scratch folder
 * holding first.md and second.md, gives the app a workspace list of its own
 * (BRAIN_WORKSPACE_STORE) and checks what ended up on disk.
 *
 * The page's localStorage is shared with ordinary dev runs: it's put back
 * as it was before the result goes out.
 */

export const TYPED = "Typed by the self-test.";

const report = (line: string) =>
  fetch("/__selftest", { method: "POST", body: `${new Date().toISOString()} ${line}` }).catch(() => {});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, check: () => boolean, ms = 8000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

/** The editor on screen, if it shows `marker`. */
function editorShowing(marker: string) {
  const view = useUiStore.getState().activeEditorView;
  return !!view && view.dom.isConnected && view.state.doc.toString().includes(marker);
}

async function openAndHold(path: string, marker: string) {
  useWorkspaceStore.getState().selectFile(path);
  await waitFor(`${path} shows in the editor`, () => editorShowing(marker));
  // What broke once: the editor showed for a frame, then the file closed
  // under it and the selection went back to nothing.
  await sleep(1500);
  const selected = useWorkspaceStore.getState().selectedFilePath;
  if (selected !== path) throw new Error(`${path} closed again (selected: ${selected})`);
  if (!editorShowing(marker)) throw new Error(`${path} left the editor`);
  if (!documents.state(path).loaded) throw new Error(`${path} no longer loaded`);
}

export async function runSelfTest(dir: string) {
  const saved = JSON.stringify(Object.entries(localStorage));
  const first = `${dir}/first.md`;
  const second = `${dir}/second.md`;
  const steps: string[] = [];
  const step = async (name: string, run: () => Promise<void>) => {
    await run();
    steps.push(name);
    void report(`ok ${name}`);
  };
  try {
    void report(`start ${dir}`);
    await step("add the folder", async () => {
      await addRootFolder(dir);
      await queryClient.invalidateQueries({ queryKey: ["workspaceRoots"] });
      useWorkspaceStore.getState().selectFolder(dir);
    });
    await step("open a file", () => openAndHold(first, "First file"));
    await step("switch to another file", () => openAndHold(second, "Second file"));
    await step("switch back", () => openAndHold(first, "First file"));
    await step("type and save", async () => {
      const view = useUiStore.getState().activeEditorView!;
      view.dispatch({ changes: { from: view.state.doc.length, insert: `\n${TYPED}\n` }, userEvent: "input.type" });
      await waitFor("the edit reaches the server", () => documents.state(first).unsaved);
      await waitFor("the edit is saved", () => !documents.state(first).unsaved);
    });
    await step("a new folder is named right away", async () => {
      if (!useUiStore.getState().fileListVisible) useUiStore.setState({ fileListVisible: true });
      const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="New folder"]');
      await waitFor("the New folder button", () => !!button());
      button()!.click();
      const input = () => document.querySelector<HTMLInputElement>("[data-tree-row] input");
      await waitFor("the new folder's name is selected for typing", () => {
        const el = input();
        return !!el && document.activeElement === el && el.selectionEnd === "New Folder".length;
      });
      document.execCommand("insertText", false, "Named");
      input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await waitFor("the folder has its new name", () =>
        [...document.querySelectorAll("[data-tree-row]")].some((row) => !row.querySelector("input") && row.textContent === "Named"),
      );
      if (useWorkspaceStore.getState().selectedFilePath !== first) throw new Error("the open file was closed");
    });
    await step("still responsive", async () => {
      const started = performance.now();
      await sleep(200);
      const late = performance.now() - started - 200;
      if (late > 500) throw new Error(`timers ran ${Math.round(late)}ms late`);
    });
    restore(saved);
    await report(`PASS ${steps.length} steps`);
  } catch (error) {
    restore(saved);
    await report(`FAIL after [${steps.join(", ")}]: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function restore(saved: string) {
  try {
    localStorage.clear();
    for (const [key, value] of JSON.parse(saved) as [string, string][]) localStorage.setItem(key, value);
  } catch {
    // Not worth failing the run over.
  }
}
