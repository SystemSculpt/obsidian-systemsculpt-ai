import { managedAbortError, throwIfManagedAborted } from "./ManagedAbort";
import { ManagedJobDispatch } from "./ManagedJobDispatch";
import { completeManagedRecoveryUpload, MANAGED_UPLOAD_PHASES } from "./ManagedMultipartUpload";
import type { ManagedFileContent, ManagedFileSource } from "./ManagedFileSource";
import { sha256HexFromBytesPortable } from "../../utils/sha256";
import type { ManagedAdmission } from "./ManagedAdmission";
import { ManagedJobClient, ManagedJobError } from "./ManagedJobClient";
import { isRetiredManagedRecoveryRecord, ManagedJobRecoveryStore } from "./ManagedJobRecoveryStore";
import type {
  ManagedJobRecoveryRecord,
  ManagedJobStatus,
  ManagedRecoveryPhase,
} from "./ManagedTypes";
import {
  dispatchManagedJob,
  isRetryableManagedJobObservationError,
  observeManagedJob,
  waitForManagedJob,
} from "./ManagedJobObservation";

const CAPABILITY = "document_processing" as const;
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const UNVERIFIABLE_SOURCE_MESSAGE = "The document changed or its preserved source cannot be verified; automatic retry is unavailable.";
const LEGACY_OPERATION_NOTICE = "An unfinished conversion from an earlier SystemSculpt version could not be checked against this file, so a new conversion was started.";
const PHASE_PROGRESS: Partial<Record<ManagedRecoveryPhase, number>> = {
  admitted: 0, content_ready: 1, create_dispatching: 2, created: 3, part_dispatching: 4, uploading: 4,
  complete_dispatching: 5, upload_completed: 6, start_dispatching: 7, processing: 8, result_ready: 9, local_commit_pending: 10,
};

export type ManagedDocumentProcessingContext = Readonly<{
  signal?: AbortSignal;
  onProgress?: (progress: number, status: string) => void;
  onNotice?: (message: string) => void;
}>;

export type ManagedDocumentSource = ManagedFileSource;

export type ManagedDocumentDownloadResult = Readonly<{
  content: unknown[];
  text: string;
  markdown: string;
  images: unknown[];
  metadata: Readonly<Record<string, unknown>>;
}>;

export type ManagedDocumentProcessingResult = Readonly<{
  operationId: string;
  documentId: string;
  result: ManagedDocumentDownloadResult;
}>;

type DocumentJobs = Pick<ManagedJobClient["documents"], "create" | "uploadPart" | "complete" | "start" | "status" | "download">;
type DocumentRecovery = Pick<ManagedJobRecoveryStore,
  "createAdmitted" | "read" | "readOptional" | "findSourceIdentityMatches" | "markContentReady" |
  "markLocalCommitPending" | "completeLocalCommit" | "beginDispatch" | "acknowledgeCreated" | "acknowledgePart" |
  "acknowledgeComplete" | "acknowledgeStarted" | "applyReconciliation" | "abandon" | "delete"
>;

export type ManagedDocumentProcessingDependencies = Readonly<{
  admission: Pick<ManagedAdmission, "acquireLease">;
  jobs: DocumentJobs;
  recovery: DocumentRecovery;
  createOperationId?: () => string;
  createRequestId?: () => string;
  now?: () => string;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}>;

function defaultOperationId(): string {
  const random = window.crypto?.randomUUID?.().replace(/-/g, "")
    ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `document-${random}`.slice(0, 128);
}

function abortError(): DOMException {
  return managedAbortError("Document conversion was cancelled locally.");
}

function throwIfAborted(signal: AbortSignal): void {
  throwIfManagedAborted(signal, "Document conversion was cancelled locally.");
}

function hasPathOnlyFingerprint(record: ManagedJobRecoveryRecord): boolean {
  return record.source.fingerprint === `sha256:${sha256HexFromBytesPortable(new TextEncoder().encode(record.source.identity))}`;
}

type SourceQueue = {
  tail: Promise<void>;
  active: number;
  delivered?: Readonly<{ fingerprint: string; result: ManagedDocumentProcessingResult }>;
};

const sourceQueues = new WeakMap<object, Map<string, SourceQueue>>();

