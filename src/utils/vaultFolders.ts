import { TFile, TFolder, normalizePath, type App } from "obsidian";

export async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
  const normalized = normalizePath(String(folderPath ?? ""));
  if (!normalized || normalized === "/" || normalized === ".") return;

  let current = "";
  for (const segment of normalized.split("/").filter(Boolean)) {
    current = current ? `${current}/${segment}` : segment;
    const node = app.vault.getAbstractFileByPath(current);
    if (node instanceof TFolder) continue;
    if (node instanceof TFile) {
      throw new Error(`Cannot create folder "${current}": a file with that name already exists`);
    }
    await createVaultFolder(app, current);
  }
}

export async function createVaultFolder(app: App, path: string): Promise<void> {
  try {
    await app.vault.createFolder(path);
  } catch (error) {
    if (await isVaultFolder(app, path)) return;
    throw error;
  }
}

/**
 * Whether a folder exists at the path, from the vault tree or, when the tree
 * cannot resolve it (see createVaultFolder), from the adapter.
 * @internal Unit-tested directly.
 */
export async function isVaultFolder(app: App, path: string): Promise<boolean> {
  try {
    if (app.vault.getAbstractFileByPath(path) instanceof TFolder) return true;
    if (!(await app.vault.adapter.exists(path))) return false;
    return (await app.vault.adapter.stat(path))?.type === "folder";
  } catch {
    return false;
  }
}
