import {
  estimateStudioFillTextMeasure,
  layoutStudioFillText,
  studioFillTextFont,
  type StudioFillTextLayout,
  type StudioFillTextMeasure,
} from "../../../studio/StudioFillText";
import type { StudioFillTextLook } from "../../../studio/StudioFillTextNode";

export type { StudioFillTextMeasure };


export type StudioFillTextAppearance = StudioFillTextLook & { text: string };

export const STUDIO_FILL_TEXT_CLASS = "ss-studio-fill-text";
export const STUDIO_FILL_TEXT_PLACEHOLDER = "Text";

const OUTLINE_COLOR = "#000000";
const contexts = new WeakMap<Document, CanvasRenderingContext2D | null>();
const estimate = estimateStudioFillTextMeasure(0.5);

export function createStudioFillTextMeasure(host: Node): StudioFillTextMeasure {
  const doc = host.ownerDocument ?? (host.nodeType === 9 ? (host as Document) : null);
  let context: CanvasRenderingContext2D | null = null;
  if (doc) {
    const known = contexts.get(doc);
    if (known !== undefined) {
      context = known;
    } else {
      const view = doc.defaultView;
      context = view && typeof view.CanvasRenderingContext2D === "function"
        ? view.createEl("canvas").getContext("2d")
        : null;
      contexts.set(doc, context);
    }
  }
  return (font, text) => {
    if (!context) {
      return estimate(font, text);
    }
    context.font = font;
    return context.measureText(text).width;
  };
}

export function fitStudioFillText(
  surface: HTMLElement,
  appearance: StudioFillTextAppearance,
  box: { width: number; height: number },
  measure: StudioFillTextMeasure,
  scale: number = 1
): StudioFillTextLayout {
  const layout = layoutStudioFillText(
    measure,
    { text: appearance.text || STUDIO_FILL_TEXT_PLACEHOLDER, style: appearance.style },
    box.width,
    box.height
  );
  const textHeight = layout.lines.length * layout.lineHeightPx;
  surface.dataset.style = appearance.style;
  surface.setCssStyles({
    font: studioFillTextFont(appearance.style, layout.fontPx * scale),
    lineHeight: `${layout.lineHeightPx * scale}px`,
    paddingTop: `${Math.max(0, ((box.height - textHeight) / 2) * scale)}px`,
    paddingLeft: `${layout.padPx * scale}px`,
    paddingRight: `${layout.padPx * scale}px`,
    textAlign: appearance.align,
    color: appearance.color ?? "",
    fontVariationSettings: scale === 1 ? "" : `"opsz" ${layout.fontPx}`,
    webkitTextStroke: `${layout.strokePx * scale}px ${layout.strokePx > 0 ? OUTLINE_COLOR : "transparent"}`,
  });
  return layout;
}
