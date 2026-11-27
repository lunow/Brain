import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFile, createFolder, deleteEntry, duplicateEntry, moveEntry, renameEntry } from "@/lib/tauri-commands";
import { useUiStore } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : path;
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
  const selectFolder = useWorkspaceStore((s) => s.selectFolder);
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
    mutationFn: ({ path, newName }: { path: string; newName: string }) => renameEntry(path, newName),
    onSuccess: (newPath, { path }) => {
      invalidateDir(parentDirOf(path));
      const { selectedFilePath, selectedFolderPath, repointPath } = useWorkspaceStore.getState();
      repointPath(path, newPath);
      if (selectedFilePath === path) selectFile(newPath);
      if (selectedFolderPath === path) selectFolder(newPath);
      stopRename();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (path: string) => deleteEntry(path),
    onSuccess: (_result, path) => {
      invalidateDir(parentDirOf(path));
      const { selectedFilePath, selectedFolderPath, forgetPath } = useWorkspaceStore.getState();
      forgetPath(path);
      if (selectedFilePath === path) selectFile(null);
      if (selectedFolderPath === path) selectFolder(null);
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({ srcPath, destDir }: { srcPath: string; destDir: string }) => moveEntry(srcPath, destDir),
    onSuccess: (newPath, { srcPath, destDir }) => {
      invalidateDir(parentDirOf(srcPath));
      invalidateDir(destDir);
      const { selectedFilePath, repointPath } = useWorkspaceStore.getState();
      repointPath(srcPath, newPath);
      if (selectedFilePath === srcPath) selectFile(newPath);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (path: string) => duplicateEntry(path),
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
