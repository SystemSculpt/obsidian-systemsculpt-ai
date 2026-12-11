import * as obsidian from "../../../node_modules/obsidian";

export * from "../../../node_modules/obsidian";

export declare class TFile extends obsidian.TFile {
  constructor(init?: {
    path?: string;
    name?: string;
    extension?: string;
    stat?: Partial<obsidian.FileStats>;
  });
}

export declare class TFolder extends obsidian.TFolder {
  constructor(init?: { path?: string; children?: obsidian.TAbstractFile[] });
}

export declare class WorkspaceLeaf extends obsidian.WorkspaceLeaf {
  constructor(app?: obsidian.App);
}

export declare class FileSystemAdapter extends obsidian.FileSystemAdapter {
  constructor(basePath?: string);
}

export declare class MarkdownView extends obsidian.MarkdownView {
  constructor(leaf?: obsidian.WorkspaceLeaf);
}

export declare class Plugin extends obsidian.Plugin {
  constructor(app?: obsidian.App, manifest?: obsidian.PluginManifest);
}
