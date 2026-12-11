import { requestAgentBootstrap } from "./Bootstrap";
import { readBoundedText, responseErrorPayload } from "./ManagedHttpResponse";
import {
  getPlatformResponseDeliveryMode,
  platformTransferTimeoutMs,
  type PlatformRequestClient,
  type PlatformResponseDeliveryMode,
} from "../../services/PlatformRequestClient";
import {
  THIN_AGENT_ACCEPT_EVENTS_HEADER,
  THIN_AGENT_CONNECTIVITY_PATH,
  THIN_AGENT_LIVE_DELTA_EVENT_KIND,
  THIN_AGENT_MESSAGES_PATH,
  THIN_AGENT_TURN_PATH,
  type ThinAgentBootstrapRequest,
  type ThinAgentBootstrapResponse,
} from "../../services/managed/ThinAgentV1Contract";
import {
  parseAgentCommand,
  parseAgentServerEvent,
  type AgentApprovalCommand,
  type AgentCancelCommand,
  type AgentCommandKind,
  type AgentRegenerateCommand,
  type AgentServerEvent,
  type AgentSubmitCommand,
  type AgentToolResultCommand,
} from "./Protocol";
import { parseBoundedServerTiming } from "../../utils/serverTiming";
import type {
  AgentConnectionPort,
  AgentConnectionState,
} from "./AuthoritativeSession";


export type AgentStreamingTransportOptions = Readonly<{
  baseUrl: string;
  licenseKey: () => string;
  pluginVersion: string;
  bootstrapRequest: () => ThinAgentBootstrapRequest;
  requestClient: Pick<PlatformRequestClient, "request">
    & Partial<Pick<PlatformRequestClient, "prewarmStreamingFetch">>;
  isAuthoritativeFrame?: (value: unknown) => boolean;
  monotonicNow?: () => number;
  onTiming?: (event: AgentTransportTimingEvent) => void;
  onSegmentSummary?: (event: AgentTransportSegmentSummaryEvent) => void;
  classifyResponseDelivery?: (
    response: Response,
  ) => PlatformResponseDeliveryMode | undefined;
}>;

export type AgentTransportTimingEvent = Readonly<{
  milestone:
    | "command_dispatch_started"
    | "response_available"
    | "first_body_chunk"
    | "first_sse_frame"
    | "first_assistant_sse_frame"
    | "assistant_sse_frame_delivery_completed"
    | "command_ack_sse_frame"
    | "command_ack_sse_frame_delivery_completed"
    | "terminal_sse_frame"
    | "terminal_sse_frame_delivery_completed";
  requestId: string;
  commandKind: AgentCommandKind;
  commandSegmentOrdinal: number;
  toolCallId?: string;
  observedAtMonotonicMs: number;
  responseDeliveryMode?: PlatformResponseDeliveryMode;
  status?: number;
  latencyTraceId?: string;
  serverTimingAppMs?: number;
  serverTimingAuthMs?: number;
}>;

export type AgentTransportSegmentCloseReason =
  | "clean_eof"
  | "aborted"
  | "superseded"
  | "request_failed"
  | "response_rejected"
  | "read_failed"
  | "decode_failed"
  | "invalid_event"
  | "oversized_event"
  | "delivery_failed"
  | "stream_failed";

export type AgentTransportSegmentSummaryEvent = Readonly<{
  requestId: string;
  commandKind: AgentCommandKind;
  commandSegmentOrdinal: number;
  toolCallId?: string;
  closeReason: AgentTransportSegmentCloseReason;
  durationMs: number;
  receivedBytes: number;
  nonEmptyRawChunkCount: number;
  sseEventCount: number;
  acceptedFrameCount: number;
  deliveredFrameCount: number;
  metricsTruncated: boolean;
}>;

type BootstrapAccess = Readonly<{
  response: ThinAgentBootstrapResponse;
  expiresAt: number;
}>;

