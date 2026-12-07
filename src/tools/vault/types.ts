
export interface FileReadMetadata {
  fileSize: number;
  created: string;
  modified: string;
  windowStart: number;
  windowEnd: number;
  hasMore: boolean;
}

export interface FileInfo {
  path: string;
  name: string;
  size: number;
  created: string;
  modified: string;
  extension: string;
  preview?: string;
}

export interface DirectoryInfo {
  path: string;
  name: string;
  itemCount: number;
  modified?: string;
}

export interface ListDirectoryResult {
  path: string;
  files?: FileInfo[];
  directories?: DirectoryInfo[];
  summary?: string;
  notice?: string;
  error?: string;
  offset: number;
  totalItems: number;
  nextOffset: number | null;
}

export interface ContextManagementResult {
  action: string;
  processed: number;
  results: Array<{ path: string; success: boolean; reason?: string; notice?: string }>;
  summary: string;
}

export interface WorkspaceManagementResult {
  opened: string[];
  errors: string[];
}

export interface ReadFilesParams {
  paths: string[];
  offset?: number | null;
  length?: number | null;
}

export interface WriteFileParams {
  path: string;
  content: string;
  createDirs?: boolean | null;
  ifExists?: "overwrite" | "skip" | "error" | "append" | null;
  appendNewline?: boolean | null;
}

export interface WriteFileResult {
  path: string;
  success: boolean;
  requestedPath?: string;
  notice?: string;
}

export interface FileEditRange {
  startLine?: number | null;
  endLine?: number | null;
  startIndex?: number | null;
  endIndex?: number | null;
}

export interface FileEdit {
  oldText: string;
  newText: string;
  isRegex?: boolean | null;
  flags?: string | null;
  occurrence?: "first" | "last" | "all" | null;
  mode?: "exact" | "loose" | null;
  range?: FileEditRange | null;
  preserveIndent?: boolean | null;
}

export interface EditFileParams {
  path: string;
  edits: FileEdit[];
  strict?: boolean | null;
}

interface MultiEditFileParams {
  path: string;
  edits: FileEdit[];
  strict?: boolean | null;
}

export interface MultiEditParams {
  files: MultiEditFileParams[];
}

export interface SkippedEdit {
  index: number;
  reason: string;
}

export interface EditFileResult {
  diff: string;
  appliedCount: number;
  requestedCount: number;
  skipped: SkippedEdit[];
}

export interface MultiEditFileResult {
  path: string;
  success: boolean;
  appliedCount: number;
  requestedCount: number;
  skipped: SkippedEdit[];
  diff?: string;
  error?: string;
}

export interface MultiEditResult {
  success: boolean;
  requestedFiles: number;
  appliedFiles: number;
  preflightFailed: boolean;
  results: MultiEditFileResult[];
}

export interface CreateDirectoriesParams {
  paths: string[];
}

export interface ListDirectoriesParams {
  paths: string[];
  filter?: "all" | "files" | "directories" | null | { semantic: string };
  sort?: "modified" | "size" | "name" | "created" | null;
  recursive?: boolean | null;
  offset?: number | null;
  limit?: number | null;
  intelligentGrouping?: boolean;
  includeSuggestions?: boolean;
  anomalyDetection?: boolean;
}

export interface MoveItemsParams {
  items: Array<{ source: string; destination: string }>;
}

export interface TrashFilesParams {
  paths: string[];
}

export interface FindFilesParams {
  patterns: string[];
  mode?: "keyword" | "semantic" | "hybrid" | "graph" | "smart";
  includeRelated?: boolean;
  maxResults?: number;
  sessionId?: string;
}

export interface GrepVaultParams {
  patterns: string[];
  paths?: string[] | null;
  patternMode?: "literal" | "regex" | null;
  contextSize?: "small" | "medium" | "large";
  includeRelated?: boolean;
  highlightStyle?: "inline" | "separate";
  sessionId?: string;
  searchIn?: "content" | "frontmatter" | "both" | null;
  pageTokens?: number | null;
  cursor?: string | null;
}

export interface ManageWorkspaceParams {
  files: Array<{ path: string; intent?: string }>;
}

export interface ManageContextParams {
  action: "add" | "remove";
  paths: string[];
}
