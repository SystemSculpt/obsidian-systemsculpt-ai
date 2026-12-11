import { ensureMobileHostLayoutState } from "../../../platform/mobileHostLayout";

export type PluginSurfaceKind = "view" | "modal" | "transient";

const SURFACE_CLASS = "ss-surface";
const SURFACE_ATTRIBUTE = "data-ss-surface";

export function applyPluginSurface(
  root: HTMLElement,
  kind: PluginSurfaceKind,
): void {
  if (!root || root.nodeType !== 1) {
    throw new TypeError("Plugin surface root must be an HTMLElement");
  }

  const existingKind = root.getAttribute(SURFACE_ATTRIBUTE);
  if (existingKind && existingKind !== kind) {
    throw new Error(
      `Plugin surface is already mounted as ${existingKind}; it cannot become ${kind}`,
    );
  }

  root.classList.add(SURFACE_CLASS);
  root.setAttribute(SURFACE_ATTRIBUTE, kind);
  ensureMobileHostLayoutState(root);
}
