import { readStudioFillTextLook, studioFillTextLookConfig } from "../../../studio/StudioFillTextNode";
import { resolveStudioFillTextNodeSize } from "../../../studio/StudioNodeGeometry";
import type { StudioJsonValue } from "../../../studio/types";
import { getStudioOwnerWindow, requestStudioAnimationFrame } from "../StudioDomContext";
import { STUDIO_GRAPH_EDITOR_SURFACE_ATTR } from "../StudioGraphDomTargeting";
import {
  createStudioFillTextMeasure,
  fitStudioFillText,
  STUDIO_FILL_TEXT_CLASS,
  STUDIO_FILL_TEXT_PLACEHOLDER,
  type StudioFillTextAppearance,
} from "./StudioFillTextSurface";
import { mountStudioFillTextToolbar, type StudioFillTextToolbar } from "./StudioFillTextToolbar";
import { markStudioNodeCardInteractive } from "./StudioGraphNodeCardPointer";
import type { StudioGraphNodeMutationOptions } from "./StudioGraphNodeCardTypes";
import { mountStudioGraphNodeResizeFrame } from "./StudioGraphNodeResizeFrame";
import {
  bindStudioTextNodeDisplayGestures,
  readStudioTextNodeValue,
  type RenderTextNodeCardOptions,
} from "./StudioGraphTextNodeCard";
import { isStudioCardLocked } from "./StudioCardLock";

type RenderFillTextNodeCardOptions = Pick<
  RenderTextNodeCardOptions,
  | "nodeEl"
  | "node"
  | "busy"
  | "graphInteraction"
  | "onNodeConfigValueChange"
  | "onNodeResize"
  | "isEditing"
  | "shouldAutoFocus"
  | "initialEditorSnapshot"
  | "onRequestTextNodeEdit"
  | "onStopTextNodeEdit"
  | "registerEditorTeardown"
>;

