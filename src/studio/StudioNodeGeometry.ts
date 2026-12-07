import type { StudioNodeInstance, StudioNodeSize } from "./types";


export const STUDIO_GRAPH_DEFAULT_NODE_WIDTH = 280;
export const STUDIO_GRAPH_DEFAULT_NODE_HEIGHT = 164;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_LARGE_TEXT_NODE_WIDTH = STUDIO_GRAPH_DEFAULT_NODE_WIDTH * 2;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_LARGE_TEXT_NODE_MIN_HEIGHT = STUDIO_GRAPH_DEFAULT_NODE_HEIGHT * 2;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_NODE_MIN_WIDTH = 220;
const STUDIO_GRAPH_NODE_MAX_WIDTH = 2000;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_NODE_MIN_HEIGHT = 120;
const STUDIO_GRAPH_NODE_MAX_HEIGHT = 2000;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TERMINAL_DEFAULT_WIDTH = 640;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TERMINAL_DEFAULT_HEIGHT = 420;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TERMINAL_MIN_WIDTH = 360;
const STUDIO_GRAPH_TERMINAL_MAX_WIDTH = 2000;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TERMINAL_MIN_HEIGHT = 220;
const STUDIO_GRAPH_TERMINAL_MAX_HEIGHT = 1600;

/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TEXT_NODE_MIN_WIDTH = 140;
const STUDIO_GRAPH_TEXT_NODE_MAX_WIDTH = 4000;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TEXT_NODE_MIN_HEIGHT = 32;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT = 4000;
/** @internal Tests assert against this value. */
export const STUDIO_GRAPH_TEXT_NODE_DEFAULT_HEIGHT = STUDIO_GRAPH_TEXT_NODE_MIN_HEIGHT + 50;
export const STUDIO_GRAPH_TEXT_NODE_MIN_FONT_SIZE = 10;
export const STUDIO_GRAPH_TEXT_NODE_MAX_FONT_SIZE = 512;
export const STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE = 14;

export const STUDIO_TEXT_NODE_LAYOUT_KEY = "layout";
export const STUDIO_TEXT_NODE_FILL_LAYOUT = "fill";
export const STUDIO_GRAPH_FILL_TEXT_DEFAULT_WIDTH = 320;
export const STUDIO_GRAPH_FILL_TEXT_DEFAULT_HEIGHT = 72;
const STUDIO_GRAPH_FILL_TEXT_MIN_WIDTH = 24;
const STUDIO_GRAPH_FILL_TEXT_MIN_HEIGHT = 16;

export const STUDIO_GRAPH_MEASURED_NODE_MIN_WIDTH = 120;
export const STUDIO_GRAPH_MEASURED_NODE_MIN_HEIGHT = 24;

const STUDIO_TEXT_NODE_LINE_HEIGHT_PX = 22;
const STUDIO_TEXT_NODE_VERTICAL_CHROME_PX = 10;

export type StudioGraphNodeResizeBounds = {
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
};

type StudioNodeGeometrySource = Pick<StudioNodeInstance, "kind" | "config"> &
  Partial<Pick<StudioNodeInstance, "size">>;

function readFiniteNumber(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return numeric;
}

