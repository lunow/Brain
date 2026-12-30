import { page } from "./backend";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { FileEditor } from "@/components/editor/FileEditor";
import { useApplyFontScale } from "@/hooks/useApplyFontScale";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { writeFileLanguage } from "@/lib/language";
import { queryClient } from "@/lib/queryClient";
import { useUiStore, type WidthPreset } from "@/stores/ui";
import { useWorkspaceStore } from "@/stores/workspace";
import "@/styles/reset.css";
import "@/styles/tokens.css";
import "@/styles/tokens/typography.css";
import "@/styles/typography.css";

/** The app's editor pane and shortcuts, without the columns around it. */
function Editor() {
  useGlobalShortcuts();
  useApplyFontScale();
  return <FileEditor />;
}

const width = (new URLSearchParams(location.search).get("width") ?? "normal") as WidthPreset;
useUiStore.setState({ writingMode: "write", widthPreset: width });
useWorkspaceStore.getState().selectFile("/a.md");

/** For the scenarios (run.mjs). */
Object.assign(window, {
  page,
  view: () => useUiStore.getState().activeEditorView,
  openFile: (path: string) => useWorkspaceStore.getState().selectFile(path),
  refetchWorkspaces: () => queryClient.invalidateQueries({ queryKey: ["workspaceRoots"] }),
  writeFileLanguage,
  currentFile: () => useWorkspaceStore.getState().selectedFilePath,
});

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <Editor />
  </QueryClientProvider>,
);
