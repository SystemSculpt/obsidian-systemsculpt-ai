import type { App, TFile } from "obsidian";

export const READY_PROMPT_LABEL = "Summarize my latest note";

const MIN_NOTE_BYTES = 200;
const MAX_NOTE_BYTES = 100_000;

export type ReadyPromptSources = Readonly<{
  isExcluded: (path: string) => boolean;
  openNote?: TFile | null;
}>;

function qualifies(file: TFile, isExcluded: (path: string) => boolean): boolean {
  return file.extension === "md"
    && !file.path.toLowerCase().endsWith(".excalidraw.md")
    && file.stat.size >= MIN_NOTE_BYTES
    && file.stat.size <= MAX_NOTE_BYTES
    && !isExcluded(file.path);
}

/** @internal Unit-tested directly. The open note when it qualifies, else the most recently edited qualifying note. */
export function latestNote(app: App, sources: ReadyPromptSources): TFile | null {
  if (sources.openNote && qualifies(sources.openNote, sources.isExcluded)) return sources.openNote;
  let latest: TFile | null = null;
  for (const file of app.vault.getMarkdownFiles()) {
    if (!qualifies(file, sources.isExcluded)) continue;
    if (!latest || file.stat.mtime > latest.stat.mtime) latest = file;
  }
  return latest;
}

export function readyPrompt(app: App, sources: ReadyPromptSources): string | null {
  const file = latestNote(app, sources);
  if (!file) return null;
  return `Summarize [[${app.metadataCache.fileToLinktext(file, "", true)}]]`;
}

export function insideFolder(path: string, folder: string): boolean {
  const prefix = folder.trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  const lower = path.toLowerCase();
  return prefix.length > 0 && (lower === prefix || lower.startsWith(`${prefix}/`));
}
