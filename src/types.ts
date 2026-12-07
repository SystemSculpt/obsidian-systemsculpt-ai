import type { ManagedMultipartPart } from "./services/managed/ManagedTypes";
import type { ClaudePermissionMode } from "./services/claude/ClaudeExecutionOptions";
import type { CodexApprovalMode } from "./services/codex/CodexApprovalPolicy";
import { LogLevel } from "./utils/errorHandling";
import type { ToolCall } from "./types/toolCalls";
import { DEFAULT_DIRS } from "./core/settings/defaultDirectories";
import type { WorkflowEngineSettings } from "./types/workflows";
import { createDefaultWorkflowEngineSettings } from "./types/workflows";
import { CURRENT_SCHEMA_VERSION } from "./core/settings/migrations/schemaVersion";

export { LogLevel };
/** @internal Tests import ToolCall beside the other chat message types. */
export type { ToolCall };

export type {
  WorkflowEngineSettings,
  WorkflowSkipEntry,
} from "./types/workflows";

export { createDefaultWorkflowEngineSettings } from "./types/workflows";

export interface PendingRecorderCapture {
  filePath: string;
  startedAt: number;
  durationMs: number;
  sizeBytes: number;
  stopReason: "manual" | "background-hidden" | "background-pagehide" | "interrupted" | "size-limit";
  destination: "note" | "chat";
  transcriptionIntent?: "automatic" | "manual";
  operationId?: string;
  recoveryBlocked?: "conflicting-operation-ids";
  captureInProgress?: true;
  discarded?: true;
}

export type PendingAudioProcessorUploadSource =
  | Readonly<{
    kind: "vault";
    filePath: string;
    modifiedAt: number;
  }>
  | Readonly<{
    kind: "staged";
    stagingId: string;
    manifestSha256: string;
  }>;

export interface PendingAudioProcessorUpload {
  jobId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  source: PendingAudioProcessorUploadSource;
  partSizeBytes: number;
  totalParts: number;
  uploadedParts: ManagedMultipartPart[];
  updatedAt: number;
}

export type AudioProcessorOutputPreset =
  | "detailed"
  | "meeting_brief"
  | "clean_transcript";

export const LICENSE_URL = "https://systemsculpt.com/pricing";

export interface SystemSculptSettings {
  codexModel?: string;
  codexThinkingLevel?: string;
  codexServiceTier?: string;
  textExecutionBackend?: "systemsculpt" | "codex" | "claude";
  textExecutionBackendExplicit?: boolean;
  codexApprovalMode?: CodexApprovalMode;
  claudeModel?: string;
  claudePermissionMode?: ClaudePermissionMode;
  vaultInstanceId?: string;

  thinAgentClientId?: string;

  relativeLineNumbersEnabled?: boolean;

  schemaVersion?: number;

  embeddingsVectorFormatVersion?: number;

  licenseKey: string;
  licenseValid: boolean;
  userName?: string;
  displayName?: string;
  userEmail?: string;
  subscriptionStatus?: string;
  chatsDirectory: string;
  knownChatsDirectories?: string[];
  savedChatsDirectory?: string;
  lastValidated: number;
  recordingsDirectory: string;
  pendingRecorderCaptures: PendingRecorderCapture[];
  pendingAudioProcessorUploads?: PendingAudioProcessorUpload[];
  autoTranscribeRecordings: boolean;
  autoPasteTranscription: boolean;
  keepRecordingsAfterTranscription: boolean;
  postProcessingPrompt: string;
  postProcessingEnabled: boolean;
  cleanTranscriptionOutput: boolean;
  audioProcessorOutputPreset: AudioProcessorOutputPreset;
  autoSubmitAfterTranscription: boolean;
  transcriptionOutputFormat?: "markdown" | "srt";
  attachmentsDirectory?: string;
  extractionsDirectory: string;
  workflowEngine: WorkflowEngineSettings;
  phoneCapturesEnabled: boolean;
  phoneCapturesFolder: string;
  phoneCapturesMeetingsFolder: string;
  phoneCapturesAskBeforeSaving: boolean;
  phoneCapturesLinked: boolean;
  phoneHandoffsAutoRun: boolean;

  favoriteChats: string[];
  favoriteStudioSessions: string[];
  favoriteImageModels: string[];
  favoriteVideoModels: string[];

  showDiagnostics: boolean;
  logLevel: LogLevel;
  debugMode: boolean;
  
  defaultChatTag: string;

  chatFontSize: "small" | "medium" | "large";

  reduceChatMotion: boolean;

  studioDefaultProjectsFolder: string;
  studioRunRetentionMaxRuns: number;
  studioRunRetentionMaxArtifactsMb: number;

  embeddingsEnabled: boolean;
  embeddingsExclusions: {
    folders: string[];
    patterns: string[];
    ignoreChatHistory: boolean;
    respectObsidianExclusions: boolean;
  };
  embeddingsPortableIndex?: boolean;
  
  automaticBackupsEnabled: boolean;
  automaticBackupInterval: number;
  automaticBackupRetentionDays: number;

}

