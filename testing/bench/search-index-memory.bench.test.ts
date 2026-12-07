import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { App, TFile } from "obsidian";
import { SystemSculptSearchEngine } from "../../src/services/search/SystemSculptSearchEngine";
import { generateVault } from "../../src/services/search/__tests__/fixtures/generatedVault";

const NOTE_COUNT = Number(process.env.SEARCH_BENCH_NOTES ?? 9_000);
const MEDIAN_CHARS = Number(process.env.SEARCH_BENCH_MEDIAN_CHARS ?? 5_200);
const NOW = Date.UTC(2026, 9, 25, 12);
const QUERIES = ["project", "pro", "fr", "e", "orange juice", "weekly review plan", "co-op", "café", "東京", "🚀", "zzzz-not-a-note"];

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

function settledMemory(): number {
  for (let pass = 0; pass < 4; pass += 1) gc();
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
}

function megabytes(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

describe("search index memory benchmark", () => {
  it("reports retained heap for a generated vault", async () => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
    const vault = generateVault({ notes: NOTE_COUNT, seed: 379, now: NOW, medianChars: MEDIAN_CHARS });
    let totalChars = 0;
    for (const file of vault.files) totalChars += vault.read(file).length;

    const app = new App();
    const byPath = new Map(vault.files.map((file) => [file.path, file]));
    let readCache: Map<TFile, string> | null = null;
    const vaultListeners = new Map<string, (file: TFile) => void>();
    const read = (file: TFile) => {
      if (!readCache) return vault.read(file);
      let text = readCache.get(file);
      if (text === undefined) {
        text = vault.read(file);
        readCache.set(file, text);
      }
      return text;
    };
    Object.assign(app.vault, {
      getFiles: () => vault.files,
      cachedRead: async (file: TFile) => read(file),
      getAbstractFileByPath: (path: string) => byPath.get(path) ?? null,
      on: (event: string, listener: (file: TFile) => void) => {
        vaultListeners.set(event, listener);
        return {};
      },
      offref: () => undefined,
    });
    Object.assign(app.workspace, { on: () => ({}), offref: () => undefined });
    const plugin = {
      app,
      settings: {
        embeddingsEnabled: false,
        embeddingsExclusions: { ignoreChatHistory: false, respectObsidianExclusions: false },
      },
    };

    const baseline = settledMemory();
    let engine: SystemSculptSearchEngine | null = new SystemSculptSearchEngine(app as never, plugin as never);
    const buildStart = performance.now();
    await engine.startIndexing();
    const buildMs = performance.now() - buildStart;
    const indexed = settledMemory();

    const queries: Record<string, { ms: number; results: number }> = {};
    readCache = new Map();
    for (const query of QUERIES) {
      await engine.search(query, { mode: "lexical", limit: 30 });
      const start = performance.now();
      const response = await engine.search(query, { mode: "lexical", limit: 30 });
      queries[query] = { ms: Math.round((performance.now() - start) * 10) / 10, results: response.results.length };
    }
    const edited = vault.files[vault.files.length >> 1];
    readCache.delete(edited);
    vaultListeners.get("modify")?.(edited);
    const editStart = performance.now();
    await engine.search("project", { mode: "lexical", limit: 30 });
    const afterEditMs = Math.round((performance.now() - editStart) * 10) / 10;

    readCache = null;
    const afterQueries = settledMemory();

    engine.destroy();
    engine = null;
    const released = settledMemory();

    process.stdout.write(`${JSON.stringify({
      notes: vault.files.length,
      textMB: megabytes(totalChars),
      buildMs: Math.round(buildMs),
      retainedMB: megabytes(indexed - baseline),
      retainedAfterQueriesMB: megabytes(afterQueries - baseline),
      afterDestroyMB: megabytes(released - baseline),
      searchAfterOneEditMs: afterEditMs,
      queries,
    }, null, 2)}\n`);
    expect(indexed).toBeGreaterThan(baseline);
  }, 600_000);
});
