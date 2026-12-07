import { startStudioPointerGesture } from "./StudioPointerGesture";
import { isManagedOutputPlaceholderNode } from "../../studio/StudioManagedOutputNodes";
import {
  resolveStudioCanvasDelta,
  isStudioFillTextNode,
  resolveStudioTextNodeFontSize,
} from "../../studio/StudioNodeGeometry";
import type { StudioNodeInstance, StudioProjectV1 } from "../../studio/types";
import type {
  StudioGraphNodeMutationOptions,
  StudioGraphNodeResizePatch,
} from "./canvas/StudioGraphNodeCardTypes";
import {
  resolveStudioGraphResizeZoneLayout,
  STUDIO_GRAPH_RESIZE_ZONES,
  type StudioGraphResizeZone,
} from "./canvas/StudioGraphNodeResizeFrame";
import {
  computeStudioSelectionBounds,
  resolveStudioSelectionResizePatches,
  type StudioSelectionRect,
  type StudioSelectionResizeNodeSnapshot,
  type StudioSelectionResizePatchEntry,
} from "./canvas/StudioGraphSelectionTransform";
import { getStudioOwnerWindow } from "./StudioDomContext";
import type { StudioCanvasGeometry } from "./canvas/StudioCanvasGeometry";

/** @internal Tests type their fixtures with this. */
export type StudioGraphSelectionResizePatchEntry = StudioSelectionResizePatchEntry;


type StudioGraphSelectionResizeControllerHost = {
  isBusy: () => boolean;
  getCurrentProject: () => StudioProjectV1 | null;
  getGraphZoom: () => number;
  getSelectedNodeIds: () => string[];
  hasDiagramSelection: () => boolean;
  getNodeElement: (nodeId: string) => HTMLElement | null;
  onSelectionResize?: (
    patches: StudioGraphSelectionResizePatchEntry[],
    options?: StudioGraphNodeMutationOptions
  ) => void;
};

type GestureState = {
  ownerWindow: Window;
  pointerId: number;
  zone: StudioGraphResizeZone;
  zoneEl: HTMLElement;
  startClientX: number;
  startClientY: number;
  startBounds: StudioSelectionRect;
  snapshots: StudioSelectionResizeNodeSnapshot[];
  nodesById: Map<string, StudioNodeInstance>;
  pendingDeltaX: number;
  pendingDeltaY: number;
  frameId: number | null;
  lastSignature: string;
  lastPatches: StudioSelectionResizePatchEntry[];
  didMutate: boolean;
  capturedHistory: boolean;
};

export class StudioGraphSelectionResizeController {
  private canvasEl: HTMLElement | null = null;
  private frameEl: HTMLElement | null = null;
  private gesture: GestureState | null = null;
  private cancelPointerGesture: (() => void) | null = null;

  constructor(
    private readonly host: StudioGraphSelectionResizeControllerHost,
    private readonly geometry: StudioCanvasGeometry
  ) {}

  registerCanvasElement(canvas: HTMLElement): void {
    this.canvasEl = canvas;
    if (this.frameEl && this.frameEl.parentElement === canvas) {
      return;
    }
    this.frameEl?.remove();
    const frameEl = canvas.createDiv({ cls: "ss-studio-selection-resize-frame" });
    for (const zone of STUDIO_GRAPH_RESIZE_ZONES) {
      const isCorner = zone.length === 2;
      const zoneEl = frameEl.createDiv({
        cls: [
          "ss-studio-selection-resize-zone",
          `is-zone-${zone}`,
          isCorner ? "is-corner" : "is-edge",
        ].join(" "),
        attr: {
          title: "Resize selection",
          "aria-label": "Resize selection",
          "data-resize-zone": zone,
        },
      });
      for (const [property, value] of Object.entries(resolveStudioGraphResizeZoneLayout(zone))) {
        zoneEl.style.setProperty(property, value);
      }
      zoneEl.addEventListener("pointerdown", (event) => {
        this.startGesture(zone, zoneEl, event);
      });
    }
    this.frameEl = frameEl;
  }

  clearRenderBindings(): void {
    this.cancelPointerGesture?.();
    this.finishGesture("finalize");
    this.frameEl?.remove();
    this.frameEl = null;
    this.canvasEl = null;
  }

  refreshSelectionFrame(): void {
    if (this.gesture) {
      return;
    }
    const selection = this.snapshotSelection();
    if (!selection || this.host.isBusy()) {
      this.hideFrame();
      return;
    }
    this.applyFrameBounds(selection.bounds);
    this.frameEl?.classList.add("is-visible");
    this.canvasEl?.classList.add("is-multi-select-active");
  }