function waitForTurn(previous: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    void previous.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

function furthestFirst(a: ManagedJobRecoveryRecord, b: ManagedJobRecoveryRecord): number {
  return (PHASE_PROGRESS[b.phase] ?? -1) - (PHASE_PROGRESS[a.phase] ?? -1)
    || (b.completedParts?.length ?? 0) - (a.completedParts?.length ?? 0);
}

export class ManagedDocumentProcessingAdapter {
  private readonly createOperationId: () => string;
  private readonly dispatch: ManagedJobDispatch;
  private readonly wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly dependencies: ManagedDocumentProcessingDependencies) {
    this.createOperationId = dependencies.createOperationId ?? defaultOperationId;
    this.dispatch = new ManagedJobDispatch(dependencies.recovery, dependencies.createRequestId, dependencies.now);
    this.wait = dependencies.wait ?? waitForManagedJob;
  }

  async process(source: ManagedDocumentSource, context: ManagedDocumentProcessingContext = {}): Promise<ManagedDocumentProcessingResult> {
    return this.processAndCommit(source, context, async (result) => result);
  }

  async processAndCommit<T>(
    source: ManagedDocumentSource,
    context: ManagedDocumentProcessingContext,
    commit: (result: ManagedDocumentProcessingResult) => Promise<T>,
  ): Promise<T> {
    const signal = context.signal ?? new AbortController().signal;
    throwIfAborted(signal);
    return this.inSourceTurn(source.identity, context, signal, async (queue) => {
      const delivered = queue.delivered;
      const fingerprint = delivered ? await this.readFingerprint(source, signal) : undefined;
      let result = delivered && delivered.fingerprint === fingerprint ? delivered.result : undefined;
      if (!result) {
        const selected = await this.select(source, context, signal, fingerprint);
        queue.delivered = selected;
        result = selected.result;
      }
      throwIfAborted(signal);
      return commit(result);
    }).finally(() => source.release?.());
  }

  async resume(
    operationId: string,
    context: ManagedDocumentProcessingContext & Readonly<{ source?: ManagedDocumentSource }> = {},
  ): Promise<ManagedDocumentProcessingResult> {
    const signal = context.signal ?? new AbortController().signal;
    throwIfAborted(signal);
    const { identity } = (await this.dependencies.recovery.read(CAPABILITY, operationId)).source;
    throwIfAborted(signal);
    return this.inSourceTurn(identity, context, signal, async () => {
      const record = await this.dependencies.recovery.read(CAPABILITY, operationId);
      throwIfAborted(signal);
      if (context.source) {
        const fingerprint = await context.source.fingerprint(signal);
        throwIfAborted(signal);
        if (context.source.identity !== record.source.identity || fingerprint !== record.source.fingerprint) {
          throw new Error(UNVERIFIABLE_SOURCE_MESSAGE);
        }
      }
      return this.continueRecord(record, context.source, context, signal);
    }).finally(() => context.source?.release?.());
  }

  async discard(identity: string): Promise<void> {
    if (sourceQueues.get(this.dependencies.recovery)?.has(identity)) return;
    for (const record of await this.dependencies.recovery.findSourceIdentityMatches(CAPABILITY, identity)) {
      if (!isRetiredManagedRecoveryRecord(record)) await this.retire(record);
    }
  }

  private async inSourceTurn<T>(
    identity: string,
    context: ManagedDocumentProcessingContext,
    signal: AbortSignal,
    run: (queue: SourceQueue) => Promise<T>,
  ): Promise<T> {
    let queues = sourceQueues.get(this.dependencies.recovery);
    if (!queues) sourceQueues.set(this.dependencies.recovery, queues = new Map());
    let queue = queues.get(identity);
    const waits = Boolean(queue);
    if (!queue) queues.set(identity, queue = { tail: Promise.resolve(), active: 0 });
    const previous = queue.tail;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    queue.tail = previous.then(() => finished);
    queue.active += 1;
    try {
      if (waits) {
        context.onProgress?.(0, "This document is already being converted. Waiting…");
        await waitForTurn(previous, signal);
      }
      return await run(queue);
    } finally {
      finish();
      queue.active -= 1;
      if (queue.active === 0 && queues.get(identity) === queue) queues.delete(identity);
    }
  }

  private async select(
    source: ManagedDocumentSource,
    context: ManagedDocumentProcessingContext,
    signal: AbortSignal,
    knownFingerprint?: string,
  ): Promise<{ fingerprint: string; result: ManagedDocumentProcessingResult }> {
    let fingerprint = knownFingerprint;
    const retained = (await this.dependencies.recovery.findSourceIdentityMatches(CAPABILITY, source.identity))
      .filter((record) => !isRetiredManagedRecoveryRecord(record));
    throwIfAborted(signal);
    if (retained.length) {
      fingerprint ??= await this.readFingerprint(source, signal);
      const exact = retained.filter((record) => record.source.fingerprint === fingerprint);
      if (exact.length) {
        const [furthest, ...repeats] = [...exact].sort(furthestFirst);
        for (const record of repeats) await this.retire(record).catch(() => undefined);
        throwIfAborted(signal);
        return { fingerprint, result: await this.continueRecord(furthest, source, context, signal) };
      }
      const legacy = retained.filter(hasPathOnlyFingerprint);
      if (legacy.length) {
        for (const record of legacy) await this.retire(record);
        throwIfAborted(signal);
        context.onNotice?.(LEGACY_OPERATION_NOTICE);
      }
    }

    const lease = await this.dependencies.admission.acquireLease({ alias: "systemsculpt/documents" }, signal)
      .catch((error: unknown) => {
        throwIfAborted(signal);
        throw error;
      });
    throwIfAborted(signal);
    if (lease.outcome !== "allowed") {
      const error = new Error(`Managed document processing is unavailable (${lease.outcome}).`);
      (error as Error & { code?: string }).code = lease.outcome;
      throw error;
    }

    fingerprint ??= await this.readFingerprint(source, signal);
    const operationId = this.createOperationId();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(operationId)) throw new Error("Managed document operation ID is invalid.");
    const record = await this.dependencies.recovery.createAdmitted({
      capability: CAPABILITY,
      operationId,
      source: { identity: source.identity, fingerprint },
    });
    throwIfAborted(signal);

    return { fingerprint, result: await this.continueRecord(record, source, context, signal) };
  }

  async isRetired(operationId: string): Promise<boolean> {
    const record = await this.dependencies.recovery.readOptional(CAPABILITY, operationId);
    return !record || isRetiredManagedRecoveryRecord(record);
  }

  private async retire(record: ManagedJobRecoveryRecord): Promise<void> {
    const abandoned = await this.dependencies.recovery.abandon(CAPABILITY, record.operationId, record.revision);
    await this.dependencies.recovery.delete(CAPABILITY, abandoned.operationId, abandoned.revision).catch(() => undefined);
  }

  private async readFingerprint(source: ManagedDocumentSource, signal: AbortSignal): Promise<string> {
    const fingerprint = await source.fingerprint(signal);
    throwIfAborted(signal);
    if (!/^sha256:[a-f0-9]{64}$/.test(fingerprint)) throw new Error("Managed document source fingerprint must be SHA-256.");
    return fingerprint;
  }

  private async continueRecord(
    record: ManagedJobRecoveryRecord,
    source: ManagedDocumentSource | undefined,
    context: ManagedDocumentProcessingContext,
    signal: AbortSignal,
  ): Promise<ManagedDocumentProcessingResult> {
    try {
      return await this.advance(record, source, context, signal);
    } catch (error) {
      if (error instanceof ManagedJobError) await this.retireTerminal(record.operationId, error).catch(() => undefined);
      throw error;
    }
  }

  private async retireTerminal(operationId: string, error: ManagedJobError): Promise<void> {
    const record = await this.dependencies.recovery.read(CAPABILITY, operationId);
    const terminal = error.code === "document_processing_failed" || (error.status === 404 && Boolean(record.jobId));
    if (terminal && !isRetiredManagedRecoveryRecord(record)) await this.retire(record);
  }

  private async advance(
    record: ManagedJobRecoveryRecord,
    source: ManagedDocumentSource | undefined,
    context: ManagedDocumentProcessingContext,
    signal: AbortSignal,
  ): Promise<ManagedDocumentProcessingResult> {
    const operationId = record.operationId;
    const recordedRequest = record.pendingDispatch?.createRequest ?? record.multipartUpload?.createRequest;
    let loading: Promise<ManagedFileContent> | undefined;
    const loadSource = (): Promise<ManagedFileContent> => loading ??= (async () => {
      if (!source) throw new Error("Managed document dispatch is ambiguous without the original source bytes. Retry with the original document.");
      const loaded = await source.load();
      throwIfAborted(signal);
      if (!Number.isSafeInteger(loaded.sizeBytes) || loaded.sizeBytes < 1 || loaded.sizeBytes > MAX_DOCUMENT_BYTES) {
        throw new Error("Document must contain between 1 byte and 25 MB.");
      }
      if (!loaded.filename || loaded.filename.length > 512 || !loaded.contentType) {
        throw new Error("Document filename or content type is invalid.");
      }
      if (recordedRequest && recordedRequest.contentType !== loaded.contentType) {
        throw new Error("The original document upload metadata does not match the retained source.");
      }
      return loaded;
    })();
    if (record.phase === "admitted") {
      await loadSource();
      record = await this.dependencies.recovery.markContentReady(CAPABILITY, operationId, record.revision);
      throwIfAborted(signal);
    }
    if (MANAGED_UPLOAD_PHASES.includes(record.phase)) {
      record = await completeManagedRecoveryUpload({
        record,
        loadSource,
        createRequest: (loaded) => ({
          filename: loaded.filename,
          contentType: loaded.contentType,
          contentLengthBytes: loaded.sizeBytes,
        }),
        jobs: this.dependencies.jobs,
        dispatch: this.dispatch,
        recovery: this.dependencies.recovery,
        signal,
        wait: this.wait,
        sourceChangedMessage: "The selected document changed while it was being read.",
        onProgress: (progress) => {
          if (progress.stage === "create") context.onProgress?.(5, "Preparing document upload…");
          else if (progress.stage === "part") context.onProgress?.(
            10 + Math.floor((progress.partNumber / progress.totalParts) * 55),
            `Uploading document (${progress.partNumber}/${progress.totalParts})…`,
          );
        },
      });
    }
    if (!record.jobId || !["upload_completed", "start_dispatching", "processing", "result_ready", "local_commit_pending"].includes(record.phase)) {
      throw new Error(`Managed document cannot resume from ${record.phase}; acknowledged processing is required.`);
    }
    const documentId = record.jobId;
    if (record.phase === "upload_completed") {
      context.onProgress?.(70, "Starting document processing…");
      record = await this.dispatch.begin(record, "start");
      throwIfAborted(signal);
    }
    if (record.phase === "start_dispatching") {
      await dispatchManagedJob({
        send: () => this.dependencies.jobs.start(documentId, operationId, signal),
        signal,
        wait: this.wait,
      });
      throwIfAborted(signal);
      record = await this.dependencies.recovery.acknowledgeStarted(CAPABILITY, operationId, record.revision);
      throwIfAborted(signal);
    }
    return this.pollAndDownload(record, context, signal);
  }

  async beginLocalCommit(operationId: string, signal?: AbortSignal): Promise<ManagedJobRecoveryRecord> {
    return this.advanceLocalCommit(operationId, ["local_commit_pending", "completed"], signal, (record) =>
      this.dependencies.recovery.markLocalCommitPending(CAPABILITY, operationId, record.revision));
  }

  async completeLocalCommit(operationId: string, signal?: AbortSignal): Promise<ManagedJobRecoveryRecord> {
    return this.advanceLocalCommit(operationId, ["completed"], signal, (record) =>
      this.dependencies.recovery.completeLocalCommit(CAPABILITY, operationId, record.revision));
  }

  private async advanceLocalCommit(
    operationId: string,
    reached: readonly ManagedRecoveryPhase[],
    signal: AbortSignal | undefined,
    advance: (record: ManagedJobRecoveryRecord) => Promise<ManagedJobRecoveryRecord>,
  ): Promise<ManagedJobRecoveryRecord> {
    if (signal) throwIfAborted(signal);
    const record = await this.dependencies.recovery.read(CAPABILITY, operationId);
    if (signal) throwIfAborted(signal);
    if (reached.includes(record.phase)) return record;
    try {
      return await advance(record);
    } catch (error) {
      const current = await this.dependencies.recovery.read(CAPABILITY, operationId).catch(() => undefined);
      if (current && reached.includes(current.phase)) return current;
      throw error;
    }
  }

  private async pollAndDownload(record: ManagedJobRecoveryRecord, context: ManagedDocumentProcessingContext, signal: AbortSignal): Promise<ManagedDocumentProcessingResult> {
    const documentId = record.jobId;
    if (!documentId) throw new Error("Managed document recovery record has no acknowledged document ID.");

    type DocumentStatus = {
      document: { id: string; status: ManagedJobStatus; progress: number };
      poll_after_ms?: number;
    };
    let lastProgress = 75;
    try {
      for await (const status of observeManagedJob<DocumentStatus>({
        read: async () => await this.dependencies.jobs.status(documentId, signal) as DocumentStatus,
        signal,
        pollAfterMs: value => value.poll_after_ms,
        isRetryableError: isRetryableManagedJobObservationError,
        retryAfterMs: error => (error as Partial<ManagedJobError> | null)?.retryAfterMs,
        onRetrying: () => context.onProgress?.(lastProgress, "Still waiting for the document service. Retrying…"),
        wait: this.wait,
      })) {
        if (status.document.id !== documentId) throw new Error("Managed document status returned a different document ID.");
        if (record.phase === "processing") {
          record = await this.dependencies.recovery.applyReconciliation(CAPABILITY, record.operationId, record.revision, status.document.status);
          throwIfAborted(signal);
        }
        lastProgress = 75 + Math.floor(Math.min(1, status.document.progress) * 20);
        context.onProgress?.(lastProgress, "Processing document…");
        if (status.document.status === "completed") {
          if (!["result_ready", "local_commit_pending"].includes(record.phase)) throw new Error("Managed document completion could not be reconciled.");
          const downloaded = await this.dependencies.jobs.download(documentId, signal) as { result: ManagedDocumentDownloadResult };
          throwIfAborted(signal);
          return { operationId: record.operationId, documentId, result: downloaded.result };
        }
        if (record.phase !== "processing") throw new Error("Managed document resume cannot dispatch missing upload or start work.");
      }
    } catch (error) {
      throwIfAborted(signal);
      throw error;
    }
    throw new Error("Managed document processing observation ended without a terminal status.");
  }
}
