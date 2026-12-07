import type { StudioAssetRef } from "./types";
import { encodeStudioImageBoard, type StudioEncodedImageBoard } from "./StudioImageBoardEncoding";
import {
  studioImageBoardHasEdits,
  studioImageBoardLayerIsVisible,
  studioImageBoardLensView,
  studioImageBoardOutputFrame,
  type StudioImageBoard,
  type StudioImageBoardLayer,
  type StudioImageBoardLensShape,
  type StudioImageBoardMagnifyLayer,
  type StudioImageBoardRedactLayer,
  type StudioImageBoardShapeLayer,
  type StudioImageBoardTextLayer,
} from "./StudioImageBoard";
import { layoutStudioFillText } from "./StudioFillText";
import {
  applyAffine,
  boxLocalTransform,
  boxSizePx,
  convexHull,
  framesOverlap,
  invertAffine,
  multiplyAffine,
  scaleAffine,
  translateAffine,
  viewTransform,
  type StudioImageBoardAffine,
  type StudioImageBoardFrame,
  type StudioImageBoardPoint,
  type StudioImageBoardSize,
} from "./StudioImageBoardGeometry";
import {
  createStudioRedactionGenerator,
  planStudioImageBoardRedactions,
  rasterizeStudioRedactionMask,
  resolveStudioRedactionGrid,
  studioImageBoardPaintReach,
  synthesizeStudioRedactionFill,
} from "./StudioImageBoardRedaction";


export type StudioImageBoardImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
};

export type StudioImageBoardDecodedImage = StudioImageBoardImage & { close: () => void };

export type StudioImageBoardScene = {
  board: StudioImageBoard;
  baseSize: StudioImageBoardSize;
  base: StudioImageBoardImage | null;
  images: ReadonlyMap<string, StudioImageBoardImage>;
};

export type StudioImageBoardPaintOptions = {
  view: StudioImageBoardFrame;
  skipLayerId?: string | null;
  dimOutside?: StudioImageBoardFrame | null;
  scratch?: StudioImageBoardScratch;
};

export type StudioRenderedImageBoard = StudioEncodedImageBoard & {
  width: number;
  height: number;
};

/** @internal Tests assert against this value. */
export const STUDIO_IMAGE_BOARD_MAX_OUTPUT_SIDE = 8192;
export const STUDIO_IMAGE_BOARD_RENDER_UNAVAILABLE =
  "Image rendering is unavailable here, so this edited image cannot be produced.";

const INK = "#000000";
const HIGHLIGHT_ALPHA = 0.4;
const CROP_MASK = "rgba(0, 0, 0, 0.58)";
const REDACT_EDGE_PX = 1;
const LENS_RIM = 0.005;
const LENS_CORNER = 0.09;
const LENS_SHADOW_BLUR = 0.1;
const LENS_SHADOW_DROP = 0.035;
const LENS_SHADOW = "rgba(0, 0, 0, 0.5)";
const LENS_EDGE_COLOR = "rgba(0, 0, 0, 0.4)";
const LENS_BEAM_NEAR = 0.34;
const LENS_BEAM_FAR = 0.08;
const LENS_BEAM_EDGE = 0.7;
const LENS_ROUND_STEPS = 48;
const LENS_CORNER_STEPS = 6;
const LENS_GLASS_MAX_SIDE = 4096;
const LENS_MAX_DEPTH = 3;
const REDACT_GRAIN_TILE = 64;
const REDACT_GRAIN_ALPHA = 0.02;
const REDACT_GRAIN_READY = new WeakSet<HTMLCanvasElement>();

export class StudioImageBoardScratch {
  private readonly canvases = new Map<string, HTMLCanvasElement>();

