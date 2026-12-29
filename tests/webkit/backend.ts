/**
 * Stands in for the Rust side: one window's document server, keeping texts in
 * memory. Imported before anything that talks to Tauri.
 */
interface Update {
  clientId: string;
  changes: unknown;
}

const callbacks = new Map<number, (event: unknown) => void>();
const listeners: number[] = [];
const versions = new Map<string, number>();
let nextId = 1;

export const page = {
  /** Texts by path; anything else opens empty. */
  files: JSON.parse(sessionStorage.getItem("files") ?? "{}") as Record<string, string>,
  /** Addresses handed to the browser. */
  opened: [] as string[],
  errors: [] as string[],
  /** The language of the one workspace all files are in. */
  language: sessionStorage.getItem("language") ?? undefined,
};
window.addEventListener("error", (e) => page.errors.push(e.message));
window.addEventListener("unhandledrejection", (e) => page.errors.push(String(e.reason)));

const state = (unsaved: boolean) => ({ loaded: true, unsaved, conflict: false, error: null });
const emit = (payload: unknown) => listeners.forEach((id) => callbacks.get(id)?.({ event: "docs://event", id, payload }));

async function invoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const path = args.path as string;
  switch (cmd) {
    case "plugin:event|listen":
      if (args.event === "docs://event") listeners.push(args.handler as number);
      return nextId++;
    case "plugin:opener|open_url":
      page.opened.push(args.url as string);
      return null;
    case "get_workspace_roots":
      return [{ id: "1", path: "/", displayName: "Files", addedAt: 0, language: page.language }];
    case "docs_attention":
      return [];
    case "docs_open":
      versions.set(path, 0);
      return { text: page.files[path] ?? "", version: 0, state: state(false) };
    case "docs_push": {
      const version = versions.get(path) ?? 0;
      if (args.version !== version) return "rejected";
      const updates = args.updates as Update[];
      versions.set(path, version + updates.length);
      setTimeout(() => {
        emit({ kind: "updates", path, version, updates });
        emit({ kind: "state", path, state: state(true) });
      });
      return "accepted";
    }
    default:
      return null;
  }
}

const main = { label: "main", windowLabel: "main" };
Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: main, currentWebview: main },
    invoke,
    transformCallback: (callback: (event: unknown) => void) => {
      callbacks.set(nextId, callback);
      return nextId++;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc: (path: string) => path,
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
});
