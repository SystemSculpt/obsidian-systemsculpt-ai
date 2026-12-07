import { App, TFile, TFolder, normalizePath } from "obsidian";
import { FindFilesParams, GrepVaultParams } from "../types";
import { FILESYSTEM_LIMITS } from "../constants";
import { estimateTextTokens } from "../../../utils/tokenCounting";
import { SearchResponsePage } from "../SearchResponsePage";
import {
  createLineCalculator,
  validatePath,
  normalizeVaultPath,
  isHiddenSystemPath,
  listAdapterFiles,
  statAdapterPath,
  readAdapterText,
} from "../utils";
import {
  extractSearchTerms,
  calculateScore,
  sortByScore,
  formatScoredResults,
  FormattedScoredResults,
  ScoredResult,
} from "../../../services/search/searchScoring";
import SystemSculptPlugin from "../../../main";
import { searchVaultExclusions, VaultExclusions } from "../../../services/search/VaultExclusions";
import { copyFlat } from "../../../services/search/SearchTextIndex";

type CompiledSearchPattern = Readonly<{
  raw: string;
  literal: string | null;
  matcher: RegExp;
  scanner: RegExp;
}>;
type FindMatch = { path: string; score: number; mtime: number | null };
type FindFilesResponse = {
  results: Array<{ path: string; score: number; modified?: string }>;
  totalFound: number;
  truncated?: boolean;
  notice?: string;
};
type GrepContext = {
  lines: number[];
  matchCount: number;
  context: string;
};
type GrepFileHit = {
  file: string;
  created: string;
  modified: string;
  totalMatches: number;
  contexts: GrepContext[];
  fileSize: number;
  pathMatchOnly?: boolean;
};
type SearchFile = TFile | { path: string; stat: { size: number; ctime: number; mtime: number } | null; __adapter: true };
type GrepQuery = Readonly<{
  patterns: string[];
  compiledPatterns: CompiledSearchPattern[];
  searchPaths: string[] | null;
  searchIn: "content" | "frontmatter" | "both";
  exclusions: VaultExclusions;
  signal?: AbortSignal;
}>;
type GrepSnippet = Readonly<{ text: string; tokens: number }>;
type GrepScan = Readonly<{
  id: string;
  revision: number;
  results: FormattedScoredResults;
  metaResults: unknown[];
  truncated: boolean;
  snippets: readonly GrepSnippet[];
}>;

const MAX_SEARCH_SCOPE_PATHS = 64;
const MAX_SEARCH_SCOPE_PATH_LENGTH = 1024;
const WORD_CHARACTER = /\w/;
const FRONTMATTER_BLOCK = /^---\n([\s\S]*?)\n---/;
const LEADING_FRONTMATTER = /^---\n[\s\S]*?\n---\n/;
let grepScanSequence = 0;

function compileSearchPatterns(
  patterns: string[],
  mode: "literal" | "regex",
): CompiledSearchPattern[] {
  return patterns.map((raw) => {
    const source = mode === "regex"
      ? raw
      : raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      const literal = mode === "literal" || !/[\\^$.*+?()[\]{}|]/.test(raw) ? raw : null;
      return { raw, literal, matcher: new RegExp(source, "i"), scanner: new RegExp(source, "gi") };
    } catch {
      throw new Error(`Invalid regex pattern: ${raw}`);
    }
  });
}

function titleOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const extension = name.lastIndexOf(".");
  return extension > 0 ? name.slice(0, extension) : name;
}

export class SearchOperations {
  private scanRevision = -1;
  private readonly grepScans = new Map<string, GrepScan>();

  constructor(
    private app: App,
    private allowedPaths: string[],
    private plugin: SystemSculptPlugin
  ) {}

  private isAllowedPath(path: string): boolean {
    return validatePath(path, this.allowedPaths);
  }

  private shouldDescend(path: string): boolean {
    const normalized = normalizePath(path);
    if (this.allowedPaths.some((allowed) => normalizePath(allowed) === "/")) {
      return true;
    }
    if (!normalized || normalized === "/") {
      return true;
    }
    return this.allowedPaths.some((allowed) => {
      const allowedNormalized = normalizePath(allowed);
      if (allowedNormalized === "/") return true;
      return allowedNormalized === normalized || allowedNormalized.startsWith(`${normalized}/`);
    });
  }

