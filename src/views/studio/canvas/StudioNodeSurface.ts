import type { StudioNodeInstance } from "../../../studio/types";

type StudioNodeSurfaceKind = "media" | "text" | "code" | "form" | "panel";

export type StudioNodeSurface = Readonly<{
  kind: StudioNodeSurfaceKind;
  sourceToggle: boolean;
}>;

const CODE_KINDS = new Set([
  "studio.script",
  "studio.json",
  "studio.value",
  "studio.process",
  "studio.cli_command",
  "studio.terminal",
]);

const PANEL_KINDS = new Set([
  "studio.collection",
  "studio.run_collection",
  "studio.command_center",
  "studio.button",
  "studio.workflow",
]);

const surface = (kind: StudioNodeSurfaceKind, sourceToggle = false): StudioNodeSurface => ({ kind, sourceToggle });

export function resolveStudioNodeSurface(
  node: Pick<StudioNodeInstance, "kind">,
  context: { hasMedia: boolean; placeholder: boolean }
): StudioNodeSurface {
  const kind = String(node.kind || "").trim();
  if (context.placeholder) return surface("form");
  if (kind === "studio.text") return surface("text");
  if (kind === "studio.media_ingest") return surface(context.hasMedia ? "media" : "form");
  if (CODE_KINDS.has(kind)) return surface("code");
  if (PANEL_KINDS.has(kind)) return surface("panel", true);
  return surface("form");
}
