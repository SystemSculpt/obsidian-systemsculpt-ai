import type {
  AgentIncidentFailureMechanism,
  AgentIncidentFailureStage,
} from "./AgentIncidentSchema";
import type {
  AgentIncidentCorrelationInput,
  AgentIncidentRunStateInput,
  AgentIncidentTransportSegmentInput,
} from "./AgentIncidentRecorder";

export type AgentRunFailureCaptureEvent = Readonly<AgentIncidentRunStateInput & {
  kind: "agent_run_failed";
  conversationId: string;
  requestId: string;
  failureAuthority: "server" | "client";
  failureStage: AgentIncidentFailureStage;
  failureMechanism: AgentIncidentFailureMechanism;
  terminalValidation: "validated" | "unvalidated";
  hostProcessState: "responsive";
  chatViewState: "unknown";
  elapsedMs?: number;
  serverRunId?: string;
  incidentId?: string;
  failureCode?: string;
  retryable: boolean;
  assistantTextPartCount: number;
  assistantTextStreamingPartCount: number;
  assistantTextCompletePartCount: number;
  assistantTextCharacterCount: number;
  reasoningPartCount: number;
  reasoningStreamingPartCount: number;
  reasoningCompletePartCount: number;
  reasoningCharacterCount: number;
  assistantOutputPresentBeforeFailure: boolean;
  assistantOutputRetainedInFailedProjection: boolean;
  snapshotPartCount: number;
}>;

export type AgentChatTransportSegmentSummaryEvent = Readonly<
  AgentIncidentCorrelationInput & AgentIncidentTransportSegmentInput
>;