  private normalizeStringArray(input: unknown): string[] {
    if (!Array.isArray(input)) return [];
    return (input as unknown[])
      .map((v) => (typeof v === "string" ? v : String(v ?? "")))
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  private normalizeSearchPaths(input: unknown): string[] | null {
    if (input === undefined || input === null) return null;
    if (!Array.isArray(input) || input.length === 0) {
      throw new Error(
        "Search 'paths' must be a non-empty array of vault-relative file or folder paths.",
      );
    }
    if (input.length > MAX_SEARCH_SCOPE_PATHS) {
      throw new Error(
        `Search 'paths' supports at most ${MAX_SEARCH_SCOPE_PATHS} entries.`,
      );
    }

    const normalized = new Set<string>();
    for (const value of input) {
      if (typeof value !== "string") {
        throw new Error("Every search path must be a string.");
      }
      if (value.length > MAX_SEARCH_SCOPE_PATH_LENGTH) {
        throw new Error(
          `Search paths must be no longer than ${MAX_SEARCH_SCOPE_PATH_LENGTH} characters.`,
        );
      }
      const trimmed = value.trim();
      if (trimmed.length === 0 && value.length > 0) {
        throw new Error("Search paths cannot contain only whitespace.");
      }
      const vaultPath = normalizeVaultPath(trimmed);
      if (vaultPath.split("/").some((segment) => segment === "..")) {
        throw new Error("Search paths must stay within the vault.");
      }
      const canonical = vaultPath === "." || vaultPath.length === 0
        ? ""
        : normalizePath(vaultPath).replace(/^\/+|\/+$/g, "");
      normalized.add(canonical);
    }

    if (normalized.has("")) return [""];
    return [...normalized].sort();
  }

  private isWithinSearchPaths(path: string, searchPaths: string[] | null): boolean {
    if (searchPaths === null) return true;
    const normalizedPath = normalizePath(normalizeVaultPath(path));
    return searchPaths.some((scope) =>
      scope.length === 0
      || normalizedPath === scope
      || normalizedPath.startsWith(`${scope}/`));
  }

  private getHiddenAllowedPaths(): string[] {
    return this.allowedPaths
      .map((path) => normalizePath(String(path ?? "")).replace(/^\/+/, ""))
      .filter((path) => path.length > 0 && isHiddenSystemPath(path));
  }

  private async listHiddenFiles(): Promise<Array<{ path: string; stat: { size: number; ctime: number; mtime: number } | null; __adapter: true }>> {
    const hiddenRoots = this.getHiddenAllowedPaths();
    if (hiddenRoots.length === 0) return [];
    const adapter = this.app.vault.adapter;

    const seen = new Set<string>();
    const results: Array<{ path: string; stat: { size: number; ctime: number; mtime: number } | null; __adapter: true }> = [];
    for (const root of hiddenRoots) {
      let files: string[] = [];
      try {
        files = await listAdapterFiles(adapter, root);
      } catch {
        files = [];
      }
      for (const filePath of files) {
        const normalized = normalizePath(filePath);
        if (!this.isAllowedPath(normalized)) continue;
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        let stat: { size: number; ctime: number; mtime: number } | null = null;
        try {
          stat = await statAdapterPath(adapter, normalized);
        } catch {
          stat = null;
        }
        results.push({ path: normalized, stat, __adapter: true });
      }
    }
    return results;
  }

  async findFiles(params: FindFilesParams): Promise<unknown> {
    const patterns = this.normalizeStringArray(params.patterns);
    if (patterns.length === 0) {
      throw new Error("Missing required 'patterns'. Provide one or more search terms, e.g., [\"systemsculpt\", \"API_TOKEN\"].");
    }
    const globalResultLimit = FILESYSTEM_LIMITS.MAX_SEARCH_RESULTS * 3;
    const requestedMaxResults = params.maxResults;
    if (
      requestedMaxResults !== undefined
      && requestedMaxResults !== null
      && (!Number.isSafeInteger(requestedMaxResults) || requestedMaxResults < 1)
    ) {
      throw new Error("maxResults must be a positive integer.");
    }
    const resultLimit = Math.min(
      requestedMaxResults ?? globalResultLimit,
      globalResultLimit,
    );
    
    const originalQuery = patterns.join(' ');
    const searchTerms = extractSearchTerms(originalQuery);
    
    const matches: FindMatch[] = [];
    const seenPaths = new Set<string>();
    const consider = (path: string, mtime: number | null | undefined) => {
      const scored = calculateScore(path, '', {
        searchTerms,
        originalQuery
      });
      if (scored.matchDetails.keywordsFound.length === 0) return;
      matches.push({
        path: scored.path,
        score: scored.score,
        mtime: typeof mtime === "number" && Number.isFinite(mtime) && mtime > 0 ? mtime : null,
      });
    };

    const adapterFiles = await this.listHiddenFiles();
    
    const files = this.app.vault.getFiles();
    const exclusions = searchVaultExclusions(this.plugin);
    for (const file of files) {
      if (exclusions.isExcluded(file.path)) {
        continue;
      }
      if (!this.isAllowedPath(file.path)) {
        continue;
      }
      if (seenPaths.has(file.path)) {
        continue;
      }
      seenPaths.add(file.path);
      consider(file.path, file.stat?.mtime);
    }

    for (const file of adapterFiles) {
      if (seenPaths.has(file.path)) {
        continue;
      }
      seenPaths.add(file.path);
      consider(file.path, file.stat?.mtime);
    }
    
    const searchFolder = (folder: TFolder) => {
      if (!this.shouldDescend(folder.path)) {
        return;
      }
      for (const child of folder.children) {
        if (child instanceof TFolder) {
          if (exclusions.isFolderExcluded(child.path)) continue;
          if (this.isAllowedPath(child.path)) {
            consider(child.path, null);
          }
          searchFolder(child);
        }
      }
    };
    
    const rootFolder = this.app.vault.getRoot();
    searchFolder(rootFolder);

    const adapterFolders = new Set<string>();
    for (const file of adapterFiles) {
      const parts = file.path.split("/").filter((part) => part.length > 0);
      for (let i = 1; i < parts.length; i++) {
        const folderPath = parts.slice(0, i).join("/");
        if (!this.isAllowedPath(folderPath)) continue;
        adapterFolders.add(folderPath);
      }
    }

    for (const folderPath of adapterFolders) {
      if (seenPaths.has(folderPath)) {
        continue;
      }
      seenPaths.add(folderPath);
      consider(folderPath, null);
    }
    
    matches.sort((left, right) => right.score - left.score);
    const response: FindFilesResponse = {
      results: matches.slice(0, resultLimit).map(({ path, score, mtime }) => ({
        path,
        score,
        ...(mtime === null ? {} : { modified: new Date(mtime).toISOString() }),
      })),
      totalFound: matches.length,
    };
    if (matches.length === 0) {
      response.notice = `No file or folder names contain ${patterns.map((pattern) => `"${pattern}"`).join(", ")}. `
        + "Patterns are plain name fragments, not globs or regexes. Try a shorter fragment, or use search to look inside note contents.";
    }
    while (
      response.results.length > 0
      && JSON.stringify(response).length > FILESYSTEM_LIMITS.MAX_RESPONSE_CHARS
    ) {
      response.results.pop();
      response.truncated = true;
    }
    return response;
  }

  async grepVault(params: GrepVaultParams, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new DOMException("Search aborted", "AbortError");
    const patterns = this.normalizeStringArray(params.patterns);
    const searchPaths = this.normalizeSearchPaths(params.paths);
    const searchIn = params.searchIn ?? 'content';
    const requestedPatternMode = params.patternMode;
    if (requestedPatternMode != null && requestedPatternMode !== "literal" && requestedPatternMode !== "regex") {
      throw new Error("patternMode must be either 'literal' or 'regex'.");
    }
    const patternMode: "literal" | "regex" = requestedPatternMode ?? "literal";
    if (patterns.length === 0) {
      throw new Error("Missing required 'patterns'. Add one or more words or regex patterns, e.g., [\"systemsculpt\", \"api key\"].");
    }
    const compiledPatterns = compileSearchPatterns(patterns, patternMode);

    const qId = `${searchIn}|${patternMode}|${patterns.join('\u0001')}${
      searchPaths === null ? "" : `|paths:${searchPaths.join("\u0001")}`
    }`;
    const pager = new SearchResponsePage({ queryId: qId, cursor: params.cursor, pageTokens: params.pageTokens });

    const revision = this.plugin.getSearchEngine().getRevision();
    if (this.scanRevision !== revision) {
      this.grepScans.clear();
      this.scanRevision = revision;
    }
    const exclusions = searchVaultExclusions(this.plugin);
    const scanKey = `${qId}\u0000${exclusions.signature}`;
    const scan = this.grepScans.get(scanKey) ?? await this.scanContents({
      patterns,
      compiledPatterns,
      searchPaths,
      searchIn,
      exclusions,
      signal,
    });
    if (signal?.aborted) throw new DOMException("Search aborted", "AbortError");
    const response = pager.build(scan, searchPaths);
    if (response.page.next_cursor !== null && scan.revision === this.plugin.getSearchEngine().getRevision()) {
      this.grepScans.set(scanKey, scan);
    } else {
      this.grepScans.delete(scanKey);
    }
    return response;
  }

  private async scanContents(query: GrepQuery): Promise<GrepScan> {
    const { patterns, compiledPatterns, searchPaths, searchIn, exclusions, signal } = query;
    const engine = this.plugin.getSearchEngine();
    const revision = engine.getRevision();
    const checkCancelled = () => {
      if (signal?.aborted) throw new DOMException("Search aborted", "AbortError");
    };

    const originalQuery = patterns.join(' ');
    const searchTerms = extractSearchTerms(originalQuery);
    const metaResults: unknown[] = [];
    const fileHits: GrepFileHit[] = [];

    const CONTEXT_CHARS = FILESYSTEM_LIMITS.CONTEXT_CHARS;
    const BATCH_SIZE = FILESYSTEM_LIMITS.BATCH_SIZE;
    const MAX_MATCHES_PER_FILE = FILESYSTEM_LIMITS.MAX_MATCHES_PER_FILE;

    const metrics = {
      filesProcessed: 0,
      filesSkipped: 0,
      totalMatches: 0,
      processingTime: 0,
      largestFile: 0,
      timeouts: 0
    };

    const startTime = Date.now();
    const adapter = this.app.vault.adapter;

    const isAdapterFile = (file: SearchFile): file is { path: string; stat: { size: number; ctime: number; mtime: number } | null; __adapter: true } =>
      !(file instanceof TFile);
    const getStat = (file: SearchFile) => (isAdapterFile(file) ? file.stat : file.stat);

    let filesToSearch: SearchFile[] = this.app.vault.getFiles();
    const adapterFiles = await this.listHiddenFiles();
    if (adapterFiles.length > 0) {
      filesToSearch = filesToSearch.concat(adapterFiles);
    }

    filesToSearch = filesToSearch.filter((file) => {
      if (!this.isAllowedPath(file.path)) return false;
      if (!this.isWithinSearchPaths(file.path, searchPaths)) return false;
      if (isAdapterFile(file)) return true;
      return !exclusions.isExcluded(file.path);
    });

    const matchesAny = (text: string) => compiledPatterns.some((pattern) => pattern.matcher.test(text));
    let candidates = filesToSearch.map((file) => {
      const pathHit = matchesAny(file.path);
      return {
        file,
        pathHit,
        rank: pathHit ? (matchesAny(titleOf(file.path)) ? 2 : 1) : 0,
        mtime: getStat(file)?.mtime ?? 0,
      };
    });
    candidates.sort((a, b) =>
      b.rank - a.rank
      || b.mtime - a.mtime
      || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));

    const literals = compiledPatterns.every((pattern) => pattern.literal !== null)
      ? compiledPatterns.map((pattern) => pattern.literal!) : null;
    const indexedCandidates = await engine.getContentCandidates(
      candidates.map(({ file }) => file).filter((file): file is TFile => file instanceof TFile),
      literals,
      signal,
    );
    if (indexedCandidates !== null) {
      candidates = candidates.filter(({ file, pathHit }) =>
        pathHit || isAdapterFile(file) || indexedCandidates.has(file.path));
    }
    checkCancelled();

    const scanFile = async ({ file, pathHit }: (typeof candidates)[number]): Promise<GrepFileHit | null> => {
      checkCancelled();

      const stat = getStat(file);
      const fileSize = stat?.size ?? 0;
      if (fileSize > metrics.largestFile) {
        metrics.largestFile = fileSize;
      }

      const created = stat?.ctime ? new Date(stat.ctime).toISOString() : new Date().toISOString();
      const modified = stat?.mtime ? new Date(stat.mtime).toISOString() : new Date().toISOString();
      const pathOnlyHit: GrepFileHit | null = pathHit
        ? { file: file.path, created, modified, totalMatches: 0, contexts: [], fileSize, pathMatchOnly: true }
        : null;

      try {
        const fullContent = isAdapterFile(file)
          ? await readAdapterText(adapter, file.path)
          : await this.app.vault.cachedRead(file);
        checkCancelled();
        metrics.filesProcessed++;

        if (!fullContent || fullContent.length === 0) {
          return pathOnlyHit;
        }

        let content = fullContent;
        let contentOffset = 0;

        if (searchIn === 'frontmatter' || searchIn === 'both') {
          const frontmatterMatch = FRONTMATTER_BLOCK.exec(fullContent);
          if (frontmatterMatch) {
            if (searchIn === 'frontmatter') {
              content = frontmatterMatch[0];
            }
          } else if (searchIn === 'frontmatter') {
            return pathOnlyHit;
          }
        } else if (searchIn === 'content') {
          const frontmatterMatch = LEADING_FRONTMATTER.exec(fullContent);
          if (frontmatterMatch) {
            content = fullContent.substring(frontmatterMatch[0].length);
            contentOffset = frontmatterMatch[0].length;
          }
        }

        const getLineNumber = createLineCalculator(fullContent);

        const allMatches: Array<{index: number, text: string, line: number, pattern: string}> = [];

        for (const pattern of compiledPatterns) {
          const regex = pattern.scanner;
          regex.lastIndex = 0;
          let match;

          while ((match = regex.exec(content)) !== null && allMatches.length < MAX_MATCHES_PER_FILE) {
            const lineNumber = getLineNumber(match.index + contentOffset);
            allMatches.push({
              index: match.index,
              text: match[0],
              line: lineNumber,
              pattern: pattern.raw
            });
            metrics.totalMatches++;
            if (match[0].length === 0) {
              regex.lastIndex += 1;
            }
          }

          regex.lastIndex = 0;

          if (allMatches.length >= MAX_MATCHES_PER_FILE) break;
        }

        if (allMatches.length === 0) {
          return pathOnlyHit;
        }

        const contextWindows: Array<{
          start: number,
          end: number,
          lines: number[],
          matchCount: number
        }> = [];

        for (const matchInfo of allMatches) {
          const matchStart = matchInfo.index;
          const matchEnd = matchStart + matchInfo.text.length;

          let contextStart = Math.max(0, matchStart - CONTEXT_CHARS);
          let contextEnd = Math.min(content.length, matchEnd + CONTEXT_CHARS);

          let adjustments = 0;
          while (contextStart > 0 && WORD_CHARACTER.test(content[contextStart - 1]) && adjustments < 50) {
            contextStart--;
            adjustments++;
          }
          adjustments = 0;
          while (contextEnd < content.length && WORD_CHARACTER.test(content[contextEnd]) && adjustments < 50) {
            contextEnd++;
            adjustments++;
          }

          let merged = false;
          for (let i = 0; i < contextWindows.length; i++) {
            const window = contextWindows[i];
            if (contextStart <= window.end && contextEnd >= window.start) {
              window.start = Math.min(window.start, contextStart);
              window.end = Math.max(window.end, contextEnd);
              window.lines.push(matchInfo.line);
              window.matchCount++;
              merged = true;
              break;
            }
          }

          if (!merged) {
            contextWindows.push({
              start: contextStart,
              end: contextEnd,
              lines: [matchInfo.line],
              matchCount: 1
            });
          }
        }

        const contexts = contextWindows.map(window => {
          let contextStr = content.substring(window.start, window.end);

          for (const pattern of compiledPatterns) {
            contextStr = contextStr.replace(pattern.scanner, '【$&】');
          }

          if (window.start > 0) contextStr = '...' + contextStr;
          if (window.end < content.length) contextStr = contextStr + '...';

          return {
            lines: window.lines,
            matchCount: window.matchCount,
            context: copyFlat(contextStr)
          };
        });

        return {
          file: file.path,
          created,
          modified,
          totalMatches: allMatches.length,
          contexts,
          fileSize
        };
      } catch {
        checkCancelled();
        metrics.filesSkipped++;
        return pathOnlyHit;
      }
    };

    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      checkCancelled();
      const batchHits = await Promise.all(candidates.slice(i, i + BATCH_SIZE).map(scanFile));
      for (const hit of batchHits) {
        if (hit) fileHits.push(hit);
      }

      await new Promise(resolve => window.setTimeout(resolve, 0));
      checkCancelled();
    }

