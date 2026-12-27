import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFile, createFolder, deleteEntry, duplicateEntry, moveEntry, renameEntry } from "@/lib/tauri-commands";
import { documents } from "@/lib/documents";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";
import { announceRelocation } from "./useWindowSync";

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : path;
}

/** Renames, moves or deletes an entry with its unsaved text taken care of and
 *  the selection following along. */
function relocate(path: string, operation: () => Promise<string | null>) {
  return documents.relocate(path, operation, (newPath) => {
    const { repointPath, forgetPath } = useWorkspaceStore.getState();
    if (newPath === null) forgetPath(path);
    else repointPath(path, newPath);
    announceRelocation(path, newPath);
  });
}

/**
 * Centralizes CRUD mutations + their cache invalidation and selection-state
 * syncing, so the tree and the file list (which both act on the same
 * filesystem entries) don't duplicate this bookkeeping.
 */
export function useFileOperations() {
  const queryClient = useQueryClient();
  // Selection is read imperatively inside the callbacks rather than
  // subscribed to. Every row of the Content tree calls this hook, so
  // subscribing to selectedFilePath/selectedFolderPath re-rendered the whole
  // tree on every file selection — a few hundred rows per click, purely so
  // that a mutation's onSuccess could compare against the current selection.
  // The store actions below are stable references and are safe to subscribe.
  const selectFile = useWorkspaceStore((s) => s.selectFile);
  const startRename = useWorkspaceStore((s) => s.startRename);
  const stopRename = useWorkspaceStore((s) => s.stopRename);

  /** A new file opens straight into an inline rename, since naming it is
   *  almost always the first thing wanted. The input lives in the file
   *  list's row, so only start one when that column is on screen —
   *  otherwise it would pop up unasked the next time the column is shown. */
  function selectAndRenameNew(path: string) {
    selectFile(path);
    if (useUiStore.getState().fileListVisible) startRename(path);
  }

  function invalidateDir(dir: string) {
    queryClient.invalidateQueries({ queryKey: ["dirChildren", dir] });
    queryClient.invalidateQueries({ queryKey: ["markdownFiles", dir] });
  }

  const createFileMutation = useMutation({
    mutationFn: (parentDir: string) => createFile(parentDir, "Untitled"),
    onSuccess: (entry, parentDir) => {
      invalidateDir(parentDir);
      selectAndRenameNew(entry.path);
    },
  });

  const createCsvMutation = useMutation({
    mutationFn: (parentDir: string) => createFile(parentDir, "Untitled.csv"),
    onSuccess: (entry, parentDir) => {
      invalidateDir(parentDir);
      selectAndRenameNew(entry.path);
    },
  });

  const createFolderMutation = useMutation({
    mutationFn: (parentDir: string) => createFolder(parentDir, "New Folder"),
    onSuccess: (_entry, parentDir) => invalidateDir(parentDir),
  });

  const renameMutation = useMutation({
    mutationFn: ({ path, newName }: { path: string; newName: string }) => relocate(path, () => renameEntry(path, newName)),
    onSuccess: (_newPath, { path }) => {
      invalidateDir(parentDirOf(path));
      stopRename();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (path: string) =>
      relocate(path, async () => {
        await deleteEntry(path);
        return null;
      }),
    onSuccess: (_result, path) => {
      invalidateDir(parentDirOf(path));
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({ srcPath, destDir }: { srcPath: string; destDir: string }) =>  relocate(srcPath, () => moveEntry(srcPath, destDir)),
    onSuccess: (_newPath, { srcPath, destDir }) => {
      invalidateDir(parentDirOf(srcPath));
      invalidateDir(destDir);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: async (path: string) => {
      // The copy is made from the file, so the file has to be current.
      await documents.flush(path);
      return duplicateEntry(path);
    },
    onSuccess: (entry, path) => {
      invalidateDir(parentDirOf(path));
      selectFile(entry.path);
    },
  });

  return {
    createFileMutation,
    createCsvMutation,
    createFolderMutation,
    renameMutation,
    deleteMutation,
    moveMutation,
    duplicateMutation,
  };
}
