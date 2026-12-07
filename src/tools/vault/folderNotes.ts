import { App, TFile, TFolder } from "obsidian";


export function resolveFolderNotePath(app: App, requestedPath: string): string | null {
  if (!requestedPath.endsWith(".md")) return null;

  const withoutExt = requestedPath.slice(0, -3);
  if (!withoutExt) return null;

  const lastSlash = withoutExt.lastIndexOf("/");
  const noteName = lastSlash >= 0 ? withoutExt.slice(lastSlash + 1) : withoutExt;
  if (!noteName) return null;

  const candidatePath = `${withoutExt}/${noteName}.md`;
  if (candidatePath === requestedPath) return null;

  const folder = app.vault.getAbstractFileByPath(withoutExt);
  if (!(folder instanceof TFolder)) return null;

  const candidate = app.vault.getAbstractFileByPath(candidatePath);
  if (!(candidate instanceof TFile)) return null;

  return candidatePath;
}

export function resolveExistingVaultFile(app: App, requestedPath: string): TFile | null {
  const direct = app.vault.getAbstractFileByPath(requestedPath);
  if (direct instanceof TFile) return direct;

  const folderNotePath = resolveFolderNotePath(app, requestedPath);
  if (!folderNotePath) return null;

  const candidate = app.vault.getAbstractFileByPath(folderNotePath);
  return candidate instanceof TFile ? candidate : null;
}