    metrics.processingTime = Date.now() - startTime;

    if (metrics.processingTime > 2000 || metrics.filesSkipped > 10 || metrics.timeouts > 0) {
      metaResults.push({
        file: "_performance",
        notice: `Search completed in ${metrics.processingTime}ms. Processed: ${metrics.filesProcessed} files, Skipped: ${metrics.filesSkipped} files, Total matches: ${metrics.totalMatches}. Largest file: ${Math.round(metrics.largestFile / 1024)}KB.`,
        totalMatches: metrics.totalMatches,
        contexts: []
      });
    }

    if (fileHits.length === 0) {
      const scopeDescription = searchPaths === null
        ? ""
        : ` within ${searchPaths.map((path) => path || "the vault root").join(", ")}`;
      metaResults.push({
        file: "_no_matches",
        notice: `No matches found${scopeDescription} for: ${patterns.map(p => `"${p}"`).join(", ")}. Try different words, adjust where you search (text vs. properties), or change the requested paths.`,
        totalMatches: 0,
        contexts: []
      });
    }


    const scoredResults: ScoredResult[] = [];

    for (const hit of fileHits) {
      let contentSnippet = '';
      if (hit.contexts && hit.contexts.length > 0) {
        contentSnippet = hit.contexts.map((context) => context.context).join(' ');
      }

      const scoreResult = calculateScore(hit.file, contentSnippet, {
        searchTerms,
        originalQuery
      });

      scoreResult.created = hit.created;
      scoreResult.modified = hit.modified;
      scoreResult.fileSize = hit.fileSize;
      scoreResult.contexts = hit.contexts;

      if (hit.totalMatches > 0) {
        const matchBonus = Math.min(20, hit.totalMatches * 2);
        scoreResult.score = Math.min(100, scoreResult.score + matchBonus);
        scoreResult.matchDetails.reasoning += `, ${hit.totalMatches} content matches (+${matchBonus})`;
      }

      scoredResults.push(scoreResult);
    }

