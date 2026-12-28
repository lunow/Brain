import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFile, createFolder, duplicateEntry } from "@/lib/tauri-commands";
import { documents } from "@/lib/documents";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : path;
}

/* Renames, moves and deletions go through the document server, which takes
   unsaved text along; the selection follows in every window when the server
   announces it (useWindowSync). */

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

  /** Same for a new folder, whose row is only in the Content column while
   *  that shows its workspace. Created from another workspace's menu, that
   *  workspace is opened first. The open file stays open otherwise. */
  function renameNewFolder(path: string) {
    if (!useUiStore.getState().fileListVisible) return;
    const { selectedFolderPath, selectFolder } = useWorkspaceStore.getState();
    const parentDir = parentDirOf(path);
    if (parentDir !== selectedFolderPath && !parentDir.startsWith(`${selectedFolderPath}/`)) selectFolder(parentDir);
    startRename(path);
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
    onSuccess: (entry, parentDir) => {
      invalidateDir(parentDir);
      renameNewFolder(entry.path);
    },
  });

  const renameMutation = useMutation({
    mutationFn: ({ path, newName }: { path: string; newName: string }) => documents.rename(path, newName),
    onSuccess: (_newPath, { path }) => {
      invalidateDir(parentDirOf(path));
      stopRename();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (path: string) => documents.remove(path),
    onSuccess: (_result, path) => {
      invalidateDir(parentDirOf(path));
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({ srcPath, destDir }: { srcPath: string; destDir: string }) =>  documents.move(srcPath, destDir),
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
