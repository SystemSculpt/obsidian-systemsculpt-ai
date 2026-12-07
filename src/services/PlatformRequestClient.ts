import { requestUrl } from "obsidian";
import { toError } from "../utils/errors";
import { withClientIdentityHeaders } from "./api/clientIdentity";

export type PlatformTransport = "fetch" | "requestUrl";

function preferredTransport(stream: boolean): PlatformTransport {
  return stream && typeof window.fetch === "function" ? "fetch" : "requestUrl";
}

export type PlatformRequestInput = {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: unknown;
  stream?: boolean;
  signal?: AbortSignal;
  cache?: RequestCache;
  licenseKey?: string;
  allowTransportFallback?: boolean;
  transport?: PlatformTransport;
  bodyEncoding?: "json" | "raw";
  responseEncoding?: "text" | "arrayBuffer";
  maxResponseBytes?: number;
  timeoutMs?: number | null;
  streamingProbeUrl?: string;
  onTransportSelected?: (transport: PlatformTransport) => void;
};

export type PlatformResponseDeliveryMode =
  | "fetch_stream"
  | "request_url_buffered";

/**
 * Obsidian's native request gateway may attempt TLS for a loopback HTTP URL.
 * Direct fetch is both the browser-native transport and the only correct local
 * development path for these exact loopback origins.
 * @internal Unit-tested directly.
 */
export function isSafeLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase();
    return hostname === "127.0.0.1"
      || hostname === "localhost"
      || hostname === "[::1]";
  } catch {
    return false;
  }
}

const RESPONSE_DELIVERY_MODE = new WeakMap<Response, PlatformResponseDeliveryMode>();

export function getPlatformResponseDeliveryMode(
  response: Response,
): PlatformResponseDeliveryMode | undefined {
  return RESPONSE_DELIVERY_MODE.get(response);
}

function markResponseDeliveryMode(
  response: Response,
  mode: PlatformResponseDeliveryMode,
): Response {
  RESPONSE_DELIVERY_MODE.set(response, mode);
  return response;
}

type StreamingProbeResult = Readonly<{
  directFetch: boolean;
  expiresAt: number;
}>;

const STREAMING_PROBE_TIMEOUT_MS = 3_000;
const STREAMING_PROBE_SUCCESS_TTL_MS = 5 * 60_000;
const STREAMING_PROBE_FAILURE_TTL_MS = 30_000;

export const PLATFORM_REQUEST_TIMEOUT_MS = 30_000;
const MIN_TRANSFER_BYTES_PER_SECOND = 64 * 1024;
const RAW_UPLOAD_TIMEOUT_FLOOR_MS = 2 * 60_000;

export function platformTransferTimeoutMs(bytes: number): number {
  return PLATFORM_REQUEST_TIMEOUT_MS
    + Math.ceil((Math.max(0, bytes) * 1_000) / MIN_TRANSFER_BYTES_PER_SECOND);
}

/**
 * The client stopped waiting at its deadline. The server may still have
 * received and processed the request, exactly as after a dropped connection.
 * @internal Tests match this error class.
 */
export class PlatformRequestTimeoutError extends Error {
  readonly name = "TimeoutError";
  readonly code = "request_timeout";
  readonly retryable = true;

  constructor(public readonly timeoutMs: number) {
    super(`The request did not finish within ${Math.ceil(timeoutMs / 1_000)} seconds.`);
  }
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted", "AbortError");
}

type Deadline = Readonly<{ at: number; timeoutMs: number }>;

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