  private hideFrame(): void {
    this.frameEl?.classList.remove("is-visible");
    this.canvasEl?.classList.remove("is-multi-select-active");
  }

  private applyFrameBounds(bounds: StudioSelectionRect): void {
    if (!this.frameEl) {
      return;
    }
    this.frameEl.style.left = `${bounds.left}px`;
    this.frameEl.style.top = `${bounds.top}px`;
    this.frameEl.style.width = `${bounds.width}px`;
    this.frameEl.style.height = `${bounds.height}px`;
  }

  private snapshotSelection(): {
    bounds: StudioSelectionRect;
    snapshots: StudioSelectionResizeNodeSnapshot[];
    nodesById: Map<string, StudioNodeInstance>;
  } | null {
    const project = this.host.getCurrentProject();
    if (!project || this.host.hasDiagramSelection()) {
      return null;
    }
    const snapshots: StudioSelectionResizeNodeSnapshot[] = [];
    const nodesById = new Map<string, StudioNodeInstance>();
    for (const rawNodeId of this.host.getSelectedNodeIds()) {
      const node = this.geometry.getNode(rawNodeId);
      const size = this.geometry.getNodeSize(rawNodeId);
      if (!node || !size || nodesById.has(node.id)) {
        continue;
      }
      const nodeEl = this.host.getNodeElement(node.id);
      snapshots.push({
        nodeId: node.id,
        kind: node.kind,
        rect: {
          left: node.position.x,
          top: node.position.y,
          width: size.width,
          height: size.height,
        },
        fontSize: resolveStudioTextNodeFontSize(node),
        hasAspectMediaContent: Boolean(
          nodeEl?.querySelector(".ss-studio-node-media-preview")
        ),
        textFillsBox: isStudioFillTextNode(node),
        interactionLocked: isManagedOutputPlaceholderNode(node),
      });
      nodesById.set(node.id, node);
    }
    if (snapshots.length < 2) {
      return null;
    }
    const bounds = computeStudioSelectionBounds(snapshots.map((snapshot) => snapshot.rect));
    if (!bounds) {
      return null;
    }
    return { bounds, snapshots, nodesById };
  }

