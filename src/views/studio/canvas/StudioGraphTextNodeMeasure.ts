
export type StudioTextGlyphExtent = Readonly<{ left: number; right: number; width: number }>;

export function measureStudioTextGlyphExtent(root: HTMLElement): StudioTextGlyphExtent | null {
  const doc = root.ownerDocument;
  if (!doc || typeof doc.createRange !== "function" || typeof doc.createTreeWalker !== "function") {
    return null;
  }
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  const walker = doc.createTreeWalker(root, 4);
  const range = doc.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!String(node.textContent || "").trim()) continue;
    range.selectNodeContents(node);
    const rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
    if (!rects) continue;
    for (let index = 0; index < rects.length; index += 1) {
      const rect = rects[index];
      if (!rect || rect.width <= 0) continue;
      left = Math.min(left, rect.left);
      right = Math.max(right, rect.right);
    }
  }
  if (!Number.isFinite(left) || !Number.isFinite(right) || right <= left) {
    return null;
  }
  return { left, right, width: right - left };
}

export function resolveStudioTextAutoWidth(options: {
  glyphWidth: number;
  zoom: number;
  paddingInline: number;
  borderInline: number;
  minWidth: number;
  maxWidth: number;
}): number {
  const zoom = Number.isFinite(options.zoom) && options.zoom > 0 ? options.zoom : 1;
  const ink = Math.max(0, options.glyphWidth) / zoom;
  const width = Math.ceil(ink + Math.max(0, options.paddingInline) + Math.max(0, options.borderInline)) + 1;
  return Math.min(options.maxWidth, Math.max(options.minWidth, width));
}
