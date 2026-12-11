import type { StudioProjectV1 } from "../../studio/types";
import type {
  StudioProjectSessionAutosaveMode,
  StudioProjectSessionMutationReason,
} from "../../studio/StudioProjectSession";
import type { StudioGraphNodeResizePatch } from "./canvas/StudioGraphNodeCardTypes";

export const STUDIO_GRAPH_MIN_ZOOM = 0.02;
export const STUDIO_GRAPH_OVERVIEW_MIN_ZOOM = 0.005;
export const STUDIO_GRAPH_MAX_ZOOM = 5;
export const STUDIO_GRAPH_DEFAULT_ZOOM = 1;

export type StudioGraphZoomMode = "interactive" | "overview";

export type StudioGraphZoomChangeContext = {
  mode: StudioGraphZoomMode;
  settled: boolean;
};

export type PendingConnection = {
  fromNodeId: string;
  fromPortId: string;
};

export type ConnectionDragState = {
  pointerId: number;
  fromNodeId: string;
  fromPortId: string;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  active: boolean;
};

export type ConnectionAutoCreateDescriptor = {
  label: string;
};

export type ConnectionAutoCreateRequest = {
  fromNodeId: string;
  fromPortId: string;
  sourceType: string;
  clientX: number;
  clientY: number;
};

export type StudioGraphProjectMutationOptions = {
  mode?: StudioProjectSessionAutosaveMode;
  captureHistory?: boolean;
};

export type NotifyNodePositionsChangedOptions = {
  nodeIds?: readonly string[];
  shapeIds?: readonly string[];
  recomputeCanvasBounds?: boolean;
  translating?: boolean;
};

type StudioGraphProjectMutator = (project: StudioProjectV1) => boolean | void;

export type StudioGraphInteractionHost = {
  isBusy: () => boolean;
  getCurrentProject: () => StudioProjectV1 | null;
  setError: (error: unknown) => void;
  commitProjectMutation: (
    reason: StudioProjectSessionMutationReason,
    mutator: StudioGraphProjectMutator,
    options?: StudioGraphProjectMutationOptions
  ) => boolean;
  requestRender: () => void;
  onNodeDragStateChange?: (isDragging: boolean) => void;
  onNodePositionsChanged?: (options?: NotifyNodePositionsChangedOptions) => void;
  onSelectionResize?: (
    patches: Array<{ nodeId: string; patch: StudioGraphNodeResizePatch }>,
    options?: StudioGraphProjectMutationOptions
  ) => void;
  resolveNodeDragHoverGroup?: (draggedNodeIds: string[]) => string | null;
  onNodeDragHoverGroupChange?: (groupId: string | null, draggedNodeIds: string[]) => void;
  onNodeDropToGroup?: (groupId: string | null, draggedNodeIds: string[]) => void;
  onGraphZoomChanged?: (zoom: number, context: StudioGraphZoomChangeContext) => void;
  beginDiagramMarquee?: () => void;
  selectDiagramInBounds?: (
    bounds: { left: number; top: number; right: number; bottom: number },
    additive: boolean
  ) => void;
  beginDiagramTranslation?: () => void;
  beginGroupShapeTranslation?: (shapeIds: readonly string[]) => void;
  translateDiagramSelection?: (
    project: StudioProjectV1,
    delta: { x: number; y: number }
  ) => boolean;
  previewDiagramTranslation?: () => void;
  finishDiagramTranslation?: () => void;
  getPortType: (nodeId: string, direction: "in" | "out", portId: string) => string | null;
  portTypeCompatible: (sourceType: string, targetType: string) => boolean;
  describeConnectionAutoCreate?: (sourceType: string) => ConnectionAutoCreateDescriptor | null;
  onConnectionAutoCreateRequested?: (request: ConnectionAutoCreateRequest) => boolean;
};