  context(key: string, width: number, height: number, readback: boolean = false): CanvasRenderingContext2D {
    let canvas = this.canvases.get(key);
    if (!canvas) {
      canvas = createEl("canvas");
      this.canvases.set(key, canvas);
    }
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (canvas.width !== nextWidth) canvas.width = nextWidth;
    if (canvas.height !== nextHeight) canvas.height = nextHeight;
    const context = canvas.getContext("2d", readback ? { willReadFrequently: true } : undefined);
    if (!context) {
      throw new Error(STUDIO_IMAGE_BOARD_RENDER_UNAVAILABLE);
    }
    return context;
  }

  dispose(): void {
    for (const canvas of this.canvases.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.canvases.clear();
  }
}

type ScratchSource = Pick<StudioImageBoardScratch, "context">;

function scratchAt(scratch: StudioImageBoardScratch, depth: number): ScratchSource {
  return depth === 0
    ? scratch
    : { context: (key, width, height, readback) => scratch.context(`${key}@${depth}`, width, height, readback) };
}

function affineScale(matrix: StudioImageBoardAffine): number {
  return Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) || 1;
}

function setTransform(ctx: CanvasRenderingContext2D, matrix: StudioImageBoardAffine): void {
  ctx.setTransform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]);
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function paintImage(
  ctx: CanvasRenderingContext2D,
  image: StudioImageBoardImage | null | undefined,
  size: StudioImageBoardSize
): void {
  if (!image) {
    return;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image.source, -size.width / 2, -size.height / 2, size.width, size.height);
}