  private startGesture(
    zone: StudioGraphResizeZone,
    zoneEl: HTMLElement,
    event: PointerEvent
  ): void {
    if (event.button !== 0 || this.gesture || this.host.isBusy()) {
      return;
    }
    const selection = this.snapshotSelection();
    if (!selection) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    this.gesture = {
      ownerWindow: getStudioOwnerWindow(zoneEl),
      pointerId: event.pointerId,
      zone,
      zoneEl,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBounds: selection.bounds,
      snapshots: selection.snapshots,
      nodesById: selection.nodesById,
      pendingDeltaX: 0,
      pendingDeltaY: 0,
      frameId: null,
      lastSignature: this.computeSignature(
        resolveStudioSelectionResizePatches({
          zone,
          deltaX: 0,
          deltaY: 0,
          startBounds: selection.bounds,
          nodes: selection.snapshots,
        }).patches
      ),
      lastPatches: [],
      didMutate: false,
      capturedHistory: false,
    };

    zoneEl.classList.add("is-active");
    this.cancelPointerGesture = startStudioPointerGesture({
      element: zoneEl,
      event,
      onMove: this.onPointerMove,
      onFinish: () => { this.cancelPointerGesture = null; this.finishGesture("finalize"); },
      onCancel: reason => { this.cancelPointerGesture = null; this.finishGesture(reason === "escape" ? "abort" : "finalize"); },
    });
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) {
      return;
    }
    const delta = resolveStudioCanvasDelta({
      startClientX: gesture.startClientX,
      startClientY: gesture.startClientY,
      clientX: event.clientX,
      clientY: event.clientY,
      zoom: this.host.getGraphZoom(),
    });
    gesture.pendingDeltaX = delta.deltaX;
    gesture.pendingDeltaY = delta.deltaY;
    this.scheduleApply();
  };

  private scheduleApply(): void {
    const gesture = this.gesture;
    if (!gesture || gesture.frameId !== null) {
      return;
    }
    let firedSynchronously = false;
    gesture.frameId = gesture.ownerWindow.requestAnimationFrame(() => {
      firedSynchronously = true;
      this.applyPendingFrame();
    });
    if (firedSynchronously && this.gesture === gesture) {
      gesture.frameId = null;
    }
  }

  private applyPendingFrame(): void {
    const gesture = this.gesture;
    if (!gesture) {
      return;
    }
    gesture.frameId = null;
    const result = resolveStudioSelectionResizePatches({
      zone: gesture.zone,
      deltaX: gesture.pendingDeltaX,
      deltaY: gesture.pendingDeltaY,
      startBounds: gesture.startBounds,
      nodes: gesture.snapshots,
    });
    const signature = this.computeSignature(result.patches);
    if (signature === gesture.lastSignature) {
      return;
    }
    gesture.lastSignature = signature;
    gesture.lastPatches = result.patches;
    this.applyFrameBounds(result.bounds);
    this.applyPatchesToDom(gesture, result.patches);
    this.commitPatches(result.patches, {
      mode: "continuous",
      captureHistory: !gesture.capturedHistory,
    });
    gesture.capturedHistory = true;
    gesture.didMutate = true;
  }

  private computeSignature(patches: StudioSelectionResizePatchEntry[]): string {
    return patches
      .map(
        ({ nodeId, patch }) =>
          `${nodeId}:${patch.size?.width ?? ""}x${patch.size?.height ?? ""}` +
          `@${patch.position?.x ?? ""},${patch.position?.y ?? ""}/${patch.fontSize ?? ""}`
      )
      .join("|");
  }

  private applyPatchesToDom(
    gesture: GestureState,
    patches: StudioSelectionResizePatchEntry[]
  ): void {
    for (const { nodeId, patch } of patches) {
      const node = gesture.nodesById.get(nodeId);
      const nodeEl = this.host.getNodeElement(nodeId);
      if (!node || !nodeEl) {
        continue;
      }
      if (patch.size?.width !== undefined) {
        nodeEl.style.width = `${patch.size.width}px`;
      }
      if (patch.size?.height !== undefined) {
        if (node.kind === "studio.terminal") {
          nodeEl.style.height = `${patch.size.height}px`;
        } else {
          nodeEl.style.minHeight = `${patch.size.height}px`;
        }
      }
      if (patch.fontSize !== undefined) {
        const textSurfaceEl = nodeEl.querySelector<HTMLElement>(
          ".ss-studio-text-node-display, .ss-studio-text-node-editor, " +
            ".ss-studio-text-node-live-editor"
        );
        textSurfaceEl?.style.setProperty(
          "--ss-studio-text-node-font-size",
          `${patch.fontSize}px`
        );
      }
      if (patch.position) {
        nodeEl.style.transform = `translate(${patch.position.x}px, ${patch.position.y}px)`;
      }
    }
  }

  private commitPatches(
    patches: StudioSelectionResizePatchEntry[],
    options: StudioGraphNodeMutationOptions
  ): void {
    if (patches.length === 0) {
      return;
    }
    this.host.onSelectionResize?.(patches, options);
  }

  private buildRevertPatches(gesture: GestureState): StudioSelectionResizePatchEntry[] {
    const snapshotById = new Map(
      gesture.snapshots.map((snapshot) => [snapshot.nodeId, snapshot] as const)
    );
    const reverts: StudioSelectionResizePatchEntry[] = [];
    for (const { nodeId, patch } of gesture.lastPatches) {
      const snapshot = snapshotById.get(nodeId);
      if (!snapshot) {
        continue;
      }
      const revert: StudioGraphNodeResizePatch = {};
      if (patch.size) {
        revert.size = {
          ...(patch.size.width !== undefined
            ? { width: Math.round(snapshot.rect.width) }
            : {}),
          ...(patch.size.height !== undefined
            ? { height: Math.round(snapshot.rect.height) }
            : {}),
        };
      }
      if (patch.fontSize !== undefined) {
        revert.fontSize = snapshot.fontSize;
      }
      if (patch.position) {
        revert.position = {
          x: Math.round(snapshot.rect.left),
          y: Math.round(snapshot.rect.top),
        };
      }
      reverts.push({ nodeId, patch: revert });
    }
    return reverts;
  }

  private finishGesture(outcome: "finalize" | "abort"): void {
    const gesture = this.gesture;
    if (!gesture) {
      return;
    }
    if (gesture.frameId !== null) {
      gesture.ownerWindow.cancelAnimationFrame(gesture.frameId);
      gesture.frameId = null;
      if (outcome === "finalize") {
        this.applyPendingFrame();
      }
    }
    gesture.zoneEl.classList.remove("is-active");

    if (gesture.didMutate) {
      if (outcome === "finalize") {
        this.commitPatches(gesture.lastPatches, {
          mode: "discrete",
          captureHistory: false,
        });
      } else {
        const reverts = this.buildRevertPatches(gesture);
        this.applyPatchesToDom(gesture, reverts);
        this.commitPatches(reverts, { mode: "discrete", captureHistory: false });
      }
    }

    this.gesture = null;
    this.refreshSelectionFrame();
  }
}
