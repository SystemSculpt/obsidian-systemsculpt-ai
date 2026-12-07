import type { StudioGraphInteractionEngine } from "../StudioGraphInteractionEngine";

/** @internal */
export const STUDIO_NODE_CARD_INTERACTIVE_ATTR = "data-studio-interactive";

const STUDIO_NODE_CARD_INTERACTIVE_SELECTOR = [
  "input",
  "button",
  "select",
  "textarea",
  "a",
  `[${STUDIO_NODE_CARD_INTERACTIVE_ATTR}]`,
  ".ss-studio-port-pin",
  ".ss-studio-node-resize-zone",
  ".ss-studio-text-node-display",
].join(", ");

export function markStudioNodeCardInteractive(el: HTMLElement): void {
  el.setAttribute(STUDIO_NODE_CARD_INTERACTIVE_ATTR, "");
}

export function isStudioNodeCardInteractiveTarget(target: EventTarget | null): boolean {
  return (
    typeof (target as { closest?: unknown } | null)?.closest === "function" &&
    (target as Element).closest(STUDIO_NODE_CARD_INTERACTIVE_SELECTOR) !== null
  );
}

export function bindNodeCardPointerDown(options: {
  nodeEl: HTMLElement;
  nodeId: string;
  graphInteraction: StudioGraphInteractionEngine;
}): void {
  const { nodeEl, nodeId, graphInteraction } = options;
  nodeEl.addEventListener("pointerdown", (event) => {
    const pointerEvent = event;
    if (isStudioNodeCardInteractiveTarget(pointerEvent.target)) {
      return;
    }

    const modifierToggle = pointerEvent.shiftKey || pointerEvent.metaKey || pointerEvent.ctrlKey;
    if (modifierToggle) {
      graphInteraction.toggleNodeSelection(nodeId);
      return;
    }

    graphInteraction.startNodeDrag(nodeId, pointerEvent, nodeEl);
  });
}
