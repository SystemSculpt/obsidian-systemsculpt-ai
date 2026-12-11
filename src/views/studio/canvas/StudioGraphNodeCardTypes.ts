import type { App } from "obsidian";
import type { StudioPresentation } from "../StudioPresentation";
import type { StudioTextEditorMountState } from "../StudioTextEditSessions";
import type { StudioImageBoardEditorHandle } from "./image-board/StudioImageBoardEditor";
import type { StudioMediaModelPickerOpener } from "./StudioGraphInlineConfigPanel";
import type { StudioMediaNodeInputPlan } from "../../../studio/StudioMediaModelCapabilities";
import type { StudioAgentRuns } from '../../../services/codex/StudioAgentRuns';
import type { StudioProjectSessionAutosaveMode } from "../../../studio/StudioProjectSession";
import type {
  StudioAssetRef,
  StudioJsonValue,
  StudioNodeConfigDynamicOptionsSource,
  StudioNodeConfigSelectOption,
  StudioNodeDefinition,
  StudioNodeInstance,
} from "../../../studio/types";
import type { StudioGraphInteractionEngine } from "../StudioGraphInteractionEngine";
import type { StudioNodeDetailMode } from "./StudioGraphNodeDetailMode";
import type { StudioNodeRunDisplayState } from "../StudioRunPresentationState";
import type { StudioNodeActivity } from "../activity/StudioActivity";
import type { StudioNodeConfigPathBrowseOptions } from "../StudioPathFieldPicker";
import type {
  StudioTextNodeMarkdownEditorFactory,
  StudioTextNodeMarkdownEditorSnapshot,
} from "./StudioGraphTextNodeCard";
import type { StudioTextNodeFocusTarget } from "./StudioGraphTextNodeFocus";

export type StudioGraphNodeMutationOptions = {
  mode?: StudioProjectSessionAutosaveMode;
  captureHistory?: boolean;
  historyGroup?: string | symbol;
};

export type StudioGraphNodeResizePatch = {
  size?: { width?: number; height?: number };
  position?: { x: number; y: number };
  fontSize?: number;
};

export type StudioGraphNodeImageBoardOptions = {
  app: App;
  readAsset: (asset: StudioAssetRef) => Promise<ArrayBuffer>;
  storeAsset: (bytes: ArrayBuffer, mimeType: string) => Promise<StudioAssetRef>;
  isEditing: (nodeId: string) => boolean;
  onEditorMounted: (nodeId: string, editor: StudioImageBoardEditorHandle) => void;
  onEditorUnmounted: (nodeId: string, editor: StudioImageBoardEditorHandle) => void;
  onClose: (nodeId: string) => void;
};

export type RenderStudioGraphNodeCardOptions = {
  projectId?: string;
  projectPath?: string;
  agentRuns?: StudioAgentRuns;
  presentation?: StudioPresentation;
  projectNodes?: StudioNodeInstance[];
  getRelatedNodeRunState?: (nodeId: string) => StudioNodeRunDisplayState;
  layer: HTMLElement;
  busy: boolean;
  node: StudioNodeInstance;
  nodeDetailMode: StudioNodeDetailMode;
  inboundEdges?: Array<{
    fromNodeId: string;
    fromPortId: string;
    toPortId: string;
  }>;
  nodeRunState: StudioNodeRunDisplayState;
  nodeActivity?: StudioNodeActivity;
  graphInteraction: StudioGraphInteractionEngine;
  findNodeDefinition: (node: StudioNodeInstance) => StudioNodeDefinition | null;
  resolveAssetPreviewSrc?: (assetPath: string) => string | null;
  onOpenMediaPreview?: (options: {
    kind: "image" | "video";
    path: string;
    src: string;
    title: string;
  }) => void;
  onRunNode: (nodeId: string) => void;
  onCopyTextGenerationPromptBundle: (nodeId: string, button: HTMLButtonElement) => void;
  onToggleTextGenerationOutputLock: (nodeId: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onNodeTitleInput: (node: StudioNodeInstance, title: string) => void;
  onNodeSourceApply?: (nodeId: string, source: string, expectedSource: string) => void;
  onNodeConfigValueChange: (
    nodeId: string,
    key: string,
    value: StudioJsonValue,
    options?: StudioGraphNodeMutationOptions
  ) => void;
  onNodeResize: (
    nodeId: string,
    patch: StudioGraphNodeResizePatch,
    options?: StudioGraphNodeMutationOptions
  ) => void;
  onOpenImageEditor?: (node: StudioNodeInstance) => void;
  imageBoard?: StudioGraphNodeImageBoardOptions;
  onCopyNodeImageToClipboard?: (node: StudioNodeInstance) => void;
  renderMarkdownPreview?: (
    node: StudioNodeInstance,
    markdown: string,
    containerEl: HTMLElement,
    lifetime: AbortSignal
  ) => Promise<void> | void;
  onNodeGeometryMutated: (node: StudioNodeInstance) => void;
  resolveDynamicSelectOptions?: (
    source: StudioNodeConfigDynamicOptionsSource,
    node: StudioNodeInstance
  ) => Promise<StudioNodeConfigSelectOption[]>;
  openMediaModelPicker?: StudioMediaModelPickerOpener;
  resolveMediaNodeInputPlan?: (node: StudioNodeInstance) => StudioMediaNodeInputPlan | null;
  takeTextNodeEditorMountState: (nodeId: string) => StudioTextEditorMountState;
  onRequestTextNodeEdit: (nodeId: string, focusAt?: StudioTextNodeFocusTarget) => void;
  onStopTextNodeEdit: (nodeId: string) => void;
  createTextNodeMarkdownEditor?: StudioTextNodeMarkdownEditorFactory;
  registerTextNodeEditorTeardown?: (
    nodeId: string,
    teardown: () => StudioTextNodeMarkdownEditorSnapshot
  ) => void;
  registerNodeTeardown?: (nodeId: string, teardown: () => void) => void;
  onRevealPathInFinder: (path: string) => void;
  pathBrowseOptions?: StudioNodeConfigPathBrowseOptions;
  resolveNodeBadge?: (node: StudioNodeInstance) => {
    text: string;
    tone?: "neutral" | "warning";
    title?: string;
  } | null;
};
