import type { DataAdapter } from "obsidian";
import { desktopHost } from "../../platform/desktopOnly";
import { hasHostCapability } from "../../platform/hostCapabilities";

export type StudioDocumentPublication = {fileStamp: string | null};

async function localFile(adapter: DataAdapter, path: string) {
  const desktop = adapter as DataAdapter & {getBasePath?: () => string};
  if (!hasHostCapability("local-filesystem") || typeof desktop.getBasePath !== "function") return null;
  const [fs, paths] = await Promise.all([desktopHost.fs(), desktopHost.path()]);
  const fullPath = paths.resolve(desktop.getBasePath(), path);
  const root = paths.resolve(desktop.getBasePath());
  if (!fullPath.startsWith(`${root}${paths.sep}`)) throw new Error("Studio path is outside the vault.");
  return {fs, paths, fullPath};
}

function fileStampOf(stat: {mtimeMs: number; size: number}): string | null {
  return Number.isInteger(stat.mtimeMs) ? null : `${stat.mtimeMs}:${stat.size}`;
}

export async function studioDocumentFileStamp(adapter: DataAdapter, path: string): Promise<string | null> {
  try {
    const local = await localFile(adapter, path);
    return local ? fileStampOf(await local.fs.stat(local.fullPath)) : null;
  } catch { return null; }
}

export async function writeStudioDocumentAtomically(adapter: DataAdapter, path: string, expected: string, next: string, expectedFileStamp?: string): Promise<StudioDocumentPublication | false> {
  if (expected === next) return {fileStamp: expectedFileStamp ?? null};
  const local = await localFile(adapter, path);
  if (local) {
    const {fs, paths, fullPath} = local;
    const unchanged = async () => (expectedFileStamp !== undefined && fileStampOf(await fs.stat(fullPath)) === expectedFileStamp)
      || await fs.readFile(fullPath, "utf8") === expected;
    const temporary = paths.join(paths.dirname(fullPath), `.${paths.basename(fullPath)}.${window.crypto.randomUUID()}.tmp`);
    try {
      if (!await unchanged()) return false;
      const file = await fs.open(temporary, "wx", 0o600);
      let fileStamp: string | null;
      try { await file.writeFile(next, "utf8"); await file.sync(); fileStamp = fileStampOf(await file.stat()); } finally { await file.close(); }
      if (!await unchanged()) return false;
      await fs.rename(temporary, fullPath);
      return {fileStamp};
    } finally { await fs.rm(temporary, {force: true}); }
  }
  let matched = false;
  await adapter.process(path, current => {if (current !== expected) return current; matched = true; return next;});
  return matched ? {fileStamp: null} : false;
}