const ACCESS_REFRESH_MARGIN_MS = 5_000;
const ACCESS_BACKGROUND_REFRESH_WINDOW_MS = 20_000;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_TIMEOUT_MS = platformTransferTimeoutMs(MAX_SNAPSHOT_BYTES);
const MAX_EVENT_BYTES = 64 * 1024 * 1024;
const MAX_SEGMENT_RECEIVED_BYTES = MAX_EVENT_BYTES;
const MAX_SEGMENT_OBSERVATION_COUNT = 10_000;
const MAX_SEGMENT_DURATION_MS = 7 * 24 * 60 * 60 * 1_000;
const LATENCY_TRACE_HEADER = "x-systemsculpt-agent-latency-trace";
const LATENCY_TRACE_ID = /^[a-f0-9]{32}$/u;
const AGENT_SERVER_TIMING_NAMES = Object.freeze({
  app: "appMs",
  auth: "authMs",
} as const);

type MutableAgentTransportSegmentMetrics = {
  closeReason: AgentTransportSegmentCloseReason | null;
  receivedBytes: number;
  nonEmptyRawChunkCount: number;
  sseEventCount: number;
  acceptedFrameCount: number;
  deliveredFrameCount: number;
  metricsTruncated: boolean;
};

type AgentTransportSegmentCounter = Exclude<
  keyof MutableAgentTransportSegmentMetrics,
  "closeReason" | "metricsTruncated"
>;

function addBoundedSegmentMetric(
  metrics: MutableAgentTransportSegmentMetrics,
  key: AgentTransportSegmentCounter,
  amount: number,
  maximum: number,
): void {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    metrics[key] = maximum;
    metrics.metricsTruncated = true;
    return;
  }
  if (amount === 0) return;
  const current = metrics[key];
  if (current >= maximum || amount > maximum - current) {
    metrics[key] = maximum;
    metrics.metricsTruncated = true;
    return;
  }
  metrics[key] = current + amount;
}

function isInitialSessionSnapshot(
  value: unknown,
  conversationId: string,
): boolean {
  try {
    return parseAgentServerEvent(value, conversationId).kind
      === "session_snapshot";
  } catch {
    return false;
  }
}

const SSE_FRAGMENT_FLUSH_COUNT = 1_024;
const SSE_BOUNDARY_PREFIXES = ["\r\n\r", "\r\n", "\n\r", "\r", "\n"] as const;

function trailingBoundaryPrefixLength(value: string): number {
  for (const prefix of SSE_BOUNDARY_PREFIXES) {
    if (value.endsWith(prefix)) return prefix.length;
  }
  return 0;
}

function segmentFrameKind(
  frame: unknown,
  conversationId: string,
  command: Readonly<{
    requestId: string;
    commandKind: AgentCommandKind;
    toolCallId?: string;
  }>,
): "assistant_snapshot" | "command_ack" | "terminal" | null {
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return null;
  const record = frame as Record<string, unknown>;
  if (record.conversation_id !== conversationId
    || record.request_id !== command.requestId) return null;
  const kind = record.kind;
  if (kind === "assistant_snapshot" || kind === "assistant_delta") {
    return "assistant_snapshot";
  }
  if (kind === "terminal") return "terminal";
  if (kind !== "command_ack" || record.command_kind !== command.commandKind) {
    return null;
  }
  if (
    (record.command_kind === "client_tool_result"
      || record.command_kind === "client_tool_approval")
    && record.tool_call_id !== command.toolCallId
  ) return null;
  return "command_ack";
}

async function cancelReaderSafely(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // empty
  }
}

