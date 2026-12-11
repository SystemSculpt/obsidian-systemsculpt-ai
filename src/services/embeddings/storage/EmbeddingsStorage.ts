
import type { EmbeddingRootRecord, EmbeddingVector } from '../types';
import { buildVectorId } from "../utils/vectorId";
import { normalizeInPlace } from '../utils/vector';
import {
  isManagedNamespace,
  MANAGED_EMBEDDING_FAMILY_PREFIX,
  parseManagedNamespace,
} from "../utils/namespace";
import { SemanticMatrix } from "../search/SemanticMatrix";
import { LOCAL_EMPTY_EMBEDDING_NAMESPACE } from "../LocalEmptyEmbeddingMarker";
import { toError } from "../../../utils/errors";
import { normalizeVaultRelativePath } from "../../../utils/vaultPathUtils";

const DB_NAME_PREFIX = "SystemSculptEmbeddings";
const SEARCH_MATRIX_IDLE_MS = 5 * 60_000;
const SEARCH_MATRIX_PAGE_SIZE = 512;
const DB_VERSION = 11;
const STORE_NAME = 'embeddings';
const STATE_STORE_NAME = "semantic_state";

export class EmbeddingsStorageBlockedError extends Error {
  constructor() {
    super("Restart Obsidian to finish updating the semantic index.");
    this.name = "EmbeddingsStorageBlockedError";
  }
}

export class EmbeddingsStorage {
  public static buildDbName(vaultInstanceId: string): string {
    const id = String(vaultInstanceId || "").trim();
    if (!id) {
      throw new Error("EmbeddingsStorage requires a vaultInstanceId to scope IndexedDB per vault.");
    }
    return `${DB_NAME_PREFIX}::${id}`;
  }

  private db: IDBDatabase | null = null;
  private cache: Map<string, EmbeddingRootRecord> = new Map();
  private initialized = false;
  private closed = false;
  private blockedOpen = false;
  private pathsSet: Set<string> = new Set();
  private portableChanges = { all: false, paths: new Set<string>() };
  private readonly searchMatrices = new Map<string, SearchMatrixEntry>();
  private searchMatrixReleaseTimer: number | null = null;
  private revision = 0;

  constructor(private readonly dbName: string) {}

