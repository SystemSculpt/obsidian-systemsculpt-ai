import {
  clampStudioNodeDimension,
  resolveStudioGraphNodeResizeBounds,
  resolveStudioNodeResizeSemantics,
  STUDIO_GRAPH_TEXT_NODE_MAX_FONT_SIZE,
  STUDIO_GRAPH_TEXT_NODE_MIN_FONT_SIZE,
} from "../../../studio/StudioNodeGeometry";
import type { StudioGraphNodeResizePatch } from "./StudioGraphNodeCardTypes";
import {
  resolveStudioGraphResizeZoneDirection,
  type StudioGraphResizeZone,
} from "./StudioGraphNodeResizeFrame";


export type StudioSelectionRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type StudioSelectionResizeNodeSnapshot = {
  nodeId: string;
  kind: string;
  rect: StudioSelectionRect;
  fontSize: number;
  hasAspectMediaContent?: boolean;
  textFillsBox?: boolean;
  interactionLocked?: boolean;
};

export type StudioSelectionResizePatchEntry = {
  nodeId: string;
  patch: StudioGraphNodeResizePatch;
};

type StudioSelectionGroupResizeResult = {
  bounds: StudioSelectionRect;
  scaleX: number;
  scaleY: number;
};

export type StudioSelectionResizeResult = StudioSelectionGroupResizeResult & {
  patches: StudioSelectionResizePatchEntry[];
};

/**
 * Floor for the group scale factor: bounds shrink toward — but never
 * through — zero, so the transform can never invert or divide by zero.
 * @internal Tests assert against this value.
 */
export const STUDIO_SELECTION_MIN_GROUP_SCALE = 0.05;

function isFiniteRect(rect: StudioSelectionRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height)
  );
}

export function computeStudioSelectionBounds(
  rects: Iterable<StudioSelectionRect>
): StudioSelectionRect | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (!isFiniteRect(rect)) {
      continue;
    }
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.left + rect.width);
    bottom = Math.max(bottom, rect.top + rect.height);
  }
  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    return null;
  }
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * New group bounds for a zone drag: the same anchoring rules as the
 * single-node frame — the edge opposite the dragged zone stays fixed.
 * Deltas are canvas-space (already zoom-compensated via
 * resolveStudioCanvasDelta).
 * @internal Unit-tested directly.
 */
export function resolveStudioSelectionGroupResize(params: {
  zone: StudioGraphResizeZone;
  deltaX: number;
  deltaY: number;
  startBounds: StudioSelectionRect;
}): StudioSelectionGroupResizeResult {
  const { startBounds } = params;
  const direction = resolveStudioGraphResizeZoneDirection(params.zone);
  const deltaX = Number.isFinite(params.deltaX) ? params.deltaX : 0;
  const deltaY = Number.isFinite(params.deltaY) ? params.deltaY : 0;

  const minWidth = Math.max(1, startBounds.width * STUDIO_SELECTION_MIN_GROUP_SCALE);
  const minHeight = Math.max(1, startBounds.height * STUDIO_SELECTION_MIN_GROUP_SCALE);
  const width =
    direction.x === 0
      ? startBounds.width
      : Math.max(startBounds.width + direction.x * deltaX, minWidth);
  const height =
    direction.y === 0
      ? startBounds.height
      : Math.max(startBounds.height + direction.y * deltaY, minHeight);

  return {
    bounds: {
      left: direction.x === -1 ? startBounds.left + (startBounds.width - width) : startBounds.left,
      top: direction.y === -1 ? startBounds.top + (startBounds.height - height) : startBounds.top,
      width,
      height,
    },
    scaleX: startBounds.width > 0 ? width / startBounds.width : 1,
    scaleY: startBounds.height > 0 ? height / startBounds.height : 1,
  };
}

export function resolveStudioSelectionResizePatches(params: {
  zone: StudioGraphResizeZone;
  deltaX: number;
  deltaY: number;
  startBounds: StudioSelectionRect;
  nodes: readonly StudioSelectionResizeNodeSnapshot[];
}): StudioSelectionResizeResult {
  const direction = resolveStudioGraphResizeZoneDirection(params.zone);
  const group = resolveStudioSelectionGroupResize(params);
  const { startBounds } = params;
  const xActive = direction.x !== 0;
  const yActive = direction.y !== 0;

  const patches: StudioSelectionResizePatchEntry[] = [];
  for (const node of params.nodes) {
    if (node.interactionLocked) {
      continue;
    }

    const mode = resolveStudioNodeResizeSemantics(node.kind, {
      hasAspectMediaContent: node.hasAspectMediaContent,
      textFillsBox: node.textFillsBox,
    });
    const bounds = resolveStudioGraphNodeResizeBounds({ kind: node.kind }, { textFillsBox: node.textFillsBox });
    const patch: StudioGraphNodeResizePatch = {};

    if (mode === "text") {
      if (xActive) {
        patch.size = {
          width: clampStudioNodeDimension(
            node.rect.width * group.scaleX,
            bounds.minWidth,
            bounds.maxWidth
          ),
        };
      }
      if (yActive) {
        patch.fontSize = clampStudioNodeDimension(
          node.fontSize * group.scaleY,
          STUDIO_GRAPH_TEXT_NODE_MIN_FONT_SIZE,
          STUDIO_GRAPH_TEXT_NODE_MAX_FONT_SIZE
        );
      }
    } else if (mode === "aspect-width") {
      const factor = xActive ? group.scaleX : group.scaleY;
      patch.size = {
        width: clampStudioNodeDimension(
          node.rect.width * factor,
          bounds.minWidth,
          bounds.maxWidth
        ),
      };
    } else {
      const size: NonNullable<StudioGraphNodeResizePatch["size"]> = {};
      if (xActive) {
        size.width = clampStudioNodeDimension(
          node.rect.width * group.scaleX,
          bounds.minWidth,
          bounds.maxWidth
        );
      }
      if (yActive) {
        size.height = clampStudioNodeDimension(
          node.rect.height * group.scaleY,
          bounds.minHeight,
          bounds.maxHeight
        );
      }
      if (size.width !== undefined || size.height !== undefined) {
        patch.size = size;
      }
    }

    patch.position = {
      x: Math.round(group.bounds.left + (node.rect.left - startBounds.left) * group.scaleX),
      y: Math.round(group.bounds.top + (node.rect.top - startBounds.top) * group.scaleY),
    };

    patches.push({ nodeId: node.nodeId, patch });
  }

  return { ...group, patches };
}