export class AgentStreamingTransport
implements AgentConnectionPort {
  private connectionState: AgentConnectionState = "idle";
  private readonly frameListeners =
    new Set<(frame: AgentServerEvent) => void>();
  private readonly stateListeners =
    new Set<(state: AgentConnectionState) => void>();
  private access: BootstrapAccess | null = null;
  private accessRequest: Promise<BootstrapAccess> | null = null;
  private readonly inFlight = new Set<AbortController>();
  private disposed = false;
  private connectGeneration = 0;
  private nextCommandSegmentOrdinal = 0;

  public constructor(
    private readonly options: AgentStreamingTransportOptions,
  ) {}

  public get state(): AgentConnectionState {
    return this.connectionState;
  }

  public addAuthoritativeFrameListener(
    listener: (frame: AgentServerEvent) => void,
  ): () => void {
    this.frameListeners.add(listener);
    return () => { this.frameListeners.delete(listener); };
  }

  public addConnectionStateListener(
    listener: (state: AgentConnectionState) => void,
  ): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  public async connect(options?: Readonly<{
    reuseWarmAuthority?: boolean;
  }>): Promise<void> {
    if (this.disposed) {
      throw new Error("This chat connection is closed.");
    }
    if (
      options?.reuseWarmAuthority
      && this.connectionState === "open"
      && this.inFlight.size === 0
    ) return;
    const generation = ++this.connectGeneration;
    this.setState("connecting");
    try {
      void this.prewarmStreamingTransport();
      const bootstrap = (await this.ensureBootstrap()).response;
      if (this.disposed || generation !== this.connectGeneration) return;
      await this.synchronize(
        bootstrap.access.token,
        bootstrap.conversation_id,
        generation,
      );
      if (this.disposed || generation !== this.connectGeneration) return;
      this.setState("open");
    } catch (error) {
      if (!this.disposed && generation === this.connectGeneration) {
        this.setState("closed");
      }
      throw error;
    }
  }

  public async forceReconnect(): Promise<void> {
    if (this.disposed) {
      throw new Error("This chat connection is closed.");
    }
    const superseded = [...this.inFlight];
    try {
      await this.connect();
    } finally {
      for (const controller of superseded) controller.abort();
    }
  }

  public async bootstrap(): Promise<ThinAgentBootstrapResponse> {
    return (await this.ensureBootstrap()).response;
  }

  public invalidateBootstrap(): void {
    this.access = null;
  }

  public markUnsynchronized(): void {
    if (!this.disposed) this.setState("closed");
  }

  private async synchronize(
    token: string,
    conversationId: string,
    generation: number,
  ): Promise<void> {
    const response = await this.options.requestClient.request({
      url: `${this.options.baseUrl}${THIN_AGENT_MESSAGES_PATH}`,
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
    });
    if (this.disposed || generation !== this.connectGeneration) return;
    if (!response.ok) {
      if (response.status === 401) this.access = null;
      throw new Error(
        `SystemSculpt could not restore this chat (${response.status}).`,
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(
        await readBoundedText(response, MAX_SNAPSHOT_BYTES),
      ) as unknown;
    } catch (error) {
      if (this.disposed || generation !== this.connectGeneration) return;
      if (error instanceof Error
        && error.message.includes("oversized chat snapshot")) {
        throw error;
      }
      throw new Error("SystemSculpt returned an unusable chat snapshot.");
    }
    if (this.disposed || generation !== this.connectGeneration) return;
    if (!isInitialSessionSnapshot(value, conversationId)
      || !this.emitValue(value, generation)) {
      throw new Error("SystemSculpt returned an unusable chat snapshot.");
    }
  }

  public async sendSubmit(
    command: AgentSubmitCommand | AgentRegenerateCommand,
  ): Promise<void> {
    const parsed = parseAgentCommand(command);
    if (parsed.kind !== "submit" && parsed.kind !== "regenerate") {
      throw new TypeError("sendSubmit accepts only submit and regenerate commands.");
    }
    return this.runTurn(parsed);
  }

  public async sendToolResult(
    command: AgentToolResultCommand,
  ): Promise<void> {
    const parsed = parseAgentCommand(command);
    if (parsed.kind !== "client_tool_result") {
      throw new TypeError("sendToolResult accepts only client tool results.");
    }
    return this.runTurn(parsed);
  }

  public async sendApproval(
    command: AgentApprovalCommand,
  ): Promise<void> {
    const parsed = parseAgentCommand(command);
    if (parsed.kind !== "client_tool_approval") {
      throw new TypeError("sendApproval accepts only client tool approvals.");
    }
    return this.runTurn(parsed);
  }

  public async sendCancel(
    command: AgentCancelCommand,
  ): Promise<void> {
    const parsed = parseAgentCommand(command);
    if (parsed.kind !== "cancel") {
      throw new TypeError("sendCancel accepts only cancellation commands.");
    }
    for (const controller of this.inFlight) controller.abort();
    return this.runTurn(parsed);
  }

  public close(): void {
    this.disposed = true;
    this.connectGeneration += 1;
    for (const controller of this.inFlight) controller.abort();
    this.inFlight.clear();
    this.setState("closed");
  }

  private setState(next: AgentConnectionState): void {
    if (this.connectionState === next) return;
    this.connectionState = next;
    for (const listener of this.stateListeners) listener(next);
  }

  private async ensureBootstrap(): Promise<BootstrapAccess> {
    const current = this.access;
    if (current && current.expiresAt - Date.now() > ACCESS_REFRESH_MARGIN_MS) {
      return current;
    }
    if (this.accessRequest) return this.accessRequest;

    const request = this.requestBootstrap();
    this.accessRequest = request;
    try {
      const access = await request;
      this.access = access;
      return access;
    } finally {
      if (this.accessRequest === request) this.accessRequest = null;
    }
  }

  private refreshExpiringAccessInBackground(): void {
    if (this.disposed) return;
    const current = this.access;
    if (
      current
      && current.expiresAt - Date.now() > ACCESS_BACKGROUND_REFRESH_WINDOW_MS
    ) return;
    this.access = null;
    void this.ensureBootstrap().catch(() => {});
  }

  private async prewarmStreamingTransport(): Promise<void> {
    const prewarm = this.options.requestClient.prewarmStreamingFetch;
    if (!prewarm) return;
    try {
      await prewarm.call(
        this.options.requestClient,
        `${this.options.baseUrl}${THIN_AGENT_CONNECTIVITY_PATH}`,
      );
    } catch {
      // empty
    }
  }

  private async requestBootstrap(): Promise<BootstrapAccess> {
    const bootstrap = await requestAgentBootstrap(this.options);
    const expiresAt = Date.parse(bootstrap.access.expires_at);
    return {
      response: bootstrap,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30_000,
    };
  }

  private async runTurn(command:
    | AgentSubmitCommand
    | AgentRegenerateCommand
    | AgentToolResultCommand
    | AgentApprovalCommand
    | AgentCancelCommand
  ): Promise<void> {
    if (this.disposed) return;
    const generation = this.connectGeneration;
    const bootstrap = (await this.ensureBootstrap()).response;
    const token = bootstrap.access.token;
    if (!this.isCurrentDelivery(generation)) return;
    const commandSegmentOrdinal = ++this.nextCommandSegmentOrdinal;
    const commandTiming = {
      requestId: command.request_id,
      commandKind: command.kind,
      commandSegmentOrdinal,
      ...(command.kind === "client_tool_result"
        || command.kind === "client_tool_approval"
        ? { toolCallId: command.tool_call_id }
        : {}),
    } as const;
    const segmentStartedAtMonotonicMs = this.monotonicNow();
    const segmentMetrics: MutableAgentTransportSegmentMetrics = {
      closeReason: null,
      receivedBytes: 0,
      nonEmptyRawChunkCount: 0,
      sseEventCount: 0,
      acceptedFrameCount: 0,
      deliveredFrameCount: 0,
      metricsTruncated: false,
    };
    this.reportTiming({
      milestone: "command_dispatch_started",
      ...commandTiming,
      observedAtMonotonicMs: this.monotonicNow(),
    });
    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      const response = await this.options.requestClient.request({
        url: `${this.options.baseUrl}${THIN_AGENT_TURN_PATH}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          [THIN_AGENT_ACCEPT_EVENTS_HEADER]: THIN_AGENT_LIVE_DELTA_EVENT_KIND,
        },
        stream: true,
        streamingProbeUrl:
          `${this.options.baseUrl}${THIN_AGENT_CONNECTIVITY_PATH}`,
        allowTransportFallback: false,
        body: command,
        signal: controller.signal,
      });
      const responseDeliveryMode = this.options.classifyResponseDelivery?.(response)
        ?? getPlatformResponseDeliveryMode(response);
      const latencyTraceHeader = response.headers.get(LATENCY_TRACE_HEADER);
      this.reportTiming({
        milestone: "response_available",
        ...commandTiming,
        observedAtMonotonicMs: this.monotonicNow(),
        ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
        status: response.status,
        ...(latencyTraceHeader && LATENCY_TRACE_ID.test(latencyTraceHeader)
          ? { latencyTraceId: latencyTraceHeader }
          : {}),
        ...(() => {
          const serverTiming = parseBoundedServerTiming(
            response.headers.get("server-timing"),
            {
              fields: AGENT_SERVER_TIMING_NAMES,
              maximumHeaderLength: 4_096,
              maximumEntries: 2_048,
            },
          );
          const serverTimingAppMs = serverTiming?.appMs;
          const serverTimingAuthMs = serverTiming?.authMs;
          return {
            ...(serverTimingAppMs === undefined ? {} : { serverTimingAppMs }),
            ...(serverTimingAuthMs === undefined ? {} : { serverTimingAuthMs }),
          };
        })(),
      });
      if (!response.ok || !response.body) {
        segmentMetrics.closeReason = "response_rejected";
        if (response.status === 401) this.access = null;
        const payload = response.ok ? {} : await responseErrorPayload(response);
        const serverAdmissionPossible = ![
          400,
          402,
          404,
          405,
          413,
          422,
          429,
        ].includes(response.status);
        throw Object.assign(new Error(
          `SystemSculpt could not run this message (${response.status}).`,
        ), {
          ...(payload.code ? { code: payload.code } : {}),
          ...(payload.incidentId ? { requestId: payload.incidentId } : {}),
          status: response.status,
          serverAdmissionPossible,
        });
      }
      await this.consume(
        response.body,
        generation,
        controller.signal,
        commandTiming,
        responseDeliveryMode,
        latencyTraceHeader && LATENCY_TRACE_ID.test(latencyTraceHeader)
          ? latencyTraceHeader
          : undefined,
        bootstrap.conversation_id,
        segmentMetrics,
      );
      this.refreshExpiringAccessInBackground();
    } catch (error) {
      segmentMetrics.closeReason ??= this.interruptedSegmentCloseReason(
        generation,
        controller.signal,
      ) ?? "request_failed";
      if (!this.disposed && generation !== this.connectGeneration) {
        return;
      }
      const definitelyRejected = error !== null
        && typeof error === "object"
        && "serverAdmissionPossible" in error
        && (error as { serverAdmissionPossible?: unknown })
          .serverAdmissionPossible === false;
      if (!controller.signal.aborted && !this.disposed && !definitelyRejected) {
        this.setState("closed");
      }
      throw error;
    } finally {
      this.inFlight.delete(controller);
      this.reportSegmentSummary(
        commandTiming,
        segmentStartedAtMonotonicMs,
        segmentMetrics,
      );
    }
  }

  private async consume(
    body: ReadableStream<Uint8Array>,
    generation: number,
    signal: AbortSignal,
    commandTiming: Readonly<{
      requestId: string;
      commandKind: AgentCommandKind;
      commandSegmentOrdinal: number;
      toolCallId?: string;
    }>,
    responseDeliveryMode?: PlatformResponseDeliveryMode,
    latencyTraceId?: string,
    conversationId?: string,
    segmentMetrics?: MutableAgentTransportSegmentMetrics,
  ): Promise<void> {
    const metrics = segmentMetrics ?? {
      closeReason: null,
      receivedBytes: 0,
      nonEmptyRawChunkCount: 0,
      sseEventCount: 0,
      acceptedFrameCount: 0,
      deliveredFrameCount: 0,
      metricsTruncated: false,
    };
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const encoder = new TextEncoder();
    const eventBoundary = /\r?\n\r?\n/gu;
    let boundaryPrefix = "";
    let eventUnits = 0;
    let eventBytes = 0;
    let measuringExactBytes = false;
    let fragments: string[] = [];
    let fragmentBatch: string[] = [];
    let firstRawChunkObserved = false;
    let firstSseFrameObserved = false;
    let firstAssistantFrame: unknown;
    let commandAckFrame: unknown;
    let terminalFrame: unknown;

    const observeAcceptedFrame = (
      frame: unknown,
      stage: "parsed" | "delivered",
    ): void => {
      addBoundedSegmentMetric(
        metrics,
        stage === "parsed" ? "acceptedFrameCount" : "deliveredFrameCount",
        1,
        MAX_SEGMENT_OBSERVATION_COUNT,
      );
      if (stage === "parsed" && !firstSseFrameObserved) {
        firstSseFrameObserved = true;
        this.reportTiming({
          milestone: "first_sse_frame",
          ...commandTiming,
          observedAtMonotonicMs: this.monotonicNow(),
          ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
          ...(latencyTraceId ? { latencyTraceId } : {}),
        });
      }
      if (!conversationId) return;
      const kind = segmentFrameKind(frame, conversationId, commandTiming);
      if (stage === "parsed") {
        if (kind === "assistant_snapshot" && firstAssistantFrame === undefined) {
          firstAssistantFrame = frame;
          this.reportTiming({
            milestone: "first_assistant_sse_frame",
            ...commandTiming,
            observedAtMonotonicMs: this.monotonicNow(),
            ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
            ...(latencyTraceId ? { latencyTraceId } : {}),
          });
        } else if (kind === "command_ack" && commandAckFrame === undefined) {
          commandAckFrame = frame;
          this.reportTiming({
            milestone: "command_ack_sse_frame",
            ...commandTiming,
            observedAtMonotonicMs: this.monotonicNow(),
            ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
            ...(latencyTraceId ? { latencyTraceId } : {}),
          });
        } else if (kind === "terminal" && terminalFrame === undefined) {
          terminalFrame = frame;
          this.reportTiming({
            milestone: "terminal_sse_frame",
            ...commandTiming,
            observedAtMonotonicMs: this.monotonicNow(),
            ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
            ...(latencyTraceId ? { latencyTraceId } : {}),
          });
        }
        return;
      }
      const milestone = frame === firstAssistantFrame
        ? "assistant_sse_frame_delivery_completed"
        : frame === commandAckFrame
          ? "command_ack_sse_frame_delivery_completed"
          : frame === terminalFrame
            ? "terminal_sse_frame_delivery_completed"
            : null;
      if (!milestone) return;
      this.reportTiming({
        milestone,
        ...commandTiming,
        observedAtMonotonicMs: this.monotonicNow(),
        ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
        ...(latencyTraceId ? { latencyTraceId } : {}),
      });
    };

    const appendEventText = (text: string): void => {
      if (!text) return;
      eventUnits += text.length;
      if (!measuringExactBytes && eventUnits * 3 > MAX_EVENT_BYTES) {
        measuringExactBytes = true;
        if (fragmentBatch.length > 0) {
          fragments.push(fragmentBatch.join(""));
          fragmentBatch = [];
        }
        eventBytes = encoder.encode(fragments.join("")).byteLength;
      }
      if (measuringExactBytes) {
        eventBytes += encoder.encode(text).byteLength;
        if (eventBytes > MAX_EVENT_BYTES) {
          metrics.closeReason = "oversized_event";
          throw new Error("SystemSculpt returned an oversized session event.");
        }
      }
      fragmentBatch.push(text);
      if (fragmentBatch.length >= SSE_FRAGMENT_FLUSH_COUNT) {
        fragments.push(fragmentBatch.join(""));
        fragmentBatch = [];
      }
    };
    const takeEventText = (): string => {
      if (fragmentBatch.length > 0) fragments.push(fragmentBatch.join(""));
      const event = fragments.join("");
      fragments = [];
      fragmentBatch = [];
      eventUnits = 0;
      eventBytes = 0;
      measuringExactBytes = false;
      return event;
    };
    const consumeDecodedText = (text: string): void => {
      const input = boundaryPrefix + text;
      boundaryPrefix = "";
      eventBoundary.lastIndex = 0;
      let start = 0;
      for (let match = eventBoundary.exec(input);
        match;
        match = eventBoundary.exec(input)) {
        appendEventText(input.slice(start, match.index));
        const eventText = takeEventText();
        if (eventText.trim()) {
          addBoundedSegmentMetric(
            metrics,
            "sseEventCount",
            1,
            MAX_SEGMENT_OBSERVATION_COUNT,
          );
        }
        if (!this.emit(
          eventText,
          generation,
          signal,
          observeAcceptedFrame,
        )) {
          metrics.closeReason = "invalid_event";
          throw new Error("SystemSculpt returned an invalid session event.");
        }
        start = match.index + match[0].length;
      }
      const remainder = input.slice(start);
      const retainedLength = trailingBoundaryPrefixLength(remainder);
      const appendThrough = remainder.length - retainedLength;
      appendEventText(remainder.slice(0, appendThrough));
      boundaryPrefix = remainder.slice(appendThrough);
    };

    const cancelReader = (): void => {
      void cancelReaderSafely(reader);
    };
    signal.addEventListener("abort", cancelReader, { once: true });
    if (signal.aborted) cancelReader();
    try {
      for (;;) {
        let read: ReadableStreamReadResult<Uint8Array>;
        try {
          read = await reader.read();
        } catch (error) {
          metrics.closeReason = this.interruptedSegmentCloseReason(
            generation,
            signal,
          ) ?? "read_failed";
          throw error;
        }
        const { done, value } = read;
        if (!done && value.byteLength > 0) {
          addBoundedSegmentMetric(
            metrics,
            "receivedBytes",
            value.byteLength,
            MAX_SEGMENT_RECEIVED_BYTES,
          );
          addBoundedSegmentMetric(
            metrics,
            "nonEmptyRawChunkCount",
            1,
            MAX_SEGMENT_OBSERVATION_COUNT,
          );
        }
        if (!this.isCurrentDelivery(generation, signal)) {
          metrics.closeReason = this.interruptedSegmentCloseReason(
            generation,
            signal,
          ) ?? "stream_failed";
          await cancelReaderSafely(reader);
          return;
        }
        if (done) break;
        if (!firstRawChunkObserved && value.byteLength > 0) {
          firstRawChunkObserved = true;
          this.reportTiming({
            milestone: "first_body_chunk",
            ...commandTiming,
            observedAtMonotonicMs: this.monotonicNow(),
            ...(responseDeliveryMode ? { responseDeliveryMode } : {}),
            ...(latencyTraceId ? { latencyTraceId } : {}),
          });
        }
        let decoded: string;
        try {
          decoded = decoder.decode(value, { stream: true });
        } catch (error) {
          metrics.closeReason = "decode_failed";
          throw error;
        }
        try {
          consumeDecodedText(decoded);
        } catch (error) {
          metrics.closeReason ??= "delivery_failed";
          throw error;
        }
      }
      if (!this.isCurrentDelivery(generation, signal)) {
        metrics.closeReason = this.interruptedSegmentCloseReason(
          generation,
          signal,
        ) ?? "stream_failed";
        return;
      }
      let decoded: string;
      try {
        decoded = decoder.decode();
      } catch (error) {
        metrics.closeReason = "decode_failed";
        throw error;
      }
      try {
        consumeDecodedText(decoded);
      } catch (error) {
        metrics.closeReason ??= "delivery_failed";
        throw error;
      }
      appendEventText(boundaryPrefix);
      boundaryPrefix = "";
      if (eventUnits > 0) {
        const finalEvent = takeEventText();
        if (finalEvent.trim()) {
          addBoundedSegmentMetric(
            metrics,
            "sseEventCount",
            1,
            MAX_SEGMENT_OBSERVATION_COUNT,
          );
          if (!this.emit(
              finalEvent,
              generation,
              signal,
              observeAcceptedFrame,
            )) {
            metrics.closeReason = "invalid_event";
            throw new Error("SystemSculpt returned an invalid session event.");
          }
        }
      }
      metrics.closeReason = "clean_eof";
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader.releaseLock();
    }
  }

  private emit(
    chunk: string,
    generation = this.connectGeneration,
    signal?: AbortSignal,
    onAccepted?: (frame: unknown, stage: "parsed" | "delivered") => void,
  ): boolean {
    if (!this.isCurrentDelivery(generation, signal)) return true;
    const lines = chunk.split(/\r?\n/u);
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /u, ""));
    if (data.length === 0) {
      return lines.every((line) => {
        const trimmed = line.trim();
        return !trimmed
          || trimmed.startsWith(":")
          || /^(?:event|id|retry):/u.test(trimmed);
      });
    }
    const payload = data.join("\n");
    if (!payload.trim()) return true;
    let frame: unknown;
    try {
      frame = JSON.parse(payload) as unknown;
    } catch {
      return false;
    }
    return this.emitValue(frame, generation, signal, onAccepted);
  }

  private emitValue(
    frame: unknown,
    generation = this.connectGeneration,
    signal?: AbortSignal,
    onAccepted?: (frame: unknown, stage: "parsed" | "delivered") => void,
  ): boolean {
    if (!this.isCurrentDelivery(generation, signal)) return true;
    if (this.options.isAuthoritativeFrame
      && !this.options.isAuthoritativeFrame(frame)) return false;
    onAccepted?.(frame, "parsed");
    for (const listener of this.frameListeners) {
      if (!this.isCurrentDelivery(generation, signal)) return true;
      listener(frame as AgentServerEvent);
    }
    onAccepted?.(frame, "delivered");
    return true;
  }

  private isCurrentDelivery(
    generation: number,
    signal?: AbortSignal,
  ): boolean {
    return !this.disposed
      && generation === this.connectGeneration
      && signal?.aborted !== true;
  }

  private interruptedSegmentCloseReason(
    generation: number,
    signal: AbortSignal,
  ): Extract<AgentTransportSegmentCloseReason, "aborted" | "superseded"> | null {
    if (this.disposed) return "aborted";
    if (generation !== this.connectGeneration) return "superseded";
    return signal.aborted ? "aborted" : null;
  }

  private monotonicNow(): number {
    try {
      const value = this.options.monotonicNow?.()
        ?? (typeof performance !== "undefined" ? performance.now() : 0);
      return Number.isFinite(value) ? value : 0;
    } catch {
      return typeof performance !== "undefined" ? performance.now() : 0;
    }
  }

  private reportTiming(event: AgentTransportTimingEvent): void {
    try {
      this.options.onTiming?.(Object.freeze(event));
    } catch {
      // empty
    }
  }

  private reportSegmentSummary(
    command: Readonly<{
      requestId: string;
      commandKind: AgentCommandKind;
      commandSegmentOrdinal: number;
      toolCallId?: string;
    }>,
    startedAtMonotonicMs: number,
    metrics: MutableAgentTransportSegmentMetrics,
  ): void {
    const endedAtMonotonicMs = this.monotonicNow();
    const rawDurationMs = endedAtMonotonicMs - startedAtMonotonicMs;
    let durationMs = rawDurationMs;
    if (!Number.isFinite(rawDurationMs) || rawDurationMs > MAX_SEGMENT_DURATION_MS) {
      durationMs = MAX_SEGMENT_DURATION_MS;
      metrics.metricsTruncated = true;
    } else if (rawDurationMs < 0) {
      durationMs = 0;
      metrics.metricsTruncated = true;
    }
    durationMs = Math.round(durationMs * 1_000) / 1_000;
    const event: AgentTransportSegmentSummaryEvent = Object.freeze({
      ...command,
      closeReason: metrics.closeReason ?? "stream_failed",
      durationMs,
      receivedBytes: metrics.receivedBytes,
      nonEmptyRawChunkCount: metrics.nonEmptyRawChunkCount,
      sseEventCount: metrics.sseEventCount,
      acceptedFrameCount: metrics.acceptedFrameCount,
      deliveredFrameCount: metrics.deliveredFrameCount,
      metricsTruncated: metrics.metricsTruncated,
    });
    try {
      this.options.onSegmentSummary?.(event);
    } catch {
      // empty
    }
  }
}
