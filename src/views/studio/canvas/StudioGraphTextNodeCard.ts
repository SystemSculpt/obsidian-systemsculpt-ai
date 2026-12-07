import type { StudioNodeInstance } from "../../../studio/types";
import type { StudioGraphInteractionEngine } from "../StudioGraphInteractionEngine";
import type {
  RenderStudioGraphNodeCardOptions,
  StudioGraphNodeMutationOptions,
  StudioGraphNodeResizePatch,
} from "./StudioGraphNodeCardTypes";
import { getStudioOwnerWindow, requestStudioAnimationFrame } from "../StudioDomContext";
import {
  resolveStudioTextNodeFontSize,
  resolveStudioTextNodeHeight,
  resolveStudioTextNodeWidth,
  STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE,
  isStudioTextNodeAutoWidth,
  STUDIO_GRAPH_TEXT_NODE_AUTO_MAX_WIDTH,
  STUDIO_GRAPH_TEXT_NODE_AUTO_MIN_WIDTH,
} from "../../../studio/StudioNodeGeometry";
import { mountStudioGraphNodeResizeFrame } from "./StudioGraphNodeResizeFrame";
import { measureStudioTextGlyphExtent, resolveStudioTextAutoWidth } from "./StudioGraphTextNodeMeasure";
import { STUDIO_GRAPH_EDITOR_SURFACE_ATTR } from "../StudioGraphDomTargeting";
import { markStudioNodeCardInteractive } from "./StudioGraphNodeCardPointer";
import {
  resolveStudioTextNodeFocusTarget,
  type StudioTextNodeFocusTarget,
} from "./StudioGraphTextNodeFocus";
import { isStudioCardLocked, lockStudioControl, type StudioCardLockState } from "./StudioCardLock";

const STUDIO_TEXT_NODE_DOUBLE_TAP_DELAY_MS = 450;
const STUDIO_TEXT_NODE_DOUBLE_TAP_SLOP_PX = 8;
const STUDIO_TEXT_NODE_TAP_DRAG_SLOP_PX = 3;

type TextNodeTapSnapshot = {
  at: number;
  clientX: number;
  clientY: number;
};

const lastTextNodeTapByNodeId = new Map<string, TextNodeTapSnapshot>();

export type StudioTextNodeMarkdownEditorSnapshot = {
  selection: { anchor: number; head: number };
  scrollTop: number;
  focused: boolean;
};

/** @internal Tests type their fixtures with this. */
export type StudioTextNodeMarkdownEditorHandle = {
  readonly value: string;
  set(value: string): void;
  commit(): string;
  focus(): void;
  focusAt(point: StudioTextNodeFocusTarget): void;
  selectAll(): void;
  captureSnapshot(): StudioTextNodeMarkdownEditorSnapshot;
  restoreSnapshot(snapshot: StudioTextNodeMarkdownEditorSnapshot): void;
  destroy(): void;
  readonly editorEl: HTMLElement | null;
  readonly editor: unknown;
};

export type StudioTextNodeMarkdownEditorFactory = (
  containerEl: HTMLElement,
  options: {
    value: string;
    placeholder: string;
    focusAt?: StudioTextNodeFocusTarget;
    nodeId?: string;
    onChange?: (value: string) => void;
    onEscape?: () => void;
    onBlur?: () => void;
  }
) => StudioTextNodeMarkdownEditorHandle | null;

export type RenderTextNodeCardOptions = {
  nodeEl: HTMLElement;
  node: StudioNodeInstance;
  busy: StudioCardLockState;
  graphInteraction: StudioGraphInteractionEngine;
  onNodeConfigValueChange: RenderStudioGraphNodeCardOptions["onNodeConfigValueChange"];
  onNodeResize: (
    nodeId: string,
    patch: StudioGraphNodeResizePatch,
    options?: StudioGraphNodeMutationOptions
  ) => void;
  onNodeGeometryMutated: (node: StudioNodeInstance) => void;
  isEditing: boolean;
  shouldAutoFocus: boolean;
  initialFocusPoint?: StudioTextNodeFocusTarget;
  onRequestTextNodeEdit: (nodeId: string, focusAt?: StudioTextNodeFocusTarget) => void;
  onStopTextNodeEdit: (nodeId: string) => void;
  renderMarkdownPreview?: (
    node: StudioNodeInstance,
    markdown: string,
    containerEl: HTMLElement
  ) => Promise<void> | void;
  createMarkdownEditor?: StudioTextNodeMarkdownEditorFactory;
  initialEditorSnapshot?: StudioTextNodeMarkdownEditorSnapshot;
  registerEditorTeardown?: (
    nodeId: string,
    teardown: () => StudioTextNodeMarkdownEditorSnapshot
  ) => void;
};