    const now = Date.now();
    for (const r of scoredResults) {
      if (r.modified) {
        const days = Math.max(0, (now - new Date(r.modified).getTime()) / 86400000);
        const recencyBonus = Math.max(0, Math.min(20, Math.round(20 * (30 / (30 + days)))));
        r.score = Math.min(100, r.score + recencyBonus);
      }
    }
    const sortedResults = sortByScore(scoredResults);

    const makeSnippets = (): GrepSnippet[] => {
      const snippets: GrepSnippet[] = [];
      const seen = new Set<string>();
      for (const r of sortedResults) {
        const ctxs = (r.contexts || []) as Array<{ lines: number[]; context: string; matchCount: number }>;
        for (const c of ctxs) {
          const line = Array.isArray(c.lines) && c.lines.length > 0 ? Math.min(...c.lines) : 1;
          const text = `${r.path}:${line}  ${c.context}`;
          const key = `${r.path}|${line}|${c.context}`;
          if (seen.has(key)) continue;
          seen.add(key);
          snippets.push({ text, tokens: estimateTextTokens(text) });
        }
      }
      return snippets;
    };

    const allSnippets = makeSnippets();
    const results = formatScoredResults(sortedResults, sortedResults.length);
    if (Array.isArray(results.results)) {
      for (const result of results.results) delete result.contexts;
    }
    return {
      id: `${startTime.toString(36)}.${(++grepScanSequence).toString(36)}`,
      revision,
      results,
      metaResults,
      truncated: false,
      snippets: allSnippets,
    };
  }

}
