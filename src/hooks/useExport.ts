import type { ExportKind } from "@/components/editor/ExportMenu";
import { documents } from "@/lib/documents";
import { pickSaveLocation, readFile, writeBinaryFile } from "@/lib/tauri-commands";

function baseName(filePath: string): string {
  const withoutDir = filePath.split("/").pop() ?? filePath;
  return withoutDir.replace(/\.[^./]+$/, "");
}

function dirName(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? "" : filePath.slice(0, idx);
}

async function exportPdf(filePath: string) {
  const name = baseName(filePath);
  const defaultPath = `${dirName(filePath)}/${name}.pdf`;
  const target = await pickSaveLocation(defaultPath, "pdf", "PDF");
  if (!target) return;

  const content = documents.text(filePath) ?? (await readFile(filePath));
  // Loaded on first use: jsPDF is large, and most sessions export nothing.
  const { markdownToPdfBytes } = await import("@/lib/markdownToPdf");
  const bytes = markdownToPdfBytes(content, name);
  await writeBinaryFile(target, bytes);
}

/** Puts the file's markdown source on the system clipboard as plain text. */
async function exportClipboard(filePath: string) {
  const content = documents.text(filePath) ?? (await readFile(filePath));
  await navigator.clipboard.writeText(content);
}

/**
 * Centralizes the export action so both the editor toolbar's ExportMenu and
 * the Cmd+K command palette trigger the same code path.
 * TODO: wire up Word/Publish export — currently a placeholder.
 */
export function useExport() {
  function requestExport(kind: ExportKind, filePath: string | null) {
    if (!filePath) return;
    if (kind === "pdf") {
      exportPdf(filePath).catch((err) => console.error("PDF export failed", err));
      return;
    }
    if (kind === "clipboard") {
      exportClipboard(filePath).catch((err) => console.error("Copy to clipboard failed", err));
      return;
    }
    console.log("export", kind, filePath);
  }

  return { requestExport };
}