export function readStudioTextNodeValue(node: StudioNodeInstance): string {
  const value = node.config.value;
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function isRepeatTextNodeTap(
  nodeId: string,
  event: PointerEvent,
  now: number
): boolean {
  const previousTap = lastTextNodeTapByNodeId.get(nodeId);
  if (!previousTap) {
    return false;
  }
  const elapsedMs = now - previousTap.at;
  if (elapsedMs < 0 || elapsedMs > STUDIO_TEXT_NODE_DOUBLE_TAP_DELAY_MS) {
    return false;
  }
  const travel = Math.hypot(
    event.clientX - previousTap.clientX,
    event.clientY - previousTap.clientY
  );
  return travel <= STUDIO_TEXT_NODE_DOUBLE_TAP_SLOP_PX;
}

function trackPotentialTextNodeTap(
  nodeId: string,
  event: PointerEvent,
  now: number,
  host: Node
): void {
  const ownerWindow = getStudioOwnerWindow(host);
  lastTextNodeTapByNodeId.set(nodeId, {
    at: now,
    clientX: event.clientX,
    clientY: event.clientY,
  });

  const pointerId = event.pointerId;
  const startClientX = event.clientX;
  const startClientY = event.clientY;
  const clearIfDragged = (moveEvent: PointerEvent): void => {
    if (moveEvent.pointerId !== pointerId) {
      return;
    }
    const travel = Math.hypot(
      moveEvent.clientX - startClientX,
      moveEvent.clientY - startClientY
    );
    if (travel <= STUDIO_TEXT_NODE_TAP_DRAG_SLOP_PX) {
      return;
    }
    lastTextNodeTapByNodeId.delete(nodeId);
    stopTracking();
  };
  const stopTracking = (finishEvent?: PointerEvent): void => {
    if (finishEvent && finishEvent.pointerId !== pointerId) {
      return;
    }
    ownerWindow.removeEventListener("pointermove", clearIfDragged);
    ownerWindow.removeEventListener("pointerup", stopTracking);
    ownerWindow.removeEventListener("pointercancel", stopTracking);
  };

  ownerWindow.addEventListener("pointermove", clearIfDragged);
  ownerWindow.addEventListener("pointerup", stopTracking);
  ownerWindow.addEventListener("pointercancel", stopTracking);
}

function requestTextNodeEditAfterPointerRelease(options: {
  host: Node;
  nodeId: string;
  pointerEvent: PointerEvent;
  focusTarget: StudioTextNodeFocusTarget;
  graphInteraction: StudioGraphInteractionEngine;
  onRequestTextNodeEdit: RenderTextNodeCardOptions["onRequestTextNodeEdit"];
}): void {
  const {
    host,
    nodeId,
    pointerEvent,
    focusTarget,
    graphInteraction,
    onRequestTextNodeEdit,
  } = options;
  const ownerWindow = getStudioOwnerWindow(host);
  const pointerId = pointerEvent.pointerId;
  const startClientX = pointerEvent.clientX;
  const startClientY = pointerEvent.clientY;
  let settled = false;

  const cleanup = (): void => {
    ownerWindow.removeEventListener("pointermove", cancelIfDragged, true);
    ownerWindow.removeEventListener("pointerup", finish, true);
    ownerWindow.removeEventListener("pointercancel", finish, true);
    ownerWindow.removeEventListener("blur", cancel);
  };
  const cancel = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
  };
  const finish = (releaseEvent: PointerEvent): void => {
    if (settled || releaseEvent.pointerId !== pointerId) {
      return;
    }
    settled = true;
    cleanup();
    if (releaseEvent.type === "pointercancel") {
      return;
    }
    releaseEvent.preventDefault();
    graphInteraction.ensureSingleSelection(nodeId);
    onRequestTextNodeEdit(nodeId, focusTarget);
  };
  const cancelIfDragged = (moveEvent: PointerEvent): void => {
    if (settled || moveEvent.pointerId !== pointerId) {
      return;
    }
    const travel = Math.hypot(
      moveEvent.clientX - startClientX,
      moveEvent.clientY - startClientY
    );
    if (travel > STUDIO_TEXT_NODE_TAP_DRAG_SLOP_PX) {
      cancel();
    }
  };

  ownerWindow.addEventListener("pointermove", cancelIfDragged, { capture: true });
  ownerWindow.addEventListener("pointerup", finish, { capture: true });
  ownerWindow.addEventListener("pointercancel", finish, { capture: true });
  ownerWindow.addEventListener("blur", cancel);
}