  public async countVectors(): Promise<number> {
    if (!this.db) throw new Error("Database not initialized");
    return await new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.count();
      req.onsuccess = () => resolve(typeof req.result === "number" ? req.result : 0);
      req.onerror = () => reject(toError(req.error, "IndexedDB request failed."));
    });
  }

  private normalizeDirPrefix(dir: string): string {
    const path = normalizeVaultRelativePath(dir, { trim: false, preserveCharacters: true });
    return path ? `${path}/` : "";
  }

  private parseChunkIdFromId(id: string): number {
    const raw = String(id || "");
    const idx = raw.lastIndexOf("#");
    if (idx < 0) return 0;
    const parsed = parseInt(raw.slice(idx + 1), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  private cacheRoot(vector: EmbeddingVector): void {
    const { vector: _vector, ...root } = vector;
    this.cache.set(vector.id, root);
  }

  getRevision(): number {
    return this.revision;
  }

  private notePortableChange(paths: Iterable<string> | "all"): void {
    if (paths === "all") {
      this.portableChanges.all = true;
      return;
    }
    for (const path of paths) if (path) this.portableChanges.paths.add(path);
  }

  takePortableChanges(): { all: boolean; paths: string[] } {
    const taken = { all: this.portableChanges.all, paths: [...this.portableChanges.paths] };
    this.portableChanges = { all: false, paths: new Set() };
    return taken;
  }

  private refreshPathsCache(): void {
    this.pathsSet.clear();
    for (const vector of this.cache.values()) {
      if (vector?.path) {
        this.pathsSet.add(vector.path);
      }
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.closed) throw new Error("Embeddings storage is closed.");
    if (this.blockedOpen) throw new EmbeddingsStorageBlockedError();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const request = indexedDB.open(this.dbName, DB_VERSION);
      request.onerror = () => {
        this.blockedOpen = false;
        fail(toError(request.error, "IndexedDB request failed."));
      };
      request.onblocked = () => {
        this.blockedOpen = true;
        fail(new EmbeddingsStorageBlockedError());
      };
      request.onsuccess = () => {
        this.blockedOpen = false;
        const db = request.result;
        if (this.closed) {
          db.close();
          fail(new Error("Embeddings storage is closed."));
          return;
        }
        db.onversionchange = () => this.closeConnection();
        this.db = db;
        this.initialized = true;
        settled = true;
        resolve();
      };
      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        const transaction = (event.target as IDBOpenDBRequest).transaction!;

        if (!db.objectStoreNames.contains(STATE_STORE_NAME)) {
          db.createObjectStore(STATE_STORE_NAME);
        }

        let store: IDBObjectStore;
        if (db.objectStoreNames.contains(STORE_NAME)) {
          const existing = transaction.objectStore(STORE_NAME);
          if (existing.keyPath !== "id") {
            db.deleteObjectStore(STORE_NAME);
            store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          } else {
            store = existing;
          }
        } else {
          store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }

        if (!store.indexNames.contains("by_path")) store.createIndex("by_path", "path", { unique: false });
        if (!store.indexNames.contains("by_namespace")) {
          store.createIndex("by_namespace", "metadata.namespace", { unique: false });
        }
      };
    });
  }

  async loadEmbeddings(): Promise<void> {
    if (!this.db) throw new Error('Database not initialized');

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      this.cache.clear();
      this.pathsSet.clear();
      const request = store.openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (typeof cursor.primaryKey === "string" && this.parseChunkIdFromId(cursor.primaryKey) === 0) {
          const rootRequest = store.get(cursor.primaryKey);
          rootRequest.onsuccess = () => {
            const vector = rootRequest.result as EmbeddingVector | undefined;
            if (vector && (vector.chunkId ?? this.parseChunkIdFromId(vector.id)) === 0) {
              this.cacheRoot(vector);
              if (vector.path) this.pathsSet.add(vector.path);
            }
          };
          rootRequest.onerror = () => reject(toError(rootRequest.error, "IndexedDB request failed."));
        }
        cursor.continue();
      };
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(toError(transaction.error, "IndexedDB transaction failed."));
      transaction.onabort = () => reject(toError(transaction.error, "IndexedDB root loading aborted."));
    });
  }

  async storeVectors(vectors: EmbeddingVector[]): Promise<void> {
    await this.putVectors(vectors, true);
  }

  private async putVectors(vectors: EmbeddingVector[], trackPortable: boolean): Promise<void> {
    if (!this.db || vectors.length === 0) return;

    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = this.db!.transaction([STORE_NAME], 'readwrite');
      } catch (error) {
        reject(toError(error, "IndexedDB initialization failed."));
        return;
      }

      const store = transaction.objectStore(STORE_NAME);

      for (const vector of vectors) {
        store.put(vector);
      }

      transaction.oncomplete = () => {
        for (const vector of vectors) {
          const chunkId = typeof vector.chunkId === "number"
            ? vector.chunkId
            : this.parseChunkIdFromId(vector.id);
          if (chunkId === 0) {
            this.cacheRoot(vector);
            if (vector.path) this.pathsSet.add(vector.path);
          }
        }
        if (trackPortable) this.notePortableChange(vectors.map((vector) => vector.path));
        this.patchSearchMatrices({ kind: "reset" });
        resolve();
      };
      transaction.onerror = () => reject(toError(transaction.error, "IndexedDB transaction failed."));
      transaction.onabort = () =>
        reject(transaction.error || new Error('IndexedDB transaction aborted while storing vectors.'));
    });
  }

  async publishPath(
    path: string,
    namespace: string,
    vectors: EmbeddingVector[],
  ): Promise<void> {
    if (!this.db) return;
    const root = vectors.find((vector) => vector.chunkId === 0);
    const ids = new Set(vectors.map((vector) => vector.id));
    if (
      !path
      || !isManagedNamespace(namespace)
      || vectors.length < 1
      || ids.size !== vectors.length
      || !root
      || root.metadata.complete !== true
      || vectors.some((vector) => (
        vector.path !== path
        || vector.metadata.namespace !== namespace
        || vector.id !== buildVectorId(namespace, path, vector.chunkId ?? this.parseChunkIdFromId(vector.id))
      ))
    ) {
      throw new Error("Managed embedding path publication is invalid.");
    }

    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const namespacePrefix = `${namespace}::${path}#`;
      const request = store.index("by_path").getAllKeys(IDBKeyRange.only(path));
      request.onsuccess = () => {
        for (const id of (request.result || []) as string[]) {
          if (id.startsWith(namespacePrefix) || id.startsWith("systemsculpt:local-empty:")) {
            store.delete(id);
          }
        }
        for (const vector of vectors) store.put(vector);
      };
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      tx.oncomplete = () => {
        for (const [id, vector] of this.cache) {
          if (
            vector.path === path
            && (id.startsWith(namespacePrefix) || id.startsWith("systemsculpt:local-empty:"))
          ) {
            this.cache.delete(id);
          }
        }
        this.cacheRoot(root);
        this.pathsSet.add(path);
        this.notePortableChange([path]);
        this.patchSearchMatrices({ kind: "publish", path, namespace, vectors });
        resolve();
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB path publication aborted."));
    });
  }

  async touchPath(
    path: string,
    namespace: string,
    revision: Readonly<{ mtime: number; title: string }>,
  ): Promise<boolean> {
    if (!this.db || !path || !namespace) return false;
    return new Promise<boolean>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let root: EmbeddingVector | null = null;
      const request = store.index("by_path").getAll(IDBKeyRange.only(path));
      request.onsuccess = () => {
        for (const vector of (request.result || []) as EmbeddingVector[]) {
          if (vector.metadata?.namespace !== namespace) continue;
          const updated: EmbeddingVector = {
            ...vector,
            metadata: { ...vector.metadata, mtime: revision.mtime, title: revision.title },
          };
          store.put(updated);
          if ((updated.chunkId ?? this.parseChunkIdFromId(updated.id)) === 0) root = updated;
        }
      };
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      tx.oncomplete = () => {
        if (root) this.cacheRoot(root);
        resolve(root !== null);
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB path touch aborted."));
    });
  }

  async replacePath(path: string, vectors: EmbeddingVector[]): Promise<void> {
    if (!this.db) return;
    if (
      !path
      || vectors.some((vector) => vector.path !== path)
      || new Set(vectors.map((vector) => vector.id)).size !== vectors.length
    ) {
      throw new Error("Embedding path replacement is invalid.");
    }
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const request = store.index("by_path").getAllKeys(IDBKeyRange.only(path));
      request.onsuccess = () => {
        for (const id of (request.result || []) as string[]) store.delete(id);
        for (const vector of vectors) store.put(vector);
      };
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      tx.oncomplete = () => {
        for (const [id, vector] of this.cache) {
          if (vector.path === path) this.cache.delete(id);
        }
        for (const vector of vectors) {
          if ((vector.chunkId ?? this.parseChunkIdFromId(vector.id)) === 0) {
            this.cacheRoot(vector);
          }
        }
        if (vectors.length > 0) this.pathsSet.add(path);
        else this.pathsSet.delete(path);
        this.notePortableChange([path]);
        this.patchSearchMatrices({ kind: "replace", path, vectors });
        resolve();
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB path replacement aborted."));
    });
  }

  async getVectorsByPath(path: string): Promise<EmbeddingVector[]> {
    if (!this.db) return [];
    return new Promise((resolve, reject) => {
      try {
        const tx = this.db!.transaction([STORE_NAME], 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const index = store.index('by_path');
        const req = index.getAll(IDBKeyRange.only(path));
        req.onsuccess = () => {
          const items = (req.result || []) as EmbeddingVector[];
          for (const v of items) {
            if ((v.chunkId ?? this.parseChunkIdFromId(v.id)) === 0) this.cacheRoot(v);
          }
          resolve(items);
        };
        req.onerror = () => reject(toError(req.error, "IndexedDB request failed."));
      } catch {
        resolve([]);
      }
    });
  }

  listRoots(): IterableIterator<EmbeddingRootRecord> {
    return this.cache.values();
  }

  getVectorSync(id: string): EmbeddingRootRecord | null {
    return this.cache.get(id) || null;
  }

  public peekCurrentManagedNamespace(): string | null {
    if (this.cache.size === 0) return null;

    type Candidate = {
      namespace: string;
      completeRoots: number;
      incompleteRoots: number;
      latestCompleteMtime: number;
      latestMtime: number;
      roots: number;
    };
    const stats = new Map<string, Candidate>();

    for (const v of this.cache.values()) {
      const ns = typeof v?.metadata?.namespace === "string" ? v.metadata.namespace : "";
      if (!isManagedNamespace(ns)) continue;

      const chunkId = typeof v.chunkId === "number" ? v.chunkId : this.parseChunkIdFromId(v.id);
      if (chunkId !== 0) continue;

      const mtime = typeof v.metadata?.mtime === "number" ? v.metadata.mtime : 0;
      const complete = v.metadata?.complete === true && v.metadata?.partial !== true;
      let entry = stats.get(ns);
      if (!entry) {
        entry = {
          namespace: ns,
          completeRoots: 0,
          incompleteRoots: 0,
          latestCompleteMtime: 0,
          latestMtime: 0,
          roots: 0,
        };
        stats.set(ns, entry);
      }
      entry.roots += 1;
      if (complete) {
        entry.completeRoots += 1;
        if (mtime > entry.latestCompleteMtime) entry.latestCompleteMtime = mtime;
      } else {
        entry.incompleteRoots += 1;
      }
      if (mtime > entry.latestMtime) entry.latestMtime = mtime;
    }

    if (stats.size === 0) return null;

    let best: Candidate | null = null;
    for (const entry of stats.values()) {
      if (entry.completeRoots === 0) continue;
      if (!best) {
        best = entry;
        continue;
      }
      if (entry.completeRoots > best.completeRoots) {
        best = entry;
        continue;
      }
      if (entry.completeRoots === best.completeRoots && entry.incompleteRoots < best.incompleteRoots) {
        best = entry;
        continue;
      }
      if (
        entry.completeRoots === best.completeRoots
        && entry.incompleteRoots === best.incompleteRoots
        && entry.latestCompleteMtime > best.latestCompleteMtime
      ) {
        best = entry;
        continue;
      }
      if (
        entry.completeRoots === best.completeRoots
        && entry.incompleteRoots === best.incompleteRoots
        && entry.latestCompleteMtime === best.latestCompleteMtime
        && entry.roots > best.roots
      ) {
        best = entry;
        continue;
      }
      if (
        entry.completeRoots === best.completeRoots
        && entry.incompleteRoots === best.incompleteRoots
        && entry.latestCompleteMtime === best.latestCompleteMtime
        && entry.roots === best.roots
        && entry.namespace.localeCompare(best.namespace) < 0
      ) {
        best = entry;
      }
    }

    return best?.namespace ?? null;
  }

  public peekLatestManagedNamespace(): string | null {
    let latest: { namespace: string; createdAt: number } | null = null;
    for (const vector of this.cache.values()) {
      const namespace = vector?.metadata?.namespace;
      if (!isManagedNamespace(namespace) || vector.metadata.complete !== true) continue;
      const chunkId = typeof vector.chunkId === "number" ? vector.chunkId : this.parseChunkIdFromId(vector.id);
      if (chunkId !== 0) continue;
      const createdAt = typeof vector.metadata.createdAt === "number" ? vector.metadata.createdAt : 0;
      if (
        !latest
        || createdAt > latest.createdAt
        || (createdAt === latest.createdAt && namespace.localeCompare(latest.namespace) < 0)
      ) {
        latest = { namespace, createdAt };
      }
    }
    return latest?.namespace ?? null;
  }

  public listRootNamespaces(): string[] {
    const namespaces = new Set<string>();
    for (const vector of this.cache.values()) {
      const namespace = vector?.metadata?.namespace;
      if (typeof namespace === "string" && namespace) namespaces.add(namespace);
    }
    return [...namespaces].sort();
  }

  public listManagedRootNamespaces(): string[] {
    const namespaces = new Set<string>();
    for (const vector of this.cache.values()) {
      const namespace = typeof vector?.metadata?.namespace === "string"
        ? vector.metadata.namespace
        : "";
      if (!isManagedNamespace(namespace)) continue;
      const chunkId = typeof vector.chunkId === "number"
        ? vector.chunkId
        : this.parseChunkIdFromId(vector.id);
      if (chunkId === 0) namespaces.add(namespace);
    }
    return [...namespaces].sort();
  }

  async getAllVectors(): Promise<EmbeddingVector[]> {
    if (!this.db) return [];
    return await new Promise<EmbeddingVector[]>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result || []) as EmbeddingVector[]);
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
    });
  }

  async importVectors(vectors: EmbeddingVector[]): Promise<{ imported: number }> {
    if (vectors.length === 0) return { imported: 0 };
    await this.putVectors(vectors, false);
    return { imported: vectors.length };
  }

  async readPaths(paths: readonly string[]): Promise<EmbeddingVector[]> {
    if (!this.db || paths.length === 0) return [];
    return new Promise<EmbeddingVector[]>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const index = tx.objectStore(STORE_NAME).index("by_path");
      const records: EmbeddingVector[] = [];
      for (const path of paths) {
        const request = index.getAll(IDBKeyRange.only(path));
        request.onsuccess = () => {
          for (const record of (request.result || []) as EmbeddingVector[]) records.push(record);
        };
        request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      }
      tx.oncomplete = () => resolve(records);
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
    });
  }

  async readRecords(ids: readonly string[]): Promise<EmbeddingVector[]> {
    if (!this.db || ids.length === 0) return [];
    return new Promise<EmbeddingVector[]>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const store = tx.objectStore(STORE_NAME);
      const records: EmbeddingVector[] = [];
      for (const id of ids) {
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result) records.push(request.result as EmbeddingVector);
        };
        request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
      }
      tx.oncomplete = () => resolve(records);
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
    });
  }

  async getSearchMatrix(namespace: string): Promise<SemanticMatrix | null> {
    const dimensions = parseManagedNamespace(namespace)?.dimensions;
    if (!this.db || !dimensions) return null;
    let entry = this.searchMatrices.get(namespace);
    if (!entry) {
      entry = { matrix: null, building: null, pendingPaths: new Set(), invalidated: false, lastUsedAt: 0 };
      this.searchMatrices.set(namespace, entry);
    }
    entry.lastUsedAt = Date.now();
    this.scheduleSearchMatrixRelease();
    if (entry.matrix) return entry.matrix;
    const building = entry;
    building.building ??= this.buildSearchMatrix(namespace, dimensions, building)
      .finally(() => { building.building = null; });
    return building.building;
  }

  releaseSearchMatrices(): void {
    for (const entry of this.searchMatrices.values()) entry.invalidated = true;
    this.searchMatrices.clear();
    if (this.searchMatrixReleaseTimer !== null) window.clearTimeout(this.searchMatrixReleaseTimer);
    this.searchMatrixReleaseTimer = null;
  }

  private scheduleSearchMatrixRelease(): void {
    if (this.searchMatrixReleaseTimer !== null) window.clearTimeout(this.searchMatrixReleaseTimer);
    this.searchMatrixReleaseTimer = window.setTimeout(() => {
      this.searchMatrixReleaseTimer = null;
      const cutoff = Date.now() - SEARCH_MATRIX_IDLE_MS;
      for (const [namespace, entry] of this.searchMatrices) {
        if (entry.lastUsedAt <= cutoff && !entry.building) this.searchMatrices.delete(namespace);
      }
      if (this.searchMatrices.size > 0) this.scheduleSearchMatrixRelease();
    }, SEARCH_MATRIX_IDLE_MS);
  }

  private async buildSearchMatrix(
    namespace: string,
    dimensions: number,
    entry: SearchMatrixEntry,
  ): Promise<SemanticMatrix | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!this.db || this.searchMatrices.get(namespace) !== entry) return null;
      entry.invalidated = false;
      entry.pendingPaths.clear();
      const matrix = new SemanticMatrix(dimensions, await this.countNamespace(namespace) + 16);
      const prefix = `${namespace}::`;
      let lower: IDBKeyRange = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      for (;;) {
        const page = await this.readPage(lower, SEARCH_MATRIX_PAGE_SIZE);
        for (const record of page) {
          if (record.metadata?.namespace !== namespace || record.metadata.isEmpty === true) continue;
          if (!(record.vector instanceof Float32Array)) continue;
          matrix.appendRows(record.path, [{ chunkId: record.chunkId ?? this.parseChunkIdFromId(record.id), vector: record.vector }]);
        }
        if (entry.invalidated || page.length < SEARCH_MATRIX_PAGE_SIZE) break;
        lower = IDBKeyRange.bound(page[page.length - 1].id, `${prefix}\uffff`, true);
      }
      while (!entry.invalidated && entry.pendingPaths.size > 0) {
        const paths = [...entry.pendingPaths];
        entry.pendingPaths.clear();
        const records = await this.readPaths(paths);
        if (entry.invalidated) break;
        for (const path of paths) {
          matrix.upsertPath(path, records
            .filter((record) => record.path === path && record.metadata?.namespace === namespace && record.metadata.isEmpty !== true)
            .map((record) => ({ chunkId: record.chunkId ?? this.parseChunkIdFromId(record.id), vector: record.vector })));
        }
      }
      if (entry.invalidated) continue;
      if (this.searchMatrices.get(namespace) !== entry) return null;
      entry.matrix = matrix;
      return matrix;
    }
    return null;
  }

  private countNamespace(namespace: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const request = tx.objectStore(STORE_NAME).index("by_namespace").count(IDBKeyRange.only(namespace));
      request.onsuccess = () => resolve(typeof request.result === "number" ? request.result : 0);
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
    });
  }

  private readPage(range: IDBKeyRange, count: number): Promise<EmbeddingVector[]> {
    return new Promise<EmbeddingVector[]>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const request = tx.objectStore(STORE_NAME).getAll(range, count);
      request.onsuccess = () => resolve((request.result || []) as EmbeddingVector[]);
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
    });
  }

  private patchSearchMatrices(event: SearchMatrixPatch): void {
    this.revision += 1;
    for (const [namespace, entry] of this.searchMatrices) {
      const matrix = entry.matrix;
      if (event.kind === "reset") {
        entry.invalidated = true;
        this.searchMatrices.delete(namespace);
        continue;
      }
      if (!matrix) {
        if (event.kind === "publish" || event.kind === "replace" || event.kind === "remove") {
          entry.pendingPaths.add(event.path);
        } else if (event.kind === "rename") {
          entry.pendingPaths.add(event.from);
          entry.pendingPaths.add(event.to);
        } else {
          entry.invalidated = true;
        }
        continue;
      }
      switch (event.kind) {
        case "publish":
          if (event.namespace === namespace) {
            matrix.upsertPath(event.path, event.vectors
              .filter((vector) => vector.metadata.isEmpty !== true)
              .map((vector) => ({ chunkId: vector.chunkId ?? this.parseChunkIdFromId(vector.id), vector: vector.vector })));
          }
          break;
        case "replace":
          matrix.upsertPath(event.path, event.vectors
            .filter((vector) => vector.metadata.namespace === namespace && vector.metadata.isEmpty !== true)
            .map((vector) => ({ chunkId: vector.chunkId ?? this.parseChunkIdFromId(vector.id), vector: vector.vector })));
          break;
        case "remove":
          matrix.removePath(event.path);
          break;
        case "rename":
          matrix.renamePath(event.from, event.to);
          break;
        case "renamePrefix":
          matrix.renamePrefix(event.from, event.to);
          break;
        case "removePrefix":
          matrix.removePrefix(event.prefix);
          break;
      }
    }
  }

  async clear(): Promise<void> {
    if (!this.db) return;

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.clear();

      request.onsuccess = () => {
        this.cache.clear();
        this.pathsSet.clear();
        this.notePortableChange("all");
        this.patchSearchMatrices({ kind: "reset" });
        resolve();
      };

      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
    });
  }

  close(): void {
    this.closed = true;
    this.closeConnection();
  }

  private closeConnection(): void {
    this.db?.close();
    this.db = null;
    this.initialized = false;
    this.releaseSearchMatrices();
  }

  getDistinctPaths(): string[] {
    return Array.from(this.pathsSet);
  }

  async readState<T>(key: string): Promise<T | null> {
    if (!this.db || !key) return null;
    return await new Promise<T | null>((resolve, reject) => {
      const tx = this.db!.transaction([STATE_STORE_NAME], "readonly");
      const request = tx.objectStore(STATE_STORE_NAME).get(key);
      request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
      request.onerror = () => reject(toError(request.error, "IndexedDB request failed."));
    });
  }

  async writeState<T>(key: string, value: T): Promise<void> {
    if (!this.db || !key) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STATE_STORE_NAME], "readwrite");
      tx.objectStore(STATE_STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
    });
  }

  async deleteState(key: string): Promise<void> {
    if (!this.db || !key) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STATE_STORE_NAME], "readwrite");
      tx.objectStore(STATE_STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
    });
  }

  async removeIds(ids: Iterable<string>): Promise<void> {
    if (!this.db) return;
    const toRemove = Array.from(ids).filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (toRemove.length === 0) return;

    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      for (const id of toRemove) {
        store.delete(id);
      }

      tx.oncomplete = () => {
        for (const id of toRemove) this.cache.delete(id);
        this.refreshPathsCache();
        this.notePortableChange("all");
        this.patchSearchMatrices({ kind: "reset" });
        resolve();
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB vector removal aborted."));
    });
  }

  async removeByPath(path: string): Promise<number> {
    if (!this.db) return 0;
    return new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      let removed = 0;
      const req = store.index('by_path').getAllKeys(IDBKeyRange.only(path));
      req.onsuccess = () => {
        for (const key of (req.result || []) as string[]) {
          store.delete(key);
          removed += 1;
        }
      };
      req.onerror = () => reject(toError(req.error, "IndexedDB request failed."));
      tx.oncomplete = () => {
        for (const [id, vector] of this.cache) {
          if (vector.path === path) this.cache.delete(id);
        }
        this.pathsSet.delete(path);
        if (removed > 0) {
          this.notePortableChange([path]);
          this.patchSearchMatrices({ kind: "remove", path });
        }
        resolve(removed);
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB path deletion aborted."));
    });
  }

  async renameByPath(oldPath: string, newPath: string, newTitle?: string): Promise<number> {
    if (!this.db) return 0;
    if (!oldPath || !newPath || oldPath === newPath) return 0;
    return new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const updates: EmbeddingVector[] = [];
      const req = store.index('by_path').getAll(IDBKeyRange.only(oldPath));
      req.onsuccess = () => {
        for (const vector of (req.result || []) as EmbeddingVector[]) {
          const chunkId = typeof vector.chunkId === 'number' ? vector.chunkId : this.parseChunkIdFromId(vector.id);
          const namespace = typeof vector.metadata?.namespace === "string" ? vector.metadata.namespace : "";
          if (!namespace) {
            store.delete(vector.id);
            continue;
          }
          const updated: EmbeddingVector = {
            ...vector,
            id: buildVectorId(namespace, newPath, chunkId),
            path: newPath,
            chunkId,
            metadata: newTitle ? { ...vector.metadata, title: newTitle } : vector.metadata,
          };
          updates.push(updated);
          store.delete(vector.id);
          store.put(updated);
        }
      };
      req.onerror = () => reject(toError(req.error, "IndexedDB request failed."));
      tx.oncomplete = () => {
        for (const [id, vector] of this.cache) if (vector.path === oldPath) this.cache.delete(id);
        for (const vector of updates) {
          if ((vector.chunkId ?? this.parseChunkIdFromId(vector.id)) === 0) this.cacheRoot(vector);
        }
        this.pathsSet.delete(oldPath);
        if (updates.length > 0) {
          this.pathsSet.add(newPath);
          this.notePortableChange([oldPath, newPath]);
          this.patchSearchMatrices({ kind: "rename", from: oldPath, to: newPath });
        }
        resolve(updates.length);
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB path rename aborted."));
    });
  }

  async renameByDirectory(oldDir: string, newDir: string): Promise<number> {
    if (!this.db) return 0;
    const oldPrefix = this.normalizeDirPrefix(oldDir);
    const newPrefix = this.normalizeDirPrefix(newDir);
    if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return 0;

    return new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const range = IDBKeyRange.bound(oldPrefix, `${oldPrefix}\uffff`);
      const deletedRootIds: string[] = [];
      const updatedRoots: EmbeddingVector[] = [];
      const touchedPaths = new Set<string>();
      let visited = 0;

      tx.oncomplete = () => {
        for (const id of deletedRootIds) this.cache.delete(id);
        for (const vector of updatedRoots) this.cacheRoot(vector);
        this.refreshPathsCache();
        this.notePortableChange(touchedPaths);
        if (visited > 0) this.patchSearchMatrices({ kind: "renamePrefix", from: oldPrefix, to: newPrefix });
        resolve(visited);
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB directory rename aborted."));

      const cursorRequest = store.index("by_path").openCursor(range);
      cursorRequest.onerror = () => reject(toError(cursorRequest.error, "IndexedDB cursor failed."));
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const value = cursor.value as EmbeddingVector;
        const currentId = String(cursor.primaryKey);
        const namespace = typeof value.metadata?.namespace === "string" ? value.metadata.namespace : "";
        const chunkId = typeof value.chunkId === "number"
          ? value.chunkId
          : this.parseChunkIdFromId(value.id);
        store.delete(cursor.primaryKey);
        visited += 1;
        touchedPaths.add(value.path);
        if (namespace) {
          const relativePath = (value.path || "").slice(oldPrefix.length);
          const newPath = `${newPrefix}${relativePath}`;
          touchedPaths.add(newPath);
          const updated: EmbeddingVector = {
            ...value,
            id: buildVectorId(namespace, newPath, chunkId),
            path: newPath,
            chunkId,
          };
          store.put(updated);
          if (chunkId === 0) updatedRoots.push(updated);
        }
        if (chunkId === 0) deletedRootIds.push(currentId);
        cursor.continue();
      };
    });
  }

  async removeByDirectory(dir: string): Promise<number> {
    const prefix = this.normalizeDirPrefix(dir);
    return prefix ? this.removeIndexedPrefix("by_path", prefix) : 0;
  }

  async removeCurrentManagedGeneration(): Promise<void> {
    await this.removeIndexedPrefix("by_namespace", MANAGED_EMBEDDING_FAMILY_PREFIX);
  }

  async listStoredNamespaces(): Promise<string[]> {
    if (!this.db) return [];
    return new Promise<string[]>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const namespaces: string[] = [];
      const request = tx.objectStore(STORE_NAME).index("by_namespace").openKeyCursor(null, "nextunique");
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        namespaces.push(String(cursor.key));
        cursor.continue();
      };
      request.onerror = () => reject(toError(request.error, "IndexedDB cursor failed."));
      tx.oncomplete = () => resolve(namespaces);
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
    });
  }

  async retainNamespaces(keepManaged: ReadonlySet<string> | null): Promise<number> {
    const doomed = (await this.listStoredNamespaces()).filter((namespace) => (
      namespace !== LOCAL_EMPTY_EMBEDDING_NAMESPACE
      && !(isManagedNamespace(namespace) && (keepManaged === null || keepManaged.has(namespace)))
    ));
    let removed = 0;
    for (const namespace of doomed) {
      removed += await this.removeIndexedRange("by_namespace", IDBKeyRange.only(namespace));
    }
    return removed;
  }

  private removeIndexedPrefix(
    indexName: "by_path" | "by_namespace",
    prefix: string,
  ): Promise<number> {
    return this.removeIndexedRange(indexName, IDBKeyRange.bound(prefix, `${prefix}\uffff`), prefix);
  }

  private async removeIndexedRange(
    indexName: "by_path" | "by_namespace",
    range: IDBKeyRange,
    prefix: string | null = null,
  ): Promise<number> {
    if (!this.db) return 0;
    return new Promise<number>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const deletedRootIds: string[] = [];
      const removedPaths = new Set<string>();
      let removed = 0;
      tx.oncomplete = () => {
        for (const id of deletedRootIds) this.cache.delete(id);
        this.refreshPathsCache();
        if (removed > 0) {
          this.notePortableChange(indexName === "by_path" ? removedPaths : "all");
          this.patchSearchMatrices(indexName === "by_path" && prefix !== null
            ? { kind: "removePrefix", prefix }
            : { kind: "reset" });
        }
        resolve(removed);
      };
      tx.onerror = () => reject(toError(tx.error, "IndexedDB transaction failed."));
      tx.onabort = () => reject(toError(tx.error, "IndexedDB transaction aborted."));
      const request = store.index(indexName).openKeyCursor(range);
      request.onerror = () => reject(toError(request.error, "IndexedDB cursor failed."));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const id = String(cursor.primaryKey);
        if (this.cache.has(id)) deletedRootIds.push(id);
        if (indexName === "by_path") removedPaths.add(String(cursor.key));
        store.delete(cursor.primaryKey);
        removed += 1;
        cursor.continue();
      };
    });
  }

  async purgeCorruptedVectors(): Promise<{
    removedCount: number;
    correctedCount: number;
    removedPaths: string[];
    correctedPaths: string[];
  }> {
    if (this.cache.size === 0) {
      return { removedCount: 0, correctedCount: 0, removedPaths: [], correctedPaths: [] };
    }

    const removedIds: string[] = [];
    const correctedVectors: EmbeddingVector[] = [];
    const removedPaths = new Set<string>();
    const correctedPaths = new Set<string>();

    const rootIds = [...this.cache.keys()];
    const PAGE = 500;
    for (let start = 0; start < rootIds.length; start += PAGE) {
      const pageIds = rootIds.slice(start, start + PAGE);
      const stored = new Map((await this.readRecords(pageIds)).map((record) => [record.id, record]));
      for (const id of pageIds) {
        const vector = stored.get(id);
        if (!vector || typeof vector !== 'object') {
          removedIds.push(id);
          continue;
        }

        const path = typeof vector.path === 'string' ? vector.path : '';
        if (!path) {
          removedIds.push(id);
          continue;
        }

        if (!(vector.vector instanceof Float32Array)) {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        let invalidNumber = false;
        for (const value of vector.vector) {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            invalidNumber = true;
            break;
          }
        }
        if (invalidNumber) {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        const metadata = vector.metadata;
        if (!metadata || typeof metadata !== 'object') {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        if (typeof metadata.contentHash !== 'string' || metadata.contentHash.length === 0) {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        if (typeof metadata.namespace !== 'string' || metadata.namespace.length === 0) {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        const dimension = vector.vector.length;
        if (dimension === 0 && metadata.isEmpty !== true) {
          removedIds.push(id);
          removedPaths.add(path);
          continue;
        }

        const EPSILON = 0.015;
        let correctedVector: Float32Array | null = null;
        const dimensionChanged = typeof metadata.dimension !== 'number'
          || metadata.dimension <= 0
          || metadata.dimension !== dimension;

        if (metadata.isEmpty !== true) {
          let sumSq = 0;
          for (let index = 0; index < vector.vector.length; index += 1) {
            const value = vector.vector[index];
            sumSq += value * value;
          }
          const norm = Math.sqrt(sumSq);
          if (!Number.isFinite(norm) || Math.abs(norm - 1) > EPSILON) {
            correctedVector = new Float32Array(vector.vector);
            if (!normalizeInPlace(correctedVector)) {
              removedIds.push(id);
              removedPaths.add(path);
              continue;
            }
          }
        }

        if (dimensionChanged || correctedVector) {
          correctedVectors.push({
            ...vector,
            vector: correctedVector ?? vector.vector,
            metadata: { ...metadata, dimension },
          });
          correctedPaths.add(path);
        }
      }
    }

    if (removedIds.length > 0) {
      await this.removeIds(removedIds);
    }

    if (correctedVectors.length > 0) {
      await this.storeVectors(correctedVectors);
    }

    return {
      removedCount: removedIds.length,
      correctedCount: correctedVectors.length,
      removedPaths: Array.from(removedPaths),
      correctedPaths: Array.from(correctedPaths),
    };
  }
}

interface SearchMatrixEntry {
  matrix: SemanticMatrix | null;
  building: Promise<SemanticMatrix | null> | null;
  pendingPaths: Set<string>;
  invalidated: boolean;
  lastUsedAt: number;
}

type SearchMatrixPatch =
  | { kind: "publish"; path: string; namespace: string; vectors: readonly EmbeddingVector[] }
  | { kind: "replace"; path: string; vectors: readonly EmbeddingVector[] }
  | { kind: "remove"; path: string }
  | { kind: "rename"; from: string; to: string }
  | { kind: "renamePrefix"; from: string; to: string }
  | { kind: "removePrefix"; prefix: string }
  | { kind: "reset" };