function paintShape(
  ctx: CanvasRenderingContext2D,
  layer: StudioImageBoardShapeLayer,
  size: StudioImageBoardSize,
  baseSize: StudioImageBoardSize
): void {
  const { width, height } = size;
  ctx.strokeStyle = layer.color;
  ctx.fillStyle = layer.color;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (layer.shape === "arrow") {
    const shaft = Math.max(1, height * 0.3);
    const head = Math.min(width * 0.6, height * 1.15);
    ctx.lineWidth = shaft;
    ctx.beginPath();
    ctx.moveTo(-width / 2 + shaft / 2, 0);
    ctx.lineTo(width / 2 - head * 0.85, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2 - head, -height / 2);
    ctx.lineTo(width / 2 - head, height / 2);
    ctx.closePath();
    ctx.fill();
    return;
  }
  const stroke = Math.max(
    1,
    Math.min(layer.strokeWidth * Math.min(baseSize.width, baseSize.height), width / 2, height / 2)
  );
  ctx.lineWidth = stroke;
  if (layer.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.max(0.5, (width - stroke) / 2), Math.max(0.5, (height - stroke) / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  roundedRectPath(
    ctx,
    -width / 2 + stroke / 2,
    -height / 2 + stroke / 2,
    width - stroke,
    height - stroke,
    Math.min(width, height) * 0.06
  );
  ctx.stroke();
}

function paintText(
  ctx: CanvasRenderingContext2D,
  layer: StudioImageBoardTextLayer,
  size: StudioImageBoardSize,
  deviceScale: number
): void {
  const layout = layoutStudioFillText(
    (font, text) => {
      ctx.font = font;
      return ctx.measureText(text).width;
    },
    layer,
    size.width,
    size.height
  );
  if (layer.style === "banner") {
    ctx.fillStyle = "rgba(0, 0, 0, 0.62)";
    roundedRectPath(ctx, -size.width / 2, -size.height / 2, size.width, size.height, layout.fontPx * 0.18);
    ctx.fill();
  }
  ctx.font = layout.font;
  ctx.textBaseline = "middle";
  ctx.textAlign = layer.align;
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.fillStyle = layer.color;
  const anchorX = layer.align === "left"
    ? -size.width / 2 + layout.padPx
    : layer.align === "right"
      ? size.width / 2 - layout.padPx
      : 0;
  const opticalShift = layer.style === "meme" ? layout.fontPx * 0.04 : 0;
  const top = -(layout.lines.length * layout.lineHeightPx) / 2;
  if (layer.style === "shadow") {
    ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
    ctx.shadowBlur = layout.fontPx * 0.22 * deviceScale;
    ctx.shadowOffsetY = layout.fontPx * 0.07 * deviceScale;
  }
  layout.lines.forEach((line, index) => {
    const y = top + (index + 0.5) * layout.lineHeightPx + opticalShift;
    if (layout.strokePx > 0) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = layout.strokePx;
      ctx.strokeText(line, anchorX, y);
    }
    ctx.fillText(line, anchorX, y);
  });
}

function redactionGrain(scratch: ScratchSource): HTMLCanvasElement {
  const context = scratch.context("redact-grain", REDACT_GRAIN_TILE, REDACT_GRAIN_TILE);
  if (!REDACT_GRAIN_READY.has(context.canvas)) {
    const random = createStudioRedactionGenerator("grain");
    const image = context.createImageData(REDACT_GRAIN_TILE, REDACT_GRAIN_TILE);
    for (let offset = 0; offset < image.data.length; offset += 4) {
      const shade = random() < 0.5 ? 0 : 255;
      image.data[offset] = shade;
      image.data[offset + 1] = shade;
      image.data[offset + 2] = shade;
      image.data[offset + 3] = random() * REDACT_GRAIN_ALPHA * 255;
    }
    context.putImageData(image, 0, 0);
    REDACT_GRAIN_READY.add(context.canvas);
  }
  return context.canvas;
}

type RedactionTarget = {
  layer: StudioImageBoardRedactLayer;
  local: StudioImageBoardAffine;
  size: StudioImageBoardSize;
};

function redactionCorners(target: RedactionTarget, grow: number): StudioImageBoardPoint[] {
  const halfWidth = target.size.width / 2 + grow;
  const halfHeight = target.size.height / 2 + grow;
  return [
    { x: -halfWidth, y: -halfHeight },
    { x: halfWidth, y: -halfHeight },
    { x: halfWidth, y: halfHeight },
    { x: -halfWidth, y: halfHeight },
  ].map((corner) => applyAffine(target.local, corner));
}

function paintRedaction(
  ctx: CanvasRenderingContext2D,
  members: readonly RedactionTarget[],
  pending: readonly RedactionTarget[],
  scratch: ScratchSource
): void {
  const seed = members[0];
  const style = seed.layer.style;
  const deviceScale = affineScale(seed.local);
  const edge = REDACT_EDGE_PX / deviceScale;
  const coverPath = (): void => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    for (const member of members) {
      const [first, ...rest] = redactionCorners(member, edge);
      ctx.moveTo(first.x, first.y);
      for (const corner of rest) {
        ctx.lineTo(corner.x, corner.y);
      }
      ctx.closePath();
    }
  };
  if (style === "solid") {
    coverPath();
    ctx.fillStyle = INK;
    ctx.fill();
    return;
  }
  const seedInverse = invertAffine(seed.local);
  if (!seedInverse) {
    return;
  }

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const member of members) {
    for (const corner of redactionCorners(member, 0)) {
      const point = applyAffine(seedInverse, corner);
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
  }
  const width = right - left;
  const height = bottom - top;
  const frame = multiplyAffine(seed.local, translateAffine((left + right) / 2, (top + bottom) / 2));
  const frameInverse = invertAffine(frame);
  if (!frameInverse || !(width > 0) || !(height > 0)) {
    return;
  }
  const shortSides = members.map((member) => Math.min(member.size.width, member.size.height));
  const grid = resolveStudioRedactionGrid(
    { width, height, thinnest: Math.min(...shortSides), thickest: Math.max(...shortSides) },
    style
  );
  const canvas = ctx.canvas;

  const copy = scratch.context("redact-copy", canvas.width, canvas.height);
  copy.setTransform(1, 0, 0, 1, 0, 0);
  copy.globalCompositeOperation = "copy";
  copy.drawImage(canvas, 0, 0);
  copy.globalCompositeOperation = "destination-out";
  copy.fillStyle = INK;
  for (const target of pending) {
    const guard = (REDACT_EDGE_PX + 1) / affineScale(target.local);
    setTransform(copy, target.local);
    copy.fillRect(
      -target.size.width / 2 - guard,
      -target.size.height / 2 - guard,
      target.size.width + guard * 2,
      target.size.height + guard * 2
    );
  }
  copy.globalCompositeOperation = "source-over";

  const cellWidth = width / grid.columns;
  const cellHeight = height / grid.rows;
  const patchColumns = grid.columns + grid.bandColumns * 2;
  const patchRows = grid.rows + grid.bandRows * 2;
  const toCells = multiplyAffine(
    multiplyAffine(scaleAffine(1 / cellWidth, 1 / cellHeight), translateAffine(width / 2, height / 2)),
    frameInverse
  );
  const patch = scratch.context("redact-patch", patchColumns, patchRows, true);
  patch.setTransform(1, 0, 0, 1, 0, 0);
  patch.clearRect(0, 0, patchColumns, patchRows);
  patch.imageSmoothingEnabled = true;
  patch.imageSmoothingQuality = "high";
  setTransform(patch, multiplyAffine(translateAffine(grid.bandColumns, grid.bandRows), toCells));
  patch.drawImage(copy.canvas, 0, 0);
  const surroundings = patch.getImageData(0, 0, patchColumns, patchRows).data;

  const fromCells = invertAffine(toCells);
  const hidden = members.length > 1 && fromCells
    ? rasterizeStudioRedactionMask(
        grid.columns,
        grid.rows,
        members.flatMap((member) => {
          const inverse = invertAffine(member.local);
          return inverse
            ? [{
                fromCells: multiplyAffine(inverse, fromCells),
                halfWidth: member.size.width / 2,
                halfHeight: member.size.height / 2,
              }]
            : [];
        })
      )
    : undefined;
  const fill = synthesizeStudioRedactionFill({
    patch: surroundings,
    columns: grid.columns,
    rows: grid.rows,
    bandColumns: grid.bandColumns,
    bandRows: grid.bandRows,
    style,
    seed: seed.layer.id,
    hidden,
    sigmaColumns: grid.sigmaColumns,
    sigmaRows: grid.sigmaRows,
  });
  const fillContext = scratch.context("redact-fill", grid.columns, grid.rows, true);
  const fillImage = fillContext.createImageData(grid.columns, grid.rows);
  fillImage.data.set(fill);
  fillContext.putImageData(fillImage, 0, 0);
  coverPath();
  ctx.clip();
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  setTransform(ctx, frame);
  ctx.imageSmoothingEnabled = style === "blur";
  ctx.imageSmoothingQuality = "high";
  const bleed = edge * 3;
  ctx.drawImage(fillContext.canvas, -width / 2 - bleed, -height / 2 - bleed, width + bleed * 2, height + bleed * 2);
  if (style === "blur") {
    const grain = ctx.createPattern(redactionGrain(scratch), "repeat");
    if (grain) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = grain;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }
}