export function renderFillTextNodeCard(options: RenderFillTextNodeCardOptions): () => void {
  const {
    nodeEl,
    node,
    busy,
    graphInteraction,
    onNodeConfigValueChange,
    onStopTextNodeEdit,
  } = options;
  nodeEl.addClass("ss-studio-text-node-card");
  nodeEl.addClass("ss-studio-fill-text-card");
  const measure = createStudioFillTextMeasure(nodeEl);
  const appearance: StudioFillTextAppearance = {
    text: readStudioTextNodeValue(node),
    ...readStudioFillTextLook(node.config),
  };
  const save = (key: string, value: StudioJsonValue, mutationOptions: StudioGraphNodeMutationOptions): void =>
    onNodeConfigValueChange(node.id, key, value, mutationOptions);
  let box = resolveStudioFillTextNodeSize(node);
  let surface: HTMLElement | null = null;
  let toolbar: StudioFillTextToolbar | null = null;
  let closed = false;

  const fit = (): void => {
    if (!surface) {
      return;
    }
    fitStudioFillText(
      surface,
      appearance,
      {
        width: surface.clientWidth > 0 ? surface.clientWidth : box.width,
        height: surface.clientHeight > 0 ? surface.clientHeight : box.height,
      },
      measure
    );
  };

  if (options.isEditing && !isStudioCardLocked(busy)) {
    const field = nodeEl.createEl("textarea", {
      cls: STUDIO_FILL_TEXT_CLASS,
      attr: {
        "data-testid": "studio.text.field",
        "aria-label": `${node.title || "Text"} content`,
        placeholder: STUDIO_FILL_TEXT_PLACEHOLDER,
        spellcheck: "false",
        rows: "1",
        [STUDIO_GRAPH_EDITOR_SURFACE_ATTR]: "",
      },
    });
    field.value = appearance.text;
    surface = field;
    field.addEventListener("input", () => {
      appearance.text = field.value;
      fit();
      save("value", field.value, { mode: "continuous", captureHistory: false });
    });
    field.addEventListener("keydown", (event) => {
      if (event.isComposing) {
        return;
      }
      if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        event.stopPropagation();
        field.blur();
      }
    });
    const stopEditing = (next: EventTarget | null): void => {
      if (closed || next === field || toolbar?.element.contains(next as Node | null)) {
        return;
      }
      onStopTextNodeEdit(node.id);
    };
    field.addEventListener("blur", (event) => stopEditing(event.relatedTarget));
    options.registerEditorTeardown?.(node.id, () => {
      closed = true;
      return {
        selection: { anchor: field.selectionStart, head: field.selectionEnd },
        scrollTop: 0,
        focused: field.ownerDocument.activeElement === field,
      };
    });
    const workspaceEl = nodeEl.closest<HTMLElement>(".ss-studio-graph-workspace");
    toolbar = mountStudioFillTextToolbar({
      host: workspaceEl ?? nodeEl,
      docked: workspaceEl !== null,
      look: appearance,
      onChange: (change, how) => {
        Object.assign(appearance, change);
        fit();
        toolbar?.sync(appearance);
        for (const [key, value] of studioFillTextLookConfig(change)) {
          save(key, value, how);
        }
      },
      returnFocus: () => field.focus({ preventScroll: true }),
      onFocusLeft: stopEditing,
    });
    const snapshot = options.initialEditorSnapshot;
    if (snapshot) {
      field.setSelectionRange(snapshot.selection.anchor, snapshot.selection.head);
      if (snapshot.focused) {
        field.focus({ preventScroll: true });
      }
    } else if (options.shouldAutoFocus) {
      requestStudioAnimationFrame(field, () => {
        if (!field.isConnected) {
          return;
        }
        field.focus({ preventScroll: true });
        field.select();
      });
    }
  } else {
    const hasText = appearance.text.trim().length > 0;
    const display = nodeEl.createDiv({
      cls: STUDIO_FILL_TEXT_CLASS,
      text: hasText ? appearance.text : STUDIO_FILL_TEXT_PLACEHOLDER,
    });
    display.toggleClass("is-placeholder", !hasText);
    surface = display;
    markStudioNodeCardInteractive(display);
    bindStudioTextNodeDisplayGestures({
      displayEl: display,
      nodeEl,
      nodeId: node.id,
      graphInteraction,
      resolveFocusTarget: (event) => ({ x: event.clientX, y: event.clientY }),
      onRequestTextNodeEdit: options.onRequestTextNodeEdit,
    });
  }
  fit();

  const removeFrame = mountStudioGraphNodeResizeFrame({
    node,
    nodeEl,
    title: "Resize text",
    ariaLabel: "Resize text",
    interactionLocked: busy,
    getGraphZoom: () => graphInteraction.getGraphZoom(),
    showResizeGuides: (moving, edges) => graphInteraction.showNodeResizeGuides(node.id, moving, edges),
    onResizeGuidesEnd: () => graphInteraction.clearAlignmentGuides(),
    onNodeConfigValueChange,
    onNodeResize: options.onNodeResize,
    applySize: ({ width, height }) => {
      box = { width, height: height ?? box.height };
      nodeEl.style.width = `${box.width}px`;
      nodeEl.style.minHeight = `${box.height}px`;
      fit();
    },
    readInitialSize: () => ({
      width: nodeEl.offsetWidth > 0 ? nodeEl.offsetWidth : box.width,
      height: nodeEl.offsetHeight > 0 ? nodeEl.offsetHeight : box.height,
    }),
  });

  const Observer = (getStudioOwnerWindow(nodeEl) as Window & { ResizeObserver?: typeof ResizeObserver })
    .ResizeObserver;
  const observer = typeof Observer === "function" ? new Observer(() => fit()) : null;
  observer?.observe(nodeEl);

  return () => {
    closed = true;
    observer?.disconnect();
    toolbar?.dispose();
    removeFrame();
  };
}
