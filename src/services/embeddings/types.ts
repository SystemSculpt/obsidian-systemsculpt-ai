
export interface EmbeddingVector {
  id: string;
  path: string;
  chunkId?: number;
  vector: Float32Array;
  metadata: {
    title: string;
    excerpt?: string;
    mtime: number;
    contentHash: string;
    isEmpty?: boolean;
    generation?: string;
    dimension: number;
    createdAt: number;
    namespace: string;
    sectionTitle?: string;
    headingPath?: string[];
    chunkLength?: number;
    complete?: boolean;
    partial?: boolean;
    failedChunkCount?: number;
    chunkCount?: number;
    sourceSha256?: string;
  };
}

export type EmbeddingRootRecord = Omit<EmbeddingVector, "vector">;

export interface SearchResult {
  path: string;
  score: number;
  chunkId?: number;
  metadata: {
    title: string;
    excerpt: string;
    lastModified: number;
    sectionTitle?: string;
    lexicalScore?: number;
  };
}

export interface ProcessingProgress {
  current: number;
  total: number;
  currentFile?: string;
  batchProgress?: {
    completed: number;
    total: number;
  };
}

export interface FailedProcessingDetail {
  code: string;
  message: string;
  status?: number;
  retryable?: boolean;
  retryInMs?: number;
  requestId?: string;
  chunkId?: number;
  sectionTitle?: string;
  headingPath?: string[];
  signals?: string[];
}

export interface ProcessingResult {
  completed: number;
  completedPaths: string[];
  reusedPaths?: string[];
  failed: number;
  failedPaths: string[];
  cancelled: boolean;
  fatalError: import('./gateway/ManagedEmbeddingsIndexAdapter').ManagedEmbeddingsError | null;
  generation?: import('./gateway/ManagedEmbeddingsIndexAdapter').ManagedEmbeddingsIndexGeneration;
  failedDetails?: Record<string, FailedProcessingDetail>;
}

export interface EmbeddingsManagerConfig {
  exclusions: {
    folders: string[];
    patterns: string[];
    ignoreChatHistory: boolean;
    respectObsidianExclusions: boolean;
  };
}
