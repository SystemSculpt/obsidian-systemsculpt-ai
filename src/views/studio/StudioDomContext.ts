import {
  cancelSurfaceAnimationFrame,
  createSurfaceSvgElement,
  getSurfaceOwnerDocument,
  getSurfaceOwnerWindow,
  requestSurfaceAnimationFrame,
} from "../../core/ui/surface/SurfaceDomContext";

export function getStudioOwnerDocument(host: Node): Document {
  return getSurfaceOwnerDocument(host);
}

export function getStudioOwnerWindow(host: Node): Window {
  return getSurfaceOwnerWindow(host);
}

export function createStudioSvgElement<K extends keyof SVGElementTagNameMap>(
  host: Node,
  tagName: K
): SVGElementTagNameMap[K] {
  return createSurfaceSvgElement(getStudioOwnerDocument(host), tagName);
}

export function requestStudioAnimationFrame(
  host: Node,
  callback: FrameRequestCallback
): number {
  return requestSurfaceAnimationFrame(host, callback);
}

export function cancelStudioAnimationFrame(host: Node, handle: number): void {
  cancelSurfaceAnimationFrame(host, handle);
}
