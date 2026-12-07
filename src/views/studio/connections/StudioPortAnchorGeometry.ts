import type { StudioNodeInstance } from "../../../studio/types";
import { resolveStudioGraphNodeWidth } from "../../../studio/StudioNodeGeometry";

/**
 * Horizontal inset (world px) of a port pin's centre from the card's vertical
 * edge. Used only as a fallback before a pin has been measured: pins straddle
 * the card border, so their centres sit on the edge itself.
 * @internal Tests assert against this value.
 */
export const STUDIO_PORT_EDGE_INSET = 0;

/**
 * Vertical offset (world px) of a port pin's centre from the card's top, used
 * only as a fallback before a pin has been measured. Ports sit just below the
 * card header; the measured offset replaces this on the first laid-out render.
 * @internal Tests assert against this value.
 */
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