async function bufferedResponse(response: Response): Promise<Response> {
  const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function releaseAfterBody(response: Response, release: () => void): Response {
  const source = response.body;
  if (!source) {
    release();
    return response;
  }
  const reader = source.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          release();
          controller.close();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    cancel(reason) {
      release();
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function defaultTimeoutMs(input: PlatformRequestInput, body: ArrayBuffer | string | undefined): number | null {
  if (input.stream) return null;
  const bodyBytes = body === undefined
    ? 0
    : typeof body === "string" ? body.length : body.byteLength;
  const transfer = platformTransferTimeoutMs(bodyBytes + (input.maxResponseBytes ?? 0));
  return input.bodyEncoding === "raw"
    ? Math.max(RAW_UPLOAD_TIMEOUT_FLOOR_MS, transfer)
    : transfer;
}

export class PlatformRequestClient {
  private readonly streamingProbeResults = new Map<string, StreamingProbeResult>();
  private readonly streamingProbeRequests = new Map<string, Promise<boolean>>();

  public async prewarmStreamingFetch(url: string): Promise<boolean> {
    if (preferredTransport(true) !== "fetch") return false;
    return this.probeStreamingFetch(url);
  }

  public async request(input: PlatformRequestInput): Promise<Response> {
    const rawBody = input.bodyEncoding === "raw";
    if (rawBody && input.body !== undefined && !(input.body instanceof ArrayBuffer)) {
      throw new TypeError("Raw platform request bodies must be an ArrayBuffer.");
    }
    if (
      input.maxResponseBytes !== undefined
      && (!Number.isInteger(input.maxResponseBytes) || input.maxResponseBytes < 1)
    ) {
      throw new TypeError("Maximum platform response size must be a positive integer.");
    }
    if (
      input.timeoutMs !== undefined
      && input.timeoutMs !== null
      && (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1)
    ) {
      throw new TypeError("Request timeout must be a positive integer or null.");
    }
    const directLoopbackFetch = input.transport === undefined
      && isSafeLoopbackHttpUrl(input.url);
    let transport = input.transport
      ?? (directLoopbackFetch
        ? "fetch"
        : preferredTransport(input.stream === true));
    if (transport === "fetch" && input.stream && input.streamingProbeUrl) {
      const directFetch = await this.probeStreamingFetch(input.streamingProbeUrl, input.signal);
      if (!directFetch) transport = "requestUrl";
    }
    const headers: Record<string, string> = withClientIdentityHeaders(input.url, rawBody
      ? this.rawRequestHeaders(input.headers, input.body as ArrayBuffer | undefined)
      : {
          "Content-Type": "application/json",
          Accept: input.stream ? "text/event-stream" : "application/json",
          ...(input.licenseKey ? { "x-license-key": input.licenseKey } : {}),
          ...(input.headers || {}),
        });
    const body = typeof input.body === "undefined"
      ? undefined
      : rawBody
        ? input.body as ArrayBuffer
        : JSON.stringify(input.body);
    const timeoutMs = input.timeoutMs === undefined
      ? defaultTimeoutMs(input, body)
      : input.timeoutMs;
    const deadline: Deadline | null = timeoutMs === null
      ? null
      : { at: Date.now() + timeoutMs, timeoutMs };

    if (transport === "fetch" && typeof window.fetch === "function") {
      let responded = false;
      try {
        const send = async (signal?: AbortSignal) => {
          const response = await window.fetch(input.url, {
            method: input.method,
            headers,
            body,
            cache: input.cache ?? "no-store",
            signal,
          });
          responded = true;
          return response;
        };
        const response = deadline === null
          ? await send(input.signal)
          : await this.fetchWithin(input.signal, deadline, input.stream === true, send);
        this.observeTransport(input, "fetch");
        return input.stream
          ? markResponseDeliveryMode(response, "fetch_stream")
          : response;
      } catch (error) {
        if (error instanceof PlatformRequestTimeoutError) throw error;
        if (input.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          throw error;
        }
        const fallback = input.allowTransportFallback ?? input.stream !== true;
        if (responded || directLoopbackFetch || !fallback) throw error;
      }
    }
    if (directLoopbackFetch) {
      throw new TypeError("Direct loopback fetch is unavailable.");
    }

    if (input.signal?.aborted) {
      throw abortError();
    }

    this.observeTransport(input, "requestUrl");
    const result = await this.within(input.signal, deadline, async () => {
      try {
        return await requestUrl({
          url: input.url,
          method: input.method,
          headers,
          body,
          throw: false,
        });
      } catch (error) {
        const failure = toError(error, "The request failed.");
        if (failure.name === "AbortError") throw failure;
        if (error instanceof DOMException && error.name === "AbortError") {
          throw Object.assign(new Error(error.message), { name: "AbortError", cause: error });
        }
        if (failure instanceof TypeError) throw failure;
        throw Object.assign(new TypeError(failure.message), { cause: failure });
      }
    });

    const status = result.status || 500;
    if (
      input.maxResponseBytes !== undefined
      && input.responseEncoding === "arrayBuffer"
      && result.arrayBuffer.byteLength > input.maxResponseBytes
    ) {
      throw new TypeError("Native response exceeded the configured maximum size.");
    }
    const responseHeaders = new Headers();
    const nativeHeaders = (result as typeof result & { headers?: Record<string, string> }).headers;
    if (nativeHeaders) {
      for (const [name, value] of Object.entries(nativeHeaders)) {
        if (typeof value === "string") responseHeaders.set(name, value);
      }
    }
    if (!responseHeaders.has("Content-Type")) {
      responseHeaders.set("Content-Type", input.stream ? "text/event-stream" : "application/json");
    }

    const responseBody = NULL_BODY_STATUSES.has(status)
      ? null
      : input.responseEncoding === "arrayBuffer"
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(result.arrayBuffer));
              controller.close();
            },
          })
        : typeof result.text === "string"
          ? result.text
          : JSON.stringify(result.json || {});
    const response = new Response(responseBody, { status, headers: responseHeaders });
    return input.stream
      ? markResponseDeliveryMode(response, "request_url_buffered")
      : response;
  }

  private async fetchWithin(
    signal: AbortSignal | undefined,
    deadline: Deadline,
    stream: boolean,
    send: (signal: AbortSignal) => Promise<Response>,
  ): Promise<Response> {
    const controller = new AbortController();
    const forward = (): void => controller.abort();
    const unlink = (): void => signal?.removeEventListener("abort", forward);
    signal?.addEventListener("abort", forward, { once: true });
    let response: Response;
    try {
      response = await this.within(
        signal,
        deadline,
        async () => {
          const received = await send(controller.signal);
          return stream ? received : await bufferedResponse(received);
        },
        () => controller.abort(),
      );
    } catch (error) {
      unlink();
      throw error;
    }
    if (!stream) {
      unlink();
      return response;
    }
    return releaseAfterBody(response, unlink);
  }

  private within<T>(
    signal: AbortSignal | undefined,
    deadline: Deadline | null,
    attempt: () => Promise<T>,
    onDeadline?: () => void,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (!deadline && !signal) return attempt();
    const remainingMs = deadline ? deadline.at - Date.now() : 0;
    if (deadline && remainingMs <= 0) {
      return Promise.reject(new PlatformRequestTimeoutError(deadline.timeoutMs));
    }
    return new Promise<T>((resolve, reject) => {
      let timer: number | undefined;
      const settle = (): void => {
        if (timer !== undefined) window.clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
      };
      const aborted = (): void => {
        settle();
        reject(abortError());
      };
      signal?.addEventListener("abort", aborted, { once: true });
      if (deadline) {
        timer = window.setTimeout(() => {
          settle();
          reject(new PlatformRequestTimeoutError(deadline.timeoutMs));
          onDeadline?.();
        }, remainingMs);
      }
      let pending: Promise<T>;
      try {
        pending = Promise.resolve(attempt());
      } catch (error) {
        settle();
        reject(toError(error, "The request failed."));
        return;
      }
      pending.then(
        (value) => {
          settle();
          resolve(value);
        },
        (error: unknown) => {
          settle();
          reject(toError(error, "The request failed."));
        },
      );
    });
  }

  private observeTransport(
    input: PlatformRequestInput,
    transport: PlatformTransport,
  ): void {
    try {
      input.onTransportSelected?.(transport);
    } catch {
    }
  }

  private rawRequestHeaders(
    inputHeaders: Record<string, string> | undefined,
    body: ArrayBuffer | undefined,
  ): Record<string, string> {
    const headers = { ...(inputHeaders || {}) };
    const contentLengthNames = Object.keys(headers).filter(
      (name) => name.toLowerCase() === "content-length",
    );
    if (contentLengthNames.length > 1) {
      throw new TypeError("Raw platform requests cannot contain duplicate Content-Length headers.");
    }
    const contentLengthName = contentLengthNames[0];
    if (!contentLengthName) return headers;

    const declaredLength = headers[contentLengthName];
    if (
      !body
      || !/^(0|[1-9]\d*)$/.test(declaredLength)
      || Number(declaredLength) !== body.byteLength
    ) {
      throw new TypeError("Raw platform request Content-Length must match the ArrayBuffer size.");
    }

    delete headers[contentLengthName];
    return headers;
  }

  private async probeStreamingFetch(url: string, signal?: AbortSignal): Promise<boolean> {
    if (typeof window.fetch !== "function") return false;
    if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError");

    const cacheKey = this.streamingProbeCacheKey(url);
    const cached = this.streamingProbeResults.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.directFetch;

    let request = this.streamingProbeRequests.get(cacheKey);
    if (!request) {
      request = this.performStreamingProbe(url, cacheKey);
      this.streamingProbeRequests.set(cacheKey, request);
      void request.then(
        () => {
          if (this.streamingProbeRequests.get(cacheKey) === request) {
            this.streamingProbeRequests.delete(cacheKey);
          }
        },
        () => {
          if (this.streamingProbeRequests.get(cacheKey) === request) {
            this.streamingProbeRequests.delete(cacheKey);
          }
        },
      );
    }
    return this.awaitStreamingProbe(request, signal);
  }

  private async performStreamingProbe(
    url: string,
    cacheKey: string,
  ): Promise<boolean> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), STREAMING_PROBE_TIMEOUT_MS);

    try {
      const response = await window.fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      void response.body?.cancel().catch(() => undefined);
      this.streamingProbeResults.set(cacheKey, {
        directFetch: true,
        expiresAt: Date.now() + STREAMING_PROBE_SUCCESS_TTL_MS,
      });
      return true;
    } catch {
      this.streamingProbeResults.set(cacheKey, {
        directFetch: false,
        expiresAt: Date.now() + STREAMING_PROBE_FAILURE_TTL_MS,
      });
      return false;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private async awaitStreamingProbe(
    request: Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!signal) return request;
    if (signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
    return new Promise<boolean>((resolve, reject) => {
      const aborted = (): void => {
        signal.removeEventListener("abort", aborted);
        reject(new DOMException("The operation was aborted", "AbortError"));
      };
      signal.addEventListener("abort", aborted, { once: true });
      void request.then(
        (value) => {
          signal.removeEventListener("abort", aborted);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", aborted);
          reject(toError(error, "Streaming transport probe failed."));
        },
      );
    });
  }

  private streamingProbeCacheKey(url: string): string {
    try {
      return new URL(url).origin;
    } catch {
      return url;
    }
  }
}