export function clampStudioNodeDimension(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function resolveStudioGraphSafeZoom(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return Math.max(0.1, value);
}

export function resolveStudioCanvasDelta(params: {
  startClientX: number;
  startClientY: number;
  clientX: number;
  clientY: number;
  zoom: number;
}): { deltaX: number; deltaY: number } {
  const zoom = resolveStudioGraphSafeZoom(params.zoom);
  return {
    deltaX: (params.clientX - params.startClientX) / zoom,
    deltaY: (params.clientY - params.startClientY) / zoom,
  };
}

export type StudioNodeResizeMode = "text" | "aspect-width" | "box" | "min-height";

const STUDIO_NODE_RESIZE_MODE_BY_KIND: Readonly<Record<string, StudioNodeResizeMode>> = {
  "studio.text": "text",
  "studio.terminal": "box",
};

export function resolveStudioNodeResizeSemantics(
  kind: string,
  context?: { hasAspectMediaContent?: boolean; textFillsBox?: boolean }
): StudioNodeResizeMode {
  if (context?.textFillsBox === true) {
    return "box";
  }
  const normalizedKind = String(kind || "").trim();
  const declared = STUDIO_NODE_RESIZE_MODE_BY_KIND[normalizedKind];
  if (declared) {
    return declared;
  }
  if (context?.hasAspectMediaContent === true) {
    return "aspect-width";
  }
  return "min-height";
}

function countStudioTextNodeLines(text: unknown): number {
  const value =
    typeof text === "string"
      ? text
      : typeof text === "number" || typeof text === "boolean"
        ? String(text)
        : "";
  return Math.max(1, value.split(/\r\n|\r|\n/).length);
}

/** @internal Unit-tested directly. */
export function estimateStudioTextNodeHeight(lineCount: number): number {
  const lines = Number.isFinite(lineCount) ? Math.max(1, Math.floor(lineCount)) : 1;
  return clampStudioNodeDimension(
    STUDIO_TEXT_NODE_VERTICAL_CHROME_PX + lines * STUDIO_TEXT_NODE_LINE_HEIGHT_PX,
    STUDIO_GRAPH_TEXT_NODE_MIN_HEIGHT,
    STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT
  );
}

function isStudioTextNode(node: Pick<StudioNodeInstance, "kind">): boolean {
  return String(node.kind || "").trim() === "studio.text";
}

export function isStudioFillTextNode(
  node: Pick<StudioNodeInstance, "kind"> & Partial<Pick<StudioNodeInstance, "config">>
): boolean {
  return (
    isStudioTextNode(node) &&
    (node.config as Record<string, unknown> | undefined)?.[STUDIO_TEXT_NODE_LAYOUT_KEY] === STUDIO_TEXT_NODE_FILL_LAYOUT
  );
}

export function isStudioExpandedTextNodeKind(kind: string): boolean {
  const normalizedKind = String(kind || "").trim();
  return (
    normalizedKind === "studio.image_generation" ||
    normalizedKind === "studio.json" ||
    normalizedKind === "studio.script" ||
    normalizedKind === "studio.process" ||
    normalizedKind === "studio.note" ||
    normalizedKind === "studio.text_output" ||
    normalizedKind === "studio.text_generation" ||
    normalizedKind === "studio.transcription" ||
    normalizedKind === "studio.value"
  );
}

function isStudioTerminalNode(node: Pick<StudioNodeInstance, "kind">): boolean {
  return String(node.kind || "").trim() === "studio.terminal";
}

function isStudioLargeLayoutNodeKind(kind: string): boolean {
  return kind === "studio.dataset" || isStudioExpandedTextNodeKind(kind);
}

export function resolveStudioGraphNodeResizeBounds(
  node: Pick<StudioNodeInstance, "kind"> & Partial<Pick<StudioNodeInstance, "config">>,
  context?: { textFillsBox?: boolean }
): StudioGraphNodeResizeBounds {
  if (context?.textFillsBox === true || isStudioFillTextNode(node)) {
    return {
      minWidth: STUDIO_GRAPH_FILL_TEXT_MIN_WIDTH,
      maxWidth: STUDIO_GRAPH_TEXT_NODE_MAX_WIDTH,
      minHeight: STUDIO_GRAPH_FILL_TEXT_MIN_HEIGHT,
      maxHeight: STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT,
    };
  }
  if (isStudioTextNode(node)) {
    return {
      minWidth: STUDIO_GRAPH_TEXT_NODE_MIN_WIDTH,
      maxWidth: STUDIO_GRAPH_TEXT_NODE_MAX_WIDTH,
      minHeight: STUDIO_GRAPH_TEXT_NODE_MIN_HEIGHT,
      maxHeight: STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT,
    };
  }
  if (isStudioTerminalNode(node)) {
    return {
      minWidth: STUDIO_GRAPH_TERMINAL_MIN_WIDTH,
      maxWidth: STUDIO_GRAPH_TERMINAL_MAX_WIDTH,
      minHeight: STUDIO_GRAPH_TERMINAL_MIN_HEIGHT,
      maxHeight: STUDIO_GRAPH_TERMINAL_MAX_HEIGHT,
    };
  }
  const kind = String(node.kind || "").trim();
  const largeLayout = isStudioLargeLayoutNodeKind(kind);
  return {
    minWidth: largeLayout ? STUDIO_GRAPH_DEFAULT_NODE_WIDTH : STUDIO_GRAPH_NODE_MIN_WIDTH,
    maxWidth: STUDIO_GRAPH_NODE_MAX_WIDTH,
    minHeight: largeLayout ? STUDIO_GRAPH_LARGE_TEXT_NODE_MIN_HEIGHT : STUDIO_GRAPH_NODE_MIN_HEIGHT,
    maxHeight: STUDIO_GRAPH_NODE_MAX_HEIGHT,
  };
}

export function resolveStudioNodeDefaultSize(kind: string): StudioNodeSize {
  const normalizedKind = String(kind || "").trim();
  if (normalizedKind === "studio.button") return { width: 360, height: 180 };
  if (normalizedKind === "studio.command_center") return { width: 1160, height: 500 };
  if (normalizedKind === "studio.collection" || normalizedKind === "studio.run_collection") return { width: 1600, height: 300 };
  if (normalizedKind === "studio.text") {
    return {
      width: STUDIO_GRAPH_DEFAULT_NODE_WIDTH,
      height: STUDIO_GRAPH_TEXT_NODE_DEFAULT_HEIGHT,
    };
  }
  if (normalizedKind === "studio.terminal") {
    return {
      width: STUDIO_GRAPH_TERMINAL_DEFAULT_WIDTH,
      height: STUDIO_GRAPH_TERMINAL_DEFAULT_HEIGHT,
    };
  }
  if (isStudioLargeLayoutNodeKind(normalizedKind)) {
    return {
      width: STUDIO_GRAPH_LARGE_TEXT_NODE_WIDTH,
      height: STUDIO_GRAPH_LARGE_TEXT_NODE_MIN_HEIGHT,
    };
  }
  return {
    width: STUDIO_GRAPH_DEFAULT_NODE_WIDTH,
    height: STUDIO_GRAPH_DEFAULT_NODE_HEIGHT,
  };
}

function readStoredNodeDimension(
  node: StudioNodeGeometrySource,
  dimension: "width" | "height"
): number | null {
  const sized = readFiniteNumber(node.size?.[dimension]);
  if (sized !== null) {
    return sized;
  }
  return readFiniteNumber((node.config as Record<string, unknown>)?.[dimension]);
}

export const STUDIO_GRAPH_TEXT_NODE_AUTO_MAX_WIDTH = 720;
export const STUDIO_GRAPH_TEXT_NODE_AUTO_MIN_WIDTH = 24;
export const STUDIO_TEXT_NODE_WIDTH_MODE_KEY = "__studio_text_width";
export function isStudioTextNodeAutoWidth(node: StudioNodeGeometrySource): boolean {
  if (!isStudioTextNode(node) || isStudioFillTextNode(node)) return false;
  return (node.config as Record<string, unknown> | undefined)?.[STUDIO_TEXT_NODE_WIDTH_MODE_KEY] !== "fixed";
}

export function resolveStudioFillTextNodeSize(node: StudioNodeGeometrySource): { width: number; height: number } {
  const width = readStoredNodeDimension(node, "width");
  const height = readStoredNodeDimension(node, "height");
  return {
    width: width === null
      ? STUDIO_GRAPH_FILL_TEXT_DEFAULT_WIDTH
      : clampStudioNodeDimension(width, STUDIO_GRAPH_FILL_TEXT_MIN_WIDTH, STUDIO_GRAPH_TEXT_NODE_MAX_WIDTH),
    height: height === null
      ? STUDIO_GRAPH_FILL_TEXT_DEFAULT_HEIGHT
      : clampStudioNodeDimension(height, STUDIO_GRAPH_FILL_TEXT_MIN_HEIGHT, STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT),
  };
}

export function resolveStudioTextNodeWidth(node: StudioNodeGeometrySource): number {
  if (!isStudioTextNode(node)) {
    return STUDIO_GRAPH_DEFAULT_NODE_WIDTH;
  }
  if (isStudioFillTextNode(node)) {
    return resolveStudioFillTextNodeSize(node).width;
  }
  const stored = readStoredNodeDimension(node, "width");
  if (stored === null) {
    return STUDIO_GRAPH_DEFAULT_NODE_WIDTH;
  }
  return clampStudioNodeDimension(
    stored,
    STUDIO_GRAPH_TEXT_NODE_MIN_WIDTH,
    STUDIO_GRAPH_TEXT_NODE_MAX_WIDTH
  );
}

export function resolveStudioTextNodeHeight(
  node: StudioNodeGeometrySource,
  measuredElement?: Pick<HTMLElement, "offsetHeight"> | null
): number {
  if (!isStudioTextNode(node)) {
    return STUDIO_GRAPH_DEFAULT_NODE_HEIGHT;
  }
  if (isStudioFillTextNode(node)) {
    return resolveStudioFillTextNodeSize(node).height;
  }
  const measured = measuredElement?.offsetHeight;
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return clampStudioNodeDimension(
      measured,
      STUDIO_GRAPH_TEXT_NODE_MIN_HEIGHT,
      STUDIO_GRAPH_TEXT_NODE_MAX_HEIGHT
    );
  }
  return estimateStudioTextNodeHeight(
    countStudioTextNodeLines((node.config as Record<string, unknown>)?.value)
  );
}

