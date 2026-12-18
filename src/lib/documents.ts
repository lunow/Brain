import { readFile, writeFile } from "@/lib/tauri-commands";
import { readSettledFile } from "@/lib/readSettledFile";
import { DocumentStore } from "@/lib/documentStore";

/** The app's one document store: every open file's text goes through it. */
export const documents = new DocumentStore({ read: readFile, readSettled: readSettledFile, write: writeFile }, () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
});

/** Table cells, in markdown and CSV alike, hand their text over when they
 *  lose focus, which doesn't happen when they're taken off the page or the
 *  window goes away. Call before either. */
export function commitActiveEdit() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[data-document-editor]") && !active.classList.contains("cm-content")) {
    active.blur();
  }
}
