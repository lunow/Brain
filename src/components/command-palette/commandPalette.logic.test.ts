import { describe, expect, it } from "vitest";
import { buildCommands, buildResultGroups, type CommandContext, type FileResult, type FolderResult } from "./commandPalette.logic";

function ctx(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    treeVisible: true,
    fileListVisible: true,
    rightSidebarVisible: true,
    createFile: () => {},
    createFolder: () => {},
    addRoot: () => {},
    renameFile: () => {},
    setWritingMode: () => {},
    toggleTreeVisible: () => {},
    toggleFileListVisible: () => {},
    toggleRightSidebarVisible: () => {},
    openInNewWindow: () => {},
    customColorsEnabled: false,
    toggleCustomColors: () => {},
    openSettings: () => {},
    setWidthPreset: () => {},
    requestExport: () => {},
    ...overrides,
  };
}

describe("buildCommands", () => {
  it("labels toggle commands by current visibility", () => {
    const commands = buildCommands(ctx({ treeVisible: true, fileListVisible: false, rightSidebarVisible: true }));
    expect(commands.find((c) => c.id === "toggle-folders")?.label).toBe("Hide Workspaces");
    expect(commands.find((c) => c.id === "toggle-files")?.label).toBe("Show Content");
    expect(commands.find((c) => c.id === "toggle-sidebar")?.label).toBe("Hide Sidebar");
  });
});

describe("buildResultGroups", () => {
  const folder: FolderResult = { type: "folder", name: "notes", path: "/root/notes", rootPath: "/root" };
  const rootFolder: FolderResult = { type: "folder", name: "root", path: "/root", rootPath: "/root" };
  const file: FileResult = { type: "file", name: "todo.md", path: "/root/notes/todo.md", rootPath: "/root" };

  it("hides New File/New Folder when no folder is selected", () => {
    const groups = buildResultGroups({
      query: "",
      commands: buildCommands(ctx()),
      navIndex: undefined,
      selectedFolderPath: null,
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: true,
    });
    const createIds = groups.find((g) => g.label === "Create")?.items.map((i) => (i.type === "command" ? i.id : i));
    expect(createIds).not.toContain("new-file");
    expect(createIds).not.toContain("new-folder");
    expect(createIds).toContain("add-root");
  });

  it("hides Export commands when no file is selected", () => {
    const groups = buildResultGroups({
      query: "",
      commands: buildCommands(ctx()),
      navIndex: undefined,
      selectedFolderPath: "/root",
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: true,
    });
    expect(groups.find((g) => g.label === "Export")).toBeUndefined();
  });

  it("hides rename-file when no file is selected, shows it otherwise", () => {
    const params = {
      query: "",
      commands: buildCommands(ctx()),
      navIndex: undefined,
      selectedFolderPath: "/root",
      writingMode: "write" as const,
      treeVisible: true,
    };
    const idsFor = (selectedFilePath: string | null) =>
      buildResultGroups({ ...params, selectedFilePath })
        .find((g) => g.label === "Create")
        ?.items.map((i) => (i.type === "command" ? i.id : i));
    expect(idsFor(null)).not.toContain("rename-file");
    expect(idsFor("/root/a.md")).toContain("rename-file");
  });

  it("hides toggle-sidebar in the modes with no right sidebar", () => {
    const sidebarGroups = (writingMode: "ideate" | "explore" | "write" | "review") =>
      buildResultGroups({
        query: "sidebar",
        commands: buildCommands(ctx()),
        navIndex: undefined,
        selectedFolderPath: null,
        selectedFilePath: null,
        writingMode,
        treeVisible: true,
      });
    expect(sidebarGroups("write").find((g) => g.label === "View")).toBeUndefined();
    expect(sidebarGroups("explore").find((g) => g.label === "View")).toBeUndefined();
    expect(sidebarGroups("ideate").find((g) => g.label === "View")).toBeDefined();
    expect(sidebarGroups("review").find((g) => g.label === "View")).toBeDefined();
  });

  it("shows only root folders when the query is empty", () => {
    const groups = buildResultGroups({
      query: "",
      commands: [],
      navIndex: { folders: [rootFolder, folder], files: [file] },
      selectedFolderPath: null,
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: true,
    });
    const folders = groups.find((g) => g.label === "Folders")?.items;
    expect(folders).toEqual([rootFolder]);
    expect(groups.find((g) => g.label === "Files")).toBeUndefined();
  });

  it("ranks and returns matching folders and files for a query", () => {
    const groups = buildResultGroups({
      query: "todo",
      commands: [],
      navIndex: { folders: [rootFolder, folder], files: [file] },
      selectedFolderPath: null,
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: true,
    });
    expect(groups.find((g) => g.label === "Folders")).toBeUndefined();
    expect(groups.find((g) => g.label === "Files")?.items).toEqual([file]);
  });

  it("with Workspaces hidden, offers only the open workspace's files and no folders", () => {
    const other: FileResult = { type: "file", name: "todo.md", path: "/other/todo.md", rootPath: "/other" };
    const lookalike: FileResult = { type: "file", name: "todo.md", path: "/root2/todo.md", rootPath: "/root2" };
    const groups = buildResultGroups({
      query: "todo",
      commands: [],
      navIndex: { folders: [rootFolder, folder], files: [file, other, lookalike] },
      selectedFolderPath: "/root",
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: false,
    });
    expect(groups).toEqual([{ label: "Files", items: [file] }]);
  });

  it("with Workspaces shown, offers files from every workspace", () => {
    const other: FileResult = { type: "file", name: "todo.md", path: "/other/todo.md", rootPath: "/other" };
    const groups = buildResultGroups({
      query: "todo",
      commands: [],
      navIndex: { folders: [], files: [file, other] },
      selectedFolderPath: "/root",
      selectedFilePath: null,
      writingMode: "write",
      treeVisible: true,
    });
    expect(groups.find((g) => g.label === "Files")?.items).toEqual([file, other]);
  });
});
