import { App, FileSystemAdapter, TFolder } from "obsidian";
import SystemSculptPlugin from "../../main";
import { isMissingPathError } from "../../utils/errors";

export type StorageLocationType =
  | 'settings'
  | 'diagnostics';

export interface StorageOperationResult {
  success: boolean;
  error?: string;
  path?: string;
}

export class StorageManager {
  private app: App;
  private plugin: SystemSculptPlugin;
  
  private hiddenBasePath: string = '.systemsculpt';
  
  private initialized: boolean = false;
  private initializationPromise: Promise<void> | null = null;
  private initializedBasePath: string | null = null;
  
  private createdDirectories: Set<string> = new Set<string>();

  private diagnosticsWriteGate: (() => Promise<void>) | null = null;
  
  constructor(app: App, plugin: SystemSculptPlugin) {
    this.app = app;
    this.plugin = plugin;
  }

  private isUnloading(): boolean {
    return this.plugin?.isPluginUnloading?.() === true;
  }

  setDiagnosticsWriteGate(gate: (() => Promise<void>) | null): void {
    this.diagnosticsWriteGate = gate;
  }

  private async passWriteGate(type: StorageLocationType): Promise<void> {
    if (type !== "diagnostics" || !this.diagnosticsWriteGate) return;
    try {
      await this.diagnosticsWriteGate();
    } catch {
      // empty
    }
  }

  async initialize(): Promise<void> {
    const currentBasePath = this.getAdapterBasePath();

    if (this.initialized) {
      const moved = this.initializedBasePath !== null
        && currentBasePath !== null
        && this.initializedBasePath !== currentBasePath;
      if (!moved) {
        return;
      }
      this.resetInitializationState();
    }
    
    if (this.initializationPromise) {
      return this.initializationPromise;
    }
    
    this.initializationPromise = this._initialize();
    
    try {
      await this.initializationPromise;
      this.initialized = true;
      this.initializedBasePath = currentBasePath;
    } finally {
      this.initializationPromise = null;
    }
  }
  
  private async _initialize(): Promise<void> {
    await this.ensureDirectory(this.hiddenBasePath);
  }

  async ensureLocation(type: StorageLocationType): Promise<void> {
    await this.initialize();
    await this.ensureDirectory(this.getPath(type), type === 'diagnostics');
  }

  private getAdapterBasePath(): string | null {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      return null;
    }
    try {
      return adapter.getBasePath();
    } catch {
      return null;
    }
  }

  private resetInitializationState(): void {
    this.initialized = false;
    this.initializedBasePath = null;
    this.createdDirectories.clear();
  }

  private async mutateInLocation(
    type: StorageLocationType,
    mutate: () => Promise<boolean>
  ): Promise<boolean> {
    await this.ensureLocation(type);
    try {
      return await mutate();
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error;
      }
      this.resetInitializationState();
      await this.ensureLocation(type);
      return mutate();
    }
  }
  
  isInitialized(): boolean {
    return this.initialized;
  }
  
  getPath(type: StorageLocationType, ...subPath: string[]): string {
    const basePath = `${this.hiddenBasePath}/${type}`;
    return subPath.length > 0 ? `${basePath}/${subPath.join('/')}` : basePath;
  }
  
  async ensureDirectory(path: string, createMarker: boolean = false): Promise<void> {
    if (this.isUnloading()) {
      return;
    }

    const normalizedPath = path.replace(/\\/g, '/');
    
    if (this.createdDirectories.has(normalizedPath)) {
      return;
    }
    
    try {
      const pathParts = normalizedPath.split('/');
      if (pathParts.length > 1) {
        const parentPath = pathParts.slice(0, -1).join('/');
        if (parentPath) {
          await this.ensureDirectory(parentPath);
        }
      }
      
      const exists = await this.app.vault.adapter.exists(normalizedPath);
      const folderExists = this.app.vault.getAbstractFileByPath(normalizedPath) instanceof TFolder;
      
      if (!exists || !folderExists) {
        if (this.isUnloading()) {
          return;
        }
        await this.app.vault.createFolder(normalizedPath);
      }

      if (createMarker) {
        const markerPath = `${normalizedPath}/.folder`;
        const markerExists = await this.app.vault.adapter.exists(markerPath);
        if (!markerExists) {
          if (this.isUnloading()) {
            return;
          }
          await this.app.vault.adapter.write(
            markerPath,
            "This file helps Obsidian recognize the directory."
          );
        }
      }
      
      this.createdDirectories.add(normalizedPath);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("already exists")) {
        throw error;
      } else {
        this.createdDirectories.add(normalizedPath);
      }
    }
  }
  
  async writeFile(
    type: StorageLocationType, 
    fileName: string, 
    data: string | object
  ): Promise<StorageOperationResult> {
    if (this.isUnloading()) {
      return { success: false, error: "plugin-unloading" };
    }

    try {
      await this.passWriteGate(type);

      const path = this.getPath(type, fileName);
      
      const content = typeof data === 'string' ? data : JSON.stringify(data, null, 2);

      const written = await this.mutateInLocation(type, async () => {
        if (this.isUnloading()) {
          return false;
        }
        await this.app.vault.adapter.write(path, content);
        return true;
      });

      return written ? { success: true, path } : { success: false, error: "plugin-unloading" };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { success: false, error: errorMessage };
    }
  }

  async appendToFile(
    type: StorageLocationType,
    fileName: string,
    data: string
  ): Promise<StorageOperationResult> {
    if (this.isUnloading()) {
      return { success: false, error: "plugin-unloading" };
    }

    try {
      await this.passWriteGate(type);

      const path = this.getPath(type, fileName);
      const payload = data.endsWith('\n') ? data : `${data}\n`;
      const adapter = this.app.vault.adapter;

      const written = await this.mutateInLocation(type, async () => {
        const exists = await adapter.exists(path);

        if (this.isUnloading()) {
          return false;
        }

        if (!exists) {
          await adapter.write(path, payload);
        } else {
          await adapter.append(path, payload);
        }
        return true;
      });

      return written ? { success: true, path } : { success: false, error: "plugin-unloading" };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { success: false, error: errorMessage };
    }
  }
  
  async readFile<T = unknown>(
    type: StorageLocationType, 
    fileName: string, 
    parseJson: boolean = false
  ): Promise<T | string | null> {
    try {
      const content = await this.app.vault.adapter.read(this.getPath(type, fileName));
      
      if (parseJson) {
        return JSON.parse(content) as T;
      }
      
      return content;
    } catch {
      return null;
    }
  }
  
  async deleteFile(
    type: StorageLocationType, 
    fileName: string
  ): Promise<StorageOperationResult> {
    const path = this.getPath(type, fileName);
    try {
      await this.app.vault.adapter.remove(path);
      return { success: true, path };
    } catch (error) {
      if (isMissingPathError(error)) {
        return { success: true, path };
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { success: false, error: errorMessage };
    }
  }
  
  async listFiles(
    type: StorageLocationType, 
    subPath: string = ''
  ): Promise<string[]> {
    try {
      const path = subPath ? this.getPath(type, subPath) : this.getPath(type);

      const files = await this.app.vault.adapter.list(path);
      
      return files.files.map(f => f.split('/').pop() || '');
    } catch {
      return [];
    }
  }
}
