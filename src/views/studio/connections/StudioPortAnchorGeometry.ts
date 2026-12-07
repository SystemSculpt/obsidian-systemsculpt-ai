import type { StudioNodeInstance } from "../../../studio/types";
import { resolveStudioGraphNodeWidth } from "../../../studio/StudioNodeGeometry";

/** @internal */
export const STUDIO_PORT_EDGE_INSET = 0;

/** @internal */
export const STUDIO_PORT_FALLBACK_LOCAL_Y = 52;

export type StudioPortAnchorDirection = "in" | "out";

export type StudioPortLocalOffset = { dx: number; dy: number };

export function resolveStudioPortAnchorWorldPoint(params: {
  node: Pick<StudioNodeInstance, "position" | "kind" | "config">;
  direction: StudioPortAnchorDirection;
  measuredOffset?: StudioPortLocalOffset | null;
}): { x: number; y: number } {
  const { node, direction, measuredOffset } = params;
  const width = resolveStudioGraphNodeWidth(node);
  const dx =
    measuredOffset?.dx ??
    (direction === "out" ? width - STUDIO_PORT_EDGE_INSET : STUDIO_PORT_EDGE_INSET);
  const dy = measuredOffset?.dy ?? STUDIO_PORT_FALLBACK_LOCAL_Y;
  return { x: node.position.x + dx, y: node.position.y + dy };
}
