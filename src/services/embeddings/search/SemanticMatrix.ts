
import { quantizeInt8Into } from "../utils/quantization";

export interface SemanticMatrixCandidate {
  path: string;
  chunkId: number;
  score: number;
}

export interface SemanticMatrixSearchOptions {
  signal?: AbortSignal;
  minScore?: number;
  rowsPerSlice?: number;
}

const DEFAULT_MIN_SCORE = 0.1;
const DEFAULT_ROWS_PER_SLICE = 2_048;

function yieldToEventLoop(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: number | undefined;
    const finish = () => {
      if (typeof timer !== "undefined") window.clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    timer = window.setTimeout(finish, 0);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function insertTop(top: SemanticMatrixCandidate[], candidate: SemanticMatrixCandidate, limit: number): void {
  if (top.length >= limit && candidate.score <= top[top.length - 1].score) return;
  let low = 0;
  let high = top.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (top[middle].score > candidate.score) low = middle + 1;
    else high = middle;
  }
  top.splice(low, 0, candidate);
  if (top.length > limit) top.pop();
}

export class SemanticMatrix {
  private codes: Int8Array;
  private scales: Float32Array;
  private rowSlot: Int32Array;
  private rowChunk: Int32Array;
  private rowCount = 0;
  private liveRows = 0;
  private readonly slotPaths: string[] = [];
  private readonly slotGenerations: number[] = [];
  private readonly slotByPath = new Map<string, number>();
  private readonly rowsBySlot = new Map<number, number[]>();
  private readonly freeSlots: number[] = [];

  constructor(readonly dimensions: number, initialRows = 64) {
    const capacity = Math.max(1, initialRows);
    this.codes = new Int8Array(capacity * dimensions);
    this.scales = new Float32Array(capacity);
    this.rowSlot = new Int32Array(capacity);
    this.rowChunk = new Int32Array(capacity);
  }

  get size(): number {
    return this.liveRows;
  }

  get byteLength(): number {
    return this.codes.byteLength + this.scales.byteLength + this.rowSlot.byteLength + this.rowChunk.byteLength;
  }

  upsertPath(path: string, chunks: ReadonlyArray<{ chunkId: number; vector: Float32Array }>): void {
    this.removePath(path);
    this.appendRows(path, chunks);
  }

  appendRows(path: string, chunks: ReadonlyArray<{ chunkId: number; vector: Float32Array }>): void {
    const usable = chunks.filter((chunk) => chunk.vector.length === this.dimensions);
    if (usable.length === 0) return;
    let slot = this.slotByPath.get(path);
    if (slot === undefined) {
      slot = this.freeSlots.pop() ?? this.slotPaths.length;
      this.slotPaths[slot] = path;
      this.slotGenerations[slot] = (this.slotGenerations[slot] ?? 0) + 1;
      this.slotByPath.set(path, slot);
    }
    const rows = this.rowsBySlot.get(slot) ?? [];
    this.ensureCapacity(this.rowCount + usable.length);
    for (const chunk of usable) {
      const row = this.rowCount;
      this.scales[row] = quantizeInt8Into(chunk.vector, this.codes, row * this.dimensions);
      this.rowSlot[row] = slot;
      this.rowChunk[row] = chunk.chunkId;
      rows.push(row);
      this.rowCount += 1;
      this.liveRows += 1;
    }
    this.rowsBySlot.set(slot, rows);
  }

  removePath(path: string): void {
    const slot = this.slotByPath.get(path);
    if (slot === undefined) return;
    for (const row of this.rowsBySlot.get(slot) ?? []) {
      this.rowSlot[row] = -1;
      this.liveRows -= 1;
    }
    this.rowsBySlot.delete(slot);
    this.slotByPath.delete(path);
    this.slotPaths[slot] = "";
    this.freeSlots.push(slot);
    if (this.rowCount > 1_024 && this.liveRows < this.rowCount / 2) this.compact();
  }

  renamePath(oldPath: string, newPath: string): void {
    const slot = this.slotByPath.get(oldPath);
    if (slot === undefined || oldPath === newPath) return;
    this.removePath(newPath);
    this.slotByPath.delete(oldPath);
    this.slotByPath.set(newPath, slot);
    this.slotPaths[slot] = newPath;
    this.slotGenerations[slot] = (this.slotGenerations[slot] ?? 0) + 1;
  }

  renamePrefix(oldPrefix: string, newPrefix: string): void {
    for (const path of [...this.slotByPath.keys()]) {
      if (path.startsWith(oldPrefix)) this.renamePath(path, `${newPrefix}${path.slice(oldPrefix.length)}`);
    }
  }

  removePrefix(prefix: string): void {
    for (const path of [...this.slotByPath.keys()]) {
      if (path.startsWith(prefix)) this.removePath(path);
    }
  }

  async search(
    queries: readonly Float32Array[],
    limit: number,
    isEligible: (path: string) => boolean,
    options: SemanticMatrixSearchOptions = {},
  ): Promise<SemanticMatrixCandidate[][]> {
    const empty = () => queries.map(() => [] as SemanticMatrixCandidate[]);
    const k = Math.max(0, Math.floor(limit));
    const usable = queries.filter((query) => query.length === this.dimensions);
    if (k === 0 || usable.length === 0 || options.signal?.aborted) return empty();

    const decidedGeneration: number[] = [];
    const eligibleSlots: boolean[] = [];
    const eligible = (slot: number): boolean => {
      const generation = this.slotGenerations[slot];
      if (decidedGeneration[slot] !== generation) {
        decidedGeneration[slot] = generation;
        eligibleSlots[slot] = isEligible(this.slotPaths[slot]);
      }
      return eligibleSlots[slot];
    };

    const minScore = options.minScore ?? DEFAULT_MIN_SCORE;
    const slice = Math.max(1, options.rowsPerSlice ?? DEFAULT_ROWS_PER_SLICE);
    const dimensions = this.dimensions;
    const tops = queries.map(() => [] as SemanticMatrixCandidate[]);
    for (let start = 0; start < this.rowCount; start += slice) {
      const codes = this.codes;
      const end = Math.min(this.rowCount, start + slice);
      for (let row = start; row < end; row += 1) {
        const slot = this.rowSlot[row];
        if (slot < 0 || !eligible(slot)) continue;
        const offset = row * dimensions;
        const scale = this.scales[row];
        for (let queryIndex = 0; queryIndex < queries.length; queryIndex += 1) {
          const query = queries[queryIndex];
          if (query.length !== dimensions) continue;
          let sum = 0;
          for (let index = 0; index < dimensions; index += 1) sum += query[index] * codes[offset + index];
          const score = sum * scale;
          if (score > minScore) {
            insertTop(tops[queryIndex], { path: this.slotPaths[slot], chunkId: this.rowChunk[row], score }, k);
          }
        }
      }
      if (end < this.rowCount) {
        const rowsBefore = this.rowCount;
        await yieldToEventLoop(options.signal);
        if (options.signal?.aborted) return empty();
        if (this.rowCount < rowsBefore) return this.search(queries, limit, isEligible, options);
      }
    }
    return options.signal?.aborted ? empty() : tops;
  }

  private ensureCapacity(rows: number): void {
    const capacity = this.scales.length;
    if (rows <= capacity) return;
    const next = Math.max(rows, Math.ceil(capacity * 1.25) + 16);
    const codes = new Int8Array(next * this.dimensions);
    codes.set(this.codes.subarray(0, this.rowCount * this.dimensions));
    this.codes = codes;
    this.scales = this.grow(this.scales, next) as Float32Array;
    this.rowSlot = this.grow(this.rowSlot, next) as Int32Array;
    this.rowChunk = this.grow(this.rowChunk, next) as Int32Array;
  }

  private grow(array: Float32Array | Int32Array, length: number): Float32Array | Int32Array {
    const next = array instanceof Float32Array ? new Float32Array(length) : new Int32Array(length);
    next.set(array.subarray(0, this.rowCount));
    return next;
  }

  private compact(): void {
    let write = 0;
    const dimensions = this.dimensions;
    this.rowsBySlot.clear();
    for (let read = 0; read < this.rowCount; read += 1) {
      const slot = this.rowSlot[read];
      if (slot < 0) continue;
      if (write !== read) {
        this.codes.copyWithin(write * dimensions, read * dimensions, (read + 1) * dimensions);
        this.scales[write] = this.scales[read];
        this.rowSlot[write] = slot;
        this.rowChunk[write] = this.rowChunk[read];
      }
      const rows = this.rowsBySlot.get(slot);
      if (rows) rows.push(write);
      else this.rowsBySlot.set(slot, [write]);
      write += 1;
    }
    this.rowCount = write;
  }
}