type MagnifierTarget = {
  layer: StudioImageBoardMagnifyLayer;
  local: StudioImageBoardAffine;
  size: StudioImageBoardSize;
};

type LensGlass = StudioImageBoardFrame & { canvas: HTMLCanvasElement };

type LensOutline = {
  shape: StudioImageBoardLensShape;
  width: number;
  height: number;
  radius: number;
};

function lensOutline(shape: StudioImageBoardLensShape, size: StudioImageBoardSize): LensOutline {
  return { shape, width: size.width, height: size.height, radius: Math.min(size.width, size.height) * LENS_CORNER };
}

function lensPath(ctx: CanvasRenderingContext2D, outline: LensOutline, inset: number): void {
  const width = Math.max(1e-3, outline.width - inset * 2);
  const height = Math.max(1e-3, outline.height - inset * 2);
  if (outline.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(0, 0, width / 2, height / 2, 0, 0, Math.PI * 2);
    return;
  }
  roundedRectPath(ctx, -width / 2, -height / 2, width, height, Math.max(0, outline.radius - inset));
}

function lensOutlinePoints(outline: LensOutline): StudioImageBoardPoint[] {
  const { width, height } = outline;
  if (outline.shape === "ellipse") {
    return Array.from({ length: LENS_ROUND_STEPS }, (_, step) => {
      const angle = (step / LENS_ROUND_STEPS) * Math.PI * 2;
      return { x: (Math.cos(angle) * width) / 2, y: (Math.sin(angle) * height) / 2 };
    });
  }
  const radius = Math.max(0, Math.min(outline.radius, width / 2, height / 2));
  const points: StudioImageBoardPoint[] = [];
  for (const [signX, signY, start] of [[1, -1, -90], [1, 1, 0], [-1, 1, 90], [-1, -1, 180]]) {
    for (let step = 0; step <= LENS_CORNER_STEPS; step += 1) {
      const angle = ((start + (step / LENS_CORNER_STEPS) * 90) * Math.PI) / 180;
      points.push({
        x: signX * (width / 2 - radius) + Math.cos(angle) * radius,
        y: signY * (height / 2 - radius) + Math.sin(angle) * radius,
      });
    }
  }
  return points;
}