export function bindStudioTextNodeDisplayGestures(options: {
  displayEl: HTMLElement;
  nodeEl: HTMLElement;
  nodeId: string;
  graphInteraction: StudioGraphInteractionEngine;
  resolveFocusTarget: (event: MouseEvent) => StudioTextNodeFocusTarget;
  onRequestTextNodeEdit: (nodeId: string, focusAt?: StudioTextNodeFocusTarget) => void;
}): void {
  const { displayEl, nodeEl, nodeId, graphInteraction, resolveFocusTarget, onRequestTextNodeEdit } = options;
  displayEl.addEventListener("pointerdown", (event) => {
    const pointerEvent = event;
    if (pointerEvent.button !== 0) {
      return;
    }
    if (
      typeof (event.target as { closest?: unknown } | null)?.closest === "function" &&
      (event.target as Element).closest("a, input, button, audio, video") !== null
    ) {
      return;
    }
    event.stopPropagation();
    if (pointerEvent.shiftKey || pointerEvent.metaKey || pointerEvent.ctrlKey) {
      lastTextNodeTapByNodeId.delete(nodeId);
      graphInteraction.toggleNodeSelection(nodeId);
      return;
    }
    const now = Date.now();
    if (isRepeatTextNodeTap(nodeId, pointerEvent, now)) {
      event.preventDefault();
      lastTextNodeTapByNodeId.delete(nodeId);
      requestTextNodeEditAfterPointerRelease({
        host: displayEl,
        nodeId,
        pointerEvent,
        focusTarget: resolveFocusTarget(pointerEvent),
        graphInteraction,
        onRequestTextNodeEdit,
      });
      return;
    }
    trackPotentialTextNodeTap(nodeId, pointerEvent, now, displayEl);
    graphInteraction.startNodeDrag(nodeId, pointerEvent, nodeEl);
  });
  displayEl.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    lastTextNodeTapByNodeId.delete(nodeId);
    graphInteraction.ensureSingleSelection(nodeId);
    onRequestTextNodeEdit(nodeId, resolveFocusTarget(event));
  });
}

type MountLiveMarkdownEditorOptions = {
  contentEl: HTMLElement;
  node: StudioNodeInstance;
  textValue: string;
  createMarkdownEditor: StudioTextNodeMarkdownEditorFactory;
  registerEditorTeardown?: (
    nodeId: string,
    teardown: () => StudioTextNodeMarkdownEditorSnapshot
  ) => void;
  initialEditorSnapshot?: StudioTextNodeMarkdownEditorSnapshot;
  onNodeConfigValueChange: RenderTextNodeCardOptions["onNodeConfigValueChange"];
  onStopTextNodeEdit: (nodeId: string) => void;
  shouldAutoFocus: boolean;
  initialFocusPoint?: StudioTextNodeFocusTarget;
  adoptTextSurface: (el: HTMLElement) => void;
};

function mountLiveMarkdownEditor(options: MountLiveMarkdownEditorOptions): boolean {
  const {
    contentEl,
    node,
    textValue,
    createMarkdownEditor,
    registerEditorTeardown,
    initialEditorSnapshot,
    onNodeConfigValueChange,
    onStopTextNodeEdit,
    shouldAutoFocus,
    initialFocusPoint,
    adoptTextSurface,
  } = options;

  const hostEl = contentEl.createDiv({
    cls: "ss-studio-text-node-live-editor",
    attr: {
      "aria-label": `${node.title || "Text"} content`,
      [STUDIO_GRAPH_EDITOR_SURFACE_ATTR]: "",
    },
  });
  markStudioNodeCardInteractive(hostEl);

  const commitValue = (nextValue: string): void => {
    onNodeConfigValueChange(node.id, "value", nextValue, {
      mode: "continuous",
      captureHistory: false,
    });
  };

  let editorHandle: StudioTextNodeMarkdownEditorHandle | null = null;
  const finishEditing = (): void => {
    try {
      editorHandle?.commit();
    } finally {
      onStopTextNodeEdit(node.id);
    }
  };
  editorHandle = createMarkdownEditor(hostEl, {
    value: textValue,
    placeholder: "Text",
    nodeId: node.id,
    onChange: (nextValue) => {
      commitValue(nextValue);
    },
    onEscape: finishEditing,
    onBlur: finishEditing,
  });
  if (!editorHandle) {
    hostEl.remove();
    return false;
  }

  adoptTextSurface(hostEl);
  let editorDisposed = false;
  if (initialEditorSnapshot) {
    editorHandle.restoreSnapshot(initialEditorSnapshot);
  }
  registerEditorTeardown?.(node.id, () => {
    try {
      editorHandle.commit();
      return editorHandle.captureSnapshot();
    } finally {
      editorDisposed = true;
      editorHandle.destroy();
    }
  });

  if (initialFocusPoint) {
    requestStudioAnimationFrame(contentEl, () => {
      if (!editorDisposed) {
        editorHandle.focusAt(initialFocusPoint);
      }
    });
  }

  if (shouldAutoFocus && !initialFocusPoint && !initialEditorSnapshot) {
    requestStudioAnimationFrame(contentEl, () => {
      if (editorDisposed) {
        return;
      }
      editorHandle.focus();
    });
  }
  return true;
}