export function resolveStudioTextNodeFontSize(node: StudioNodeGeometrySource): number {
  if (!isStudioTextNode(node)) {
    return STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE;
  }
  const configured = readFiniteNumber((node.config as Record<string, unknown>)?.fontSize);
  if (configured === null) {
    return STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE;
  }
  return clampStudioNodeDimension(
    configured,
    STUDIO_GRAPH_TEXT_NODE_MIN_FONT_SIZE,
    STUDIO_GRAPH_TEXT_NODE_MAX_FONT_SIZE
  );
}

export function resolveStudioGraphNodeWidth(node: StudioNodeGeometrySource): number {
  if (isStudioTextNode(node)) {
    return resolveStudioTextNodeWidth(node);
  }
  const bounds = resolveStudioGraphNodeResizeBounds(node);
  const stored = readStoredNodeDimension(node, "width");
  if (stored !== null) {
    return clampStudioNodeDimension(stored, bounds.minWidth, bounds.maxWidth);
  }
  return resolveStudioNodeDefaultSize(node.kind).width;
}

export function resolveStudioGraphNodeMinHeight(node: StudioNodeGeometrySource): number {
  if (isStudioFillTextNode(node)) {
    return resolveStudioFillTextNodeSize(node).height;
  }
  if (isStudioTextNode(node)) {
    return 0;
  }
  const bounds = resolveStudioGraphNodeResizeBounds(node);
  const stored = readStoredNodeDimension(node, "height");
  if (stored !== null) {
    return clampStudioNodeDimension(stored, bounds.minHeight, bounds.maxHeight);
  }
  if (isStudioTerminalNode(node)) {
    return STUDIO_GRAPH_TERMINAL_DEFAULT_HEIGHT;
  }
  if (isStudioExpandedTextNodeKind(node.kind)) {
    return STUDIO_GRAPH_LARGE_TEXT_NODE_MIN_HEIGHT;
  }
  return 0;
}

export function resolveMeasuredStudioNodeWidth(
  measured: number | null | undefined,
  node?: StudioNodeGeometrySource
): number {
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return Math.max(STUDIO_GRAPH_MEASURED_NODE_MIN_WIDTH, measured);
  }
  return Math.max(
    STUDIO_GRAPH_MEASURED_NODE_MIN_WIDTH,
    node ? resolveStudioGraphNodeWidth(node) : STUDIO_GRAPH_DEFAULT_NODE_WIDTH
  );
}

export function resolveMeasuredStudioNodeHeight(measured: number | null | undefined): number {
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return Math.max(STUDIO_GRAPH_MEASURED_NODE_MIN_HEIGHT, measured);
  }
  return STUDIO_GRAPH_DEFAULT_NODE_HEIGHT;
}