export const DEFAULT_SETTINGS: SystemSculptSettings = {
  textExecutionBackend: "systemsculpt", textExecutionBackendExplicit: false,
  codexModel: "", codexThinkingLevel: "", codexServiceTier: "default", codexApprovalMode: "auto",
  claudeModel: "", claudePermissionMode: "auto",
  vaultInstanceId: "",
  relativeLineNumbersEnabled: false,
  schemaVersion: CURRENT_SCHEMA_VERSION,
  embeddingsVectorFormatVersion: 0,
  licenseKey: "",
  licenseValid: false,
  chatsDirectory: DEFAULT_DIRS.chatsDirectory,
  lastValidated: 0,
  recordingsDirectory: DEFAULT_DIRS.recordingsDirectory,
  pendingRecorderCaptures: [],
  pendingAudioProcessorUploads: [],
  autoTranscribeRecordings: true,
  autoPasteTranscription: true,
  keepRecordingsAfterTranscription: true,
  postProcessingPrompt:
    `Clean up the transcript without changing what language anyone used.

Please:
- Fix obvious transcription errors, grammar, punctuation, and capitalization
- Remove filler words (um, uh, like, you know)
- Format into clear paragraphs
- Maintain the original meaning, terminology, and speaker's voice
- Preserve every original language and writing system, including code-switches
- Keep personal, company, product, and place names as transcribed
- Never translate, transliterate, anglicize, or normalize the transcript into another language`,
  postProcessingEnabled: false,
  cleanTranscriptionOutput: false,
  audioProcessorOutputPreset: "detailed",
  autoSubmitAfterTranscription: false,
  transcriptionOutputFormat: "markdown",
  extractionsDirectory: DEFAULT_DIRS.extractionsDirectory,
  workflowEngine: createDefaultWorkflowEngineSettings(),
  phoneCapturesEnabled: true,
  phoneCapturesFolder: "SystemSculpt/Inbox",
  phoneCapturesMeetingsFolder: "SystemSculpt/Meetings",
  phoneCapturesAskBeforeSaving: false,
  phoneCapturesLinked: false,
  phoneHandoffsAutoRun: false,

  favoriteChats: [],
  favoriteStudioSessions: [],
  favoriteImageModels: [],
  favoriteVideoModels: [],

  showDiagnostics: false,
  logLevel: LogLevel.WARNING,
  debugMode: false,
  defaultChatTag: "",
  chatFontSize: "medium",
  reduceChatMotion: false,

  studioDefaultProjectsFolder: DEFAULT_DIRS.studioDefaultProjectsFolder,
  studioRunRetentionMaxRuns: 100,
  studioRunRetentionMaxArtifactsMb: 1024,

  embeddingsEnabled: false,
  embeddingsExclusions: {
    folders: [],
    patterns: [],
    ignoreChatHistory: true,
    respectObsidianExclusions: true
  },
  embeddingsPortableIndex: true,
  
  automaticBackupsEnabled: true,
  automaticBackupInterval: 24,
  automaticBackupRetentionDays: 30,
  
};

export type ChatRole = "user" | "assistant" | "system" | "tool";

interface ImageContent {
  type: "image_url";
  image_url: {
    url: string;
  };
}

interface TextContent {
  type: "text";
  text: string;
}

export type MultiPartContent = TextContent | ImageContent;

export interface ChatAttachmentContentRef {
  schema: "systemsculpt-chat-attachment-v1";
  payload: "image-bytes" | "utf8-content-part";
  sha256: string;
  byteLength: number;
}

export interface ChatAttachmentMetadata {
  id: string;
  name: string;
  mimeType: string;
  byteLength: number;
  kind: "document" | "image" | "text";
  contentPartIndex: number;
  contentRef?: ChatAttachmentContentRef;
}

interface UrlCitation {
  url: string;
  title: string;
  content?: string;
  start_index?: number;
  end_index?: number;
}

interface Annotation {
  type: string;
  url_citation?: UrlCitation;
}

export type MessagePart =
  | {
      id: string;
      type: "reasoning";
      timestamp: number;
      data: string;
    }
  | {
      id: string;
      type: "content";
      timestamp: number;
      data: string | MultiPartContent[];
    }
  | {
      id:string;
      type: "tool_call";
      timestamp: number;
      data: ToolCall;
    };

export interface ChatMessage {
  role: ChatRole;
  content: string | MultiPartContent[] | null;
  message_id: string;
  responseDurationMs?: number;
  attachmentMetadata?: ChatAttachmentMetadata[];
  documentContext?: {
    documentIds: string[];
  };
  annotations?: Annotation[];
  tool_call_id?: string;
  name?: string;
  tool_calls?: ToolCall[];
  reasoning?: string;
  reasoning_details?: unknown[];
  messageParts?: MessagePart[];
  streaming?: boolean;
  terminalOutcome?: "cancelled" | "failed";
  terminalReportId?: string;
  terminalIncidentId?: string;
  terminalFailureCode?: string;
  terminalFailureMessage?: string;
  terminalRetryable?: boolean;
  terminalServerRunId?: string;
}
