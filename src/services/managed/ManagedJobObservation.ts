import { classifyManagedHttpError } from "./ManagedHttpError";
import { managedAbortError, throwIfManagedAborted } from "./ManagedAbort";

const DEFAULT_POLL_AFTER_MS = 2_000;
const MIN_POLL_AFTER_MS = 1_000;
const MAX_POLL_AFTER_MS = 60 * 60 * 1_000;
const TRANSIENT_RETRY_BASE_MS = 1_000;
const TRANSIENT_RETRY_MAX_MS = 30_000;
const OBSERVATION_RETRY_MAX_MS = 5 * 60_000;
const DISPATCH_MAX_ATTEMPTS = 4;

export function managedTransientBackoffMs(failures: number): number {
  return Math.min(OBSERVATION_RETRY_MAX_MS, TRANSIENT_RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
}

type ManagedJobObservationRetry = Readonly<{
  consecutiveFailures: number;
  retryInMs: number;
  error: unknown;
}>;

export type ManagedJobObservationOptions<T> = Readonly<{
  initial?: T;
  read: () => Promise<T>;
  signal: AbortSignal;
  pollAfterMs?: (value: T) => number | undefined;
  isRetryableError?: (error: unknown) => boolean;
  retryAfterMs?: (error: unknown, consecutiveFailures: number) => number | undefined;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  waitForOnline?: (signal: AbortSignal) => Promise<void>;
  onRetrying?: (retry: ManagedJobObservationRetry) => void;
}>;

function abortError(): DOMException {
  return managedAbortError("Stopped waiting for the managed job.");
}

function throwIfAborted(signal: AbortSignal): void {
  throwIfManagedAborted(signal, "Stopped waiting for the managed job.");
}

export async function waitForManagedJob(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const timeout = window.setTimeout(() => {
      cleanup();
      resolve();
    }, normalizedPollAfterMs(milliseconds));
    const onAbort = () => {
      window.clearTimeout(timeout);
      cleanup();
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  throwIfAborted(signal);
}

/** @internal Unit-tested directly. */
export function normalizedPollAfterMs(
  value: unknown,
  fallback = DEFAULT_POLL_AFTER_MS,
): number {
  const milliseconds = Number.isInteger(value) && (value as number) >= 0
    ? value as number
    : fallback;
  return Math.max(MIN_POLL_AFTER_MS, Math.min(MAX_POLL_AFTER_MS, milliseconds));
}

function isHostOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function waitForManagedJobHostOnline(signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (!isHostOffline() || typeof window === "undefined") return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener("online", onOnline);
      signal.removeEventListener("abort", onAbort);
    };
    const onOnline = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    window.addEventListener("online", onOnline);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  throwIfAborted(signal);
}

export function isRetryableManagedJobObservationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; retryable?: unknown; status?: unknown };
  if (candidate.name === "AbortError") return false;
  if (typeof candidate.retryable === "boolean") return candidate.retryable;
  if (error instanceof TypeError) return true;
  return typeof candidate.status === "number" && classifyManagedHttpError(candidate.status).retryable;
}

export async function* observeManagedJob<T>(
  options: ManagedJobObservationOptions<T>,
): AsyncGenerator<T, never, void> {
  const wait = options.wait ?? waitForManagedJob;
  const isRetryable = options.isRetryableError ?? isRetryableManagedJobObservationError;
  const retryAfterMs = options.retryAfterMs ?? managedRetryAfterMs;
  const waitForOnline = options.waitForOnline ?? waitForManagedJobHostOnline;
  let next = options.initial;
  let hasNext = options.initial !== undefined;
  let transientFailures = 0;

  while (true) {
    throwIfAborted(options.signal);
    if (!hasNext) {
      await waitForOnline(options.signal);
      try {
        next = await options.read();
        throwIfAborted(options.signal);
        transientFailures = 0;
      } catch (error) {
        throwIfAborted(options.signal);
        if (!isRetryable(error)) throw error;
        if (isHostOffline()) continue;
        transientFailures += 1;
        const retryInMs = normalizedPollAfterMs(retryAfterMs(error, transientFailures), managedTransientBackoffMs(transientFailures));
        try {
          options.onRetrying?.({ consecutiveFailures: transientFailures, retryInMs, error });
        } catch {
        }
        await wait(retryInMs, options.signal);
        continue;
      }
    }

    yield next as T;
    await wait(
      normalizedPollAfterMs(options.pollAfterMs?.(next as T)),
      options.signal,
    );
    hasNext = false;
    next = undefined;
  }
}

function managedRetryAfterMs(error: unknown): number | undefined {
  return (error as { retryAfterMs?: number } | null)?.retryAfterMs;
}

export type ManagedJobDispatchOptions<T> = Readonly<{
  send: () => Promise<T>;
  signal: AbortSignal;
  isRetryableError?: (error: unknown) => boolean;
  retryAfterMs?: (error: unknown) => number | undefined;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}>;

export async function dispatchManagedJob<T>(
  options: ManagedJobDispatchOptions<T>,
): Promise<T> {
  const wait = options.wait ?? waitForManagedJob;
  const isRetryable = options.isRetryableError ?? isRetryableManagedJobObservationError;
  const retryAfterMs = options.retryAfterMs ?? managedRetryAfterMs;
  let backoffMs = TRANSIENT_RETRY_BASE_MS;

  for (let attempt = 1; ; attempt += 1) {
    throwIfAborted(options.signal);
    try {
      return await options.send();
    } catch (error) {
      throwIfAborted(options.signal);
      if (attempt >= DISPATCH_MAX_ATTEMPTS || !isRetryable(error)) throw error;
      await wait(
        normalizedPollAfterMs(retryAfterMs(error), backoffMs),
        options.signal,
      );
      backoffMs = Math.min(TRANSIENT_RETRY_MAX_MS, backoffMs * 2);
    }
  }
}