export function renderTextNodeCard(options: RenderTextNodeCardOptions): () => void {
  const {
    nodeEl,
    node,
    busy,
    graphInteraction,
    onNodeConfigValueChange,
    onNodeResize,
    onNodeGeometryMutated,
    isEditing,
    shouldAutoFocus,
    initialFocusPoint,
    onRequestTextNodeEdit,
    onStopTextNodeEdit,
    renderMarkdownPreview,
    createMarkdownEditor,
    initialEditorSnapshot,
    registerEditorTeardown,
  } = options;

  nodeEl.addClass("ss-studio-text-node-card");
  const autoWidth = isStudioTextNodeAutoWidth(node);
  nodeEl.classList.toggle("is-auto-width", autoWidth);
  nodeEl.classList.toggle("is-editing-text", Boolean(isEditing));
  if (autoWidth) {
    nodeEl.style.removeProperty("width");
  } else {
    nodeEl.style.width = `${resolveStudioTextNodeWidth(node)}px`;
  }
  const fitAutoWidth = (): void => {
    if (!autoWidth || isEditing || !textSurfaceEl || !nodeEl.isConnected) {
      return;
    }
    const extent = measureStudioTextGlyphExtent(textSurfaceEl);
    if (!extent) {
      return;
    }
    const ownerWindow = getStudioOwnerWindow(nodeEl);
    const surfaceStyle = ownerWindow.getComputedStyle(textSurfaceEl);
    const cardStyle = ownerWindow.getComputedStyle(nodeEl);
    const px = (value: string): number => { const parsed = parseFloat(value); return Number.isFinite(parsed) ? parsed : 0; };
    const width = resolveStudioTextAutoWidth({
      glyphWidth: extent.width,
      zoom: graphInteraction.getGraphZoom(),
      paddingInline: px(surfaceStyle.paddingLeft) + px(surfaceStyle.paddingRight),
      borderInline: px(cardStyle.borderLeftWidth) + px(cardStyle.borderRightWidth),
      minWidth: STUDIO_GRAPH_TEXT_NODE_AUTO_MIN_WIDTH,
      maxWidth: STUDIO_GRAPH_TEXT_NODE_AUTO_MAX_WIDTH,
    });
    const next = `${width}px`;
    if (nodeEl.style.width === next) {
      return;
    }
    nodeEl.style.width = next;
    onNodeGeometryMutated(node);
  };

  const getCurrentFontSize = (): number => resolveStudioTextNodeFontSize(node);
  let textSurfaceEl: HTMLElement | HTMLTextAreaElement | null = null;
  const applyFontSize = (fontSize: number): void => {
    if (textSurfaceEl) {
      textSurfaceEl.style.setProperty("--ss-studio-text-node-font-size", `${fontSize}px`);
    }
  };

  const contentEl = nodeEl.createDiv({ cls: "ss-studio-text-node-content" });
  const textValue = readStudioTextNodeValue(node);
  const fontSize = getCurrentFontSize() || STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE;

  if (isEditing) {
    const liveEditorMounted =
      !isStudioCardLocked(busy) && createMarkdownEditor
        ? mountLiveMarkdownEditor({
            contentEl,
            node,
            textValue,
            createMarkdownEditor,
            registerEditorTeardown,
            initialEditorSnapshot,
            onNodeConfigValueChange,
            onStopTextNodeEdit,
            shouldAutoFocus,
            initialFocusPoint,
            adoptTextSurface: (el) => {
              textSurfaceEl = el;
              applyFontSize(fontSize);
            },
          })
        : false;
    if (!liveEditorMounted) {
      renderTextNodeTextarea();
    }
  } else {
    renderTextNodeDisplay();
  }

  function renderTextNodeTextarea(): void {
    const textAreaEl = contentEl.createEl("textarea", {
      cls: "ss-studio-text-node-editor",
      attr: {
        "aria-label": `${node.title || "Text"} content`,
        placeholder: "Text",
      },
    });
    textAreaEl.rows = 1;
    textAreaEl.value = textValue;
    lockStudioControl(busy, textAreaEl);
    textSurfaceEl = textAreaEl;
    applyFontSize(fontSize);
    const syncEditorHeight = (): void => {
      textAreaEl.setCssStyles({ height: "auto" });
      const scrollHeight = textAreaEl.scrollHeight;
      if (scrollHeight > 0) {
        textAreaEl.style.height = `${scrollHeight}px`;
      }
    };
    syncEditorHeight();
    textAreaEl.addEventListener("input", (event) => {
      syncEditorHeight();
      const nextValue = (event.target as HTMLTextAreaElement).value;
      onNodeConfigValueChange(node.id, "value", nextValue, {
        mode: "continuous",
        captureHistory: false,
      });
    });
    textAreaEl.addEventListener("keydown", (event) => {
      if (
        event.key !== "Escape"
        || event.isComposing
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      textAreaEl.blur();
    });
    textAreaEl.addEventListener("blur", () => {
      onStopTextNodeEdit(node.id);
    });
    if (shouldAutoFocus && !isStudioCardLocked(busy)) {
      requestStudioAnimationFrame(textAreaEl, () => {
        textAreaEl.focus();
        textAreaEl.select();
      });
    }
  }

  function renderTextNodeDisplay(): void {
    const hasText = textValue.trim().length > 0;
    const displayEl = contentEl.createDiv({
      cls: "ss-studio-text-node-display",
      text: hasText ? "" : "Text",
    });
    displayEl.classList.toggle("is-placeholder", !hasText);
    textSurfaceEl = displayEl;
    applyFontSize(fontSize);
    if (hasText) {
      renderTextNodeDisplayContent(displayEl);
    }
    bindStudioTextNodeDisplayGestures({
      displayEl,
      nodeEl,
      nodeId: node.id,
      graphInteraction,
      resolveFocusTarget: (event) => resolveStudioTextNodeFocusTarget(textValue, displayEl, event),
      onRequestTextNodeEdit,
    });
  }

  function renderTextNodeDisplayContent(displayEl: HTMLElement): void {
    if (!renderMarkdownPreview) {
      displayEl.setText(textValue);
      requestStudioAnimationFrame(displayEl, fitAutoWidth);
      return;
    }
    displayEl.addClass("is-markdown");
    const fallBackToPlainText = (): void => {
      displayEl.removeClass("is-markdown");
      displayEl.empty();
      displayEl.setText(textValue);
      fitAutoWidth();
    };
    try {
      void Promise.resolve(
        renderMarkdownPreview(node, textValue, displayEl)
      ).then(fitAutoWidth, fallBackToPlainText);
    } catch {
      fallBackToPlainText();
    }
  }

  return mountStudioGraphNodeResizeFrame({
    node,
    nodeEl,
    title: "Resize text",
    ariaLabel: "Resize text",
    interactionLocked: busy,
    getGraphZoom: () => graphInteraction.getGraphZoom(),
    showResizeGuides: (moving, edges) =>
      graphInteraction.showNodeResizeGuides(node.id, moving, edges),
    onResizeGuidesEnd: () => graphInteraction.clearAlignmentGuides(),
    onNodeConfigValueChange,
    onNodeResize,
    applySize: ({ width }) => {
      nodeEl.classList.remove("is-auto-width");
      nodeEl.style.width = `${width}px`;
    },
    applyFontSize: (nextFontSize) => {
      applyFontSize(nextFontSize);
    },
    readFontSize: () => getCurrentFontSize() || STUDIO_GRAPH_TEXT_NODE_DEFAULT_FONT_SIZE,
    readInitialSize: () => ({
      width: autoWidth && nodeEl.offsetWidth > 0 ? nodeEl.offsetWidth : resolveStudioTextNodeWidth(node),
      height: resolveStudioTextNodeHeight(node, nodeEl),
    }),
  });
}