function withAlpha(color: string, alpha: number): string {
  const hex = color.length === 4 ? color.replace(/[0-9a-f]/gi, "$&$&") : color;
  const channel = (at: number): number => parseInt(hex.slice(at, at + 2), 16) || 0;
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`;
}

function paintMagnifier(
  ctx: CanvasRenderingContext2D,
  target: MagnifierTarget,
  area: { local: StudioImageBoardAffine; size: StudioImageBoardSize },
  baseSize: StudioImageBoardSize,
  glass: LensGlass | null
): void {
  const { layer, local, size } = target;
  const canvas = ctx.canvas;
  const deviceScale = affineScale(local);
  const short = Math.min(size.width, size.height);
  const rim = Math.max(
    1.5 / deviceScale,
    Math.min(LENS_RIM * Math.min(baseSize.width, baseSize.height), short * 0.12)
  );
  const edge = Math.max(1 / deviceScale, rim * 0.2);
  const lens = lensOutline(layer.shape, size);
  const marked = lensOutline(layer.shape, area.size);

  const from = lensOutlinePoints(marked).map((point) => applyAffine(area.local, point));
  const onto = lensOutlinePoints(lens).map((point) => applyAffine(local, point));
  const trace = (points: readonly StudioImageBoardPoint[]): void => {
    points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
  };
  const beam = convexHull([...from, ...onto]);
  const start = applyAffine(area.local, { x: 0, y: 0 });
  const end = applyAffine(local, { x: 0, y: 0 });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (Math.hypot(end.x - start.x, end.y - start.y) >= 1) {
    const light = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
    light.addColorStop(0, withAlpha(layer.color, LENS_BEAM_NEAR));
    light.addColorStop(1, withAlpha(layer.color, LENS_BEAM_FAR));
    ctx.fillStyle = light;
  } else {
    ctx.fillStyle = withAlpha(layer.color, LENS_BEAM_FAR);
  }
  ctx.beginPath();
  trace(beam);
  trace(from);
  ctx.fill("evenodd");
  ctx.lineJoin = "round";
  ctx.strokeStyle = withAlpha(layer.color, LENS_BEAM_EDGE);
  ctx.lineWidth = Math.max(1, rim * 0.3 * deviceScale);
  ctx.beginPath();
  trace(beam);
  ctx.stroke();

  setTransform(ctx, area.local);
  const line = Math.max(1.5 / deviceScale, rim * 0.6);
  ctx.strokeStyle = LENS_EDGE_COLOR;
  ctx.lineWidth = line + edge * 2;
  lensPath(ctx, marked, -line / 2);
  ctx.stroke();
  ctx.strokeStyle = layer.color;
  ctx.lineWidth = line;
  lensPath(ctx, marked, -line / 2);
  ctx.stroke();

  setTransform(ctx, local);
  ctx.shadowColor = LENS_SHADOW;
  ctx.shadowBlur = short * LENS_SHADOW_BLUR * deviceScale;
  ctx.shadowOffsetY = short * LENS_SHADOW_DROP * deviceScale;
  ctx.fillStyle = INK;
  lensPath(ctx, lens, 0);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  ctx.save();
  lensPath(ctx, lens, 0);
  ctx.clip();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (glass) {
    setTransform(ctx, local);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      glass.canvas,
      glass.x,
      glass.y,
      glass.width,
      glass.height,
      -size.width / 2,
      -size.height / 2,
      size.width,
      size.height
    );
  }
  ctx.restore();

  setTransform(ctx, local);
  ctx.strokeStyle = layer.color;
  ctx.lineWidth = rim;
  lensPath(ctx, lens, rim / 2);
  ctx.stroke();
  ctx.strokeStyle = LENS_EDGE_COLOR;
  ctx.lineWidth = edge;
  lensPath(ctx, lens, edge / 2);
  ctx.stroke();
  lensPath(ctx, lens, rim - edge / 2);
  ctx.stroke();
}

function paintLayer(
  ctx: CanvasRenderingContext2D,
  layer: StudioImageBoardLayer,
  scene: StudioImageBoardScene,
  local: StudioImageBoardAffine,
  size: StudioImageBoardSize
): void {
  switch (layer.kind) {
    case "base":
      paintImage(ctx, scene.base, size);
      return;
    case "image":
      paintImage(ctx, scene.images.get(layer.asset.path), size);
      return;
    case "text":
      paintText(ctx, layer, size, affineScale(local));
      return;
    case "shape":
      paintShape(ctx, layer, size, scene.baseSize);
      return;
    case "highlight":
      ctx.globalAlpha = HIGHLIGHT_ALPHA;
      ctx.fillStyle = layer.color;
      roundedRectPath(ctx, -size.width / 2, -size.height / 2, size.width, size.height, Math.min(size.width, size.height) * 0.12);
      ctx.fill();
      return;
    case "redact":
    case "magnify":
      return;
  }
}

type PaintPass = {
  scratch: StudioImageBoardScratch;
  skipLayerId: string | null;
  depth: number;
};

function paintLayers(
  ctx: CanvasRenderingContext2D,
  scene: StudioImageBoardScene,
  layers: readonly StudioImageBoardLayer[],
  frame: StudioImageBoardFrame,
  pass: PaintPass
): void {
  const target = { width: ctx.canvas.width, height: ctx.canvas.height };
  const scratch = scratchAt(pass.scratch, pass.depth);
  const view = viewTransform(frame, scene.baseSize, target);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, target.width, target.height);

  const painted = layers.flatMap((layer) => {
    if (layer.id === pass.skipLayerId || !studioImageBoardLayerIsVisible(layer)) {
      return [];
    }
    if (pass.depth > 0 && !framesOverlap(studioImageBoardPaintReach(layer, scene.baseSize), frame)) {
      return [];
    }
    const size = boxSizePx(layer, scene.baseSize);
    if (size.width <= 0 || size.height <= 0) {
      return [];
    }
    return [{ layer, size, local: multiplyAffine(view, boxLocalTransform(layer, scene.baseSize)) }];
  });
  const isRedaction = (entry: (typeof painted)[number]): entry is RedactionTarget => entry.layer.kind === "redact";
  const isMagnifier = (entry: (typeof painted)[number]): entry is MagnifierTarget => entry.layer.kind === "magnify";
  const redactions = planStudioImageBoardRedactions(painted.map((entry) => entry.layer), scene.baseSize);

  const glassFor = (lens: MagnifierTarget): LensGlass | null => {
    if (pass.depth >= LENS_MAX_DEPTH) {
      return null;
    }
    const base = scene.baseSize;
    const shown = studioImageBoardLensView(lens.layer);
    const shownWidth = shown.width * base.width;
    const shownHeight = shown.height * base.height;
    const scale = Math.min(
      1,
      (lens.size.width * affineScale(lens.local)) / shownWidth,
      LENS_GLASS_MAX_SIDE / Math.max(shownWidth, shownHeight)
    );
    let frame = shown;
    let part = { x: 0, y: 0, width: Math.ceil(shownWidth * scale), height: Math.ceil(shownHeight * scale) };
    let size = { width: part.width, height: part.height };
    if (scale === 1) {
      const left = Math.floor(shown.x * base.width);
      const top = Math.floor(shown.y * base.height);
      size = {
        width: Math.ceil(shown.x * base.width + shownWidth) - left,
        height: Math.ceil(shown.y * base.height + shownHeight) - top,
      };
      frame = { x: left / base.width, y: top / base.height, width: size.width / base.width, height: size.height / base.height };
      part = { x: shown.x * base.width - left, y: shown.y * base.height - top, width: shownWidth, height: shownHeight };
    }
    const glass = scratchAt(pass.scratch, pass.depth + 1).context("lens-glass", size.width, size.height);
    const at = layers.indexOf(lens.layer);
    const seen = [...layers.slice(0, at), ...layers.slice(at + 1).filter((layer) => layer.kind === "redact")];
    paintLayers(glass, scene, seen, frame, { ...pass, depth: pass.depth + 1 });
    const output = studioImageBoardOutputFrame(scene.board);
    setTransform(glass, viewTransform(frame, base, { width: glass.canvas.width, height: glass.canvas.height }));
    glass.globalCompositeOperation = "destination-in";
    glass.fillStyle = INK;
    glass.fillRect(output.x * base.width, output.y * base.height, output.width * base.width, output.height * base.height);
    glass.globalCompositeOperation = "source-over";
    return { canvas: glass.canvas, ...part };
  };

  painted.forEach((entry, index) => {
    const { layer, local, size } = entry;
    if (isRedaction(entry)) {
      if (redactions.absorbed.has(layer.id)) {
        return;
      }
      const pending = painted.slice(index).filter(isRedaction);
      const group = redactions.groups.get(layer.id);
      const members = group ? pending.filter((target) => group.includes(target.layer)) : [entry];
      ctx.save();
      paintRedaction(ctx, members, pending, scratch);
      ctx.restore();
      return;
    }
    if (isMagnifier(entry)) {
      const glass = glassFor(entry);
      const marked = { ...entry.layer.source, rotation: 0 };
      ctx.save();
      paintMagnifier(
        ctx,
        entry,
        {
          local: multiplyAffine(view, boxLocalTransform(marked, scene.baseSize)),
          size: boxSizePx(marked, scene.baseSize),
        },
        scene.baseSize,
        glass
      );
      ctx.restore();
      return;
    }
    ctx.save();
    setTransform(ctx, local);
    paintLayer(ctx, layer, scene, local, size);
    ctx.restore();
  });
}

export function paintStudioImageBoard(
  ctx: CanvasRenderingContext2D,
  scene: StudioImageBoardScene,
  options: StudioImageBoardPaintOptions
): void {
  const target = { width: ctx.canvas.width, height: ctx.canvas.height };
  const scratch = options.scratch ?? new StudioImageBoardScratch();
  paintLayers(ctx, scene, scene.board.layers, options.view, {
    scratch,
    skipLayerId: options.skipLayerId ?? null,
    depth: 0,
  });

  const mask = options.dimOutside;
  if (mask) {
    const view = viewTransform(options.view, scene.baseSize, target);
    const topLeft = applyAffine(view, {
      x: mask.x * scene.baseSize.width,
      y: mask.y * scene.baseSize.height,
    });
    const bottomRight = applyAffine(view, {
      x: (mask.x + mask.width) * scene.baseSize.width,
      y: (mask.y + mask.height) * scene.baseSize.height,
    });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = CROP_MASK;
    ctx.beginPath();
    ctx.rect(0, 0, target.width, target.height);
    ctx.rect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
    ctx.fill("evenodd");
    ctx.restore();
  }
  if (!options.scratch) {
    scratch.dispose();
  }
}

export function resolveStudioImageBoardOutputSize(
  board: StudioImageBoard,
  baseSize: StudioImageBoardSize
): StudioImageBoardSize {
  const frame = studioImageBoardOutputFrame(board);
  const width = Math.max(1, frame.width * baseSize.width);
  const height = Math.max(1, frame.height * baseSize.height);
  const scale = Math.min(1, STUDIO_IMAGE_BOARD_MAX_OUTPUT_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export async function decodeStudioImageBoardImage(
  bytes: ArrayBuffer,
  mimeType: string
): Promise<StudioImageBoardDecodedImage> {
  const blob = new Blob([bytes], { type: mimeType });
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close();
          } catch {
          }
        },
      };
    } catch (error) {
      if (!mimeType.includes("svg")) {
        throw error;
      }
    }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("Image decoding is unavailable here.");
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("The image could not be decoded."));
      element.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth || image.width || 1600,
      height: image.naturalHeight || image.height || 900,
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

export async function renderStudioImageBoardScene(
  scene: StudioImageBoardScene,
  sourceMimeType: string = "image/png"
): Promise<StudioRenderedImageBoard> {
  const size = resolveStudioImageBoardOutputSize(scene.board, scene.baseSize);
  const scratch = new StudioImageBoardScratch();
  try {
    const context = scratch.context("output", size.width, size.height);
    paintStudioImageBoard(context, scene, {
      view: studioImageBoardOutputFrame(scene.board),
      scratch,
    });
    const encoded = await encodeStudioImageBoard(context, sourceMimeType);
    return { ...encoded, width: size.width, height: size.height };
  } finally {
    scratch.dispose();
  }
}

/**
 * Decodes the node image and every stacked image, renders, and releases them.
 * @internal Unit-tested directly.
 */
export async function renderStudioImageBoard(options: {
  board: StudioImageBoard;
  baseImage: StudioAssetRef;
  readAsset: (asset: StudioAssetRef) => Promise<ArrayBuffer>;
}): Promise<StudioRenderedImageBoard> {
  const { board, baseImage, readAsset } = options;
  const decoded: StudioImageBoardDecodedImage[] = [];
  const decode = async (asset: StudioAssetRef): Promise<StudioImageBoardDecodedImage> => {
    const image = await decodeStudioImageBoardImage(await readAsset(asset), asset.mimeType);
    decoded.push(image);
    return image;
  };
  try {
    const base = await decode(baseImage);
    const images = new Map<string, StudioImageBoardImage>();
    for (const layer of board.layers) {
      if (layer.kind === "image" && !images.has(layer.asset.path)) {
        images.set(layer.asset.path, await decode(layer.asset));
      }
    }
    return await renderStudioImageBoardScene({
      board,
      baseSize: { width: base.width, height: base.height },
      base,
      images,
    }, baseImage.mimeType);
  } finally {
    for (const image of decoded) {
      image.close();
    }
  }
}

export async function composeStudioImageBoardAsset(options: {
  baseImage: StudioAssetRef;
  board: StudioImageBoard;
  readAsset: (asset: StudioAssetRef) => Promise<ArrayBuffer>;
  storeAsset: (bytes: ArrayBuffer, mimeType: string) => Promise<StudioAssetRef>;
}): Promise<StudioAssetRef> {
  if (!studioImageBoardHasEdits(options.board)) {
    return options.baseImage;
  }
  const rendered = await renderStudioImageBoard(options);
  return options.storeAsset(rendered.bytes, rendered.mimeType);
}
