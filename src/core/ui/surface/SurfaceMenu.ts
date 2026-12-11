import type { Menu } from "obsidian";

const isEscapeKeydown = (event: Event | undefined): boolean =>
  event?.type === "keydown" && (event as KeyboardEvent).key === "Escape";

export function containMenuEscape(menu: Menu, ownerDocument: Document): () => void {
  const ownerWindow = ownerDocument.defaultView ?? window;
  const ownerEvents: { event?: Event } = ownerWindow;
  const mainEvents: { event?: Event } = window;
  const release = (): void => ownerDocument.removeEventListener("keydown", onKeydown, true);
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.isComposing) return;
    release();
    event.preventDefault();
    event.stopPropagation();
    menu.hide();
  };
  ownerDocument.addEventListener("keydown", onKeydown, true);
  return () => {
    if (isEscapeKeydown(ownerEvents.event) || isEscapeKeydown(mainEvents.event)) {
      ownerWindow.setTimeout(release, 0);
      return;
    }
    release();
  };
}

export function returnFocusAfterMenu(host: HTMLElement, target: () => HTMLElement | null | undefined): void {
  const ownerDocument = host.ownerDocument;
  const before = ownerDocument.activeElement;
  (ownerDocument.defaultView ?? window).setTimeout(() => {
    const active = ownerDocument.activeElement;
    const meaningfulFocus = active && active !== ownerDocument.body && !active.closest(".menu");
    const outsideLeaf = !host.closest(".workspace-leaf")?.contains(active);
    if (meaningfulFocus && (active !== before || outsideLeaf) && active !== target()) return;
    const element = target();
    if (element?.isConnected) element.focus();
  }, 0);
}
