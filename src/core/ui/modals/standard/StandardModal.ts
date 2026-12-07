import { App, Modal } from "obsidian";
import {
  applyPluginSurface,
  createUiAction,
  createUiSearch,
  type UiActionTone,
  type UiSearchHandle,
} from "../../surface";

export interface ModalAsyncTaskScope {
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

export class StandardModal extends Modal {
  private static nextTitleId = 0;
  private static readonly fallbackAccessibleName = "SystemSculpt";

  protected headerEl: HTMLElement;
  public contentEl: HTMLElement;
  protected footerEl: HTMLElement;
  private listenerCleanups: (() => void)[] = [];
  private searchHandles: UiSearchHandle[] = [];
  private asyncTaskEpoch = 0;
  private asyncTaskControllers = new Map<string, AbortController>();
  private modalIsOpen = false;

  constructor(app: App) {
    super(app);

    this.modalEl.empty();
    this.headerEl = this.modalEl.createDiv("ss-modal__header");
    this.contentEl = this.modalEl.createDiv("ss-modal__content");
    this.footerEl = this.modalEl.createDiv("ss-modal__footer");
    applyPluginSurface(this.modalEl, "modal");
    this.modalEl.addClass("ss-modal");
    this.applyBaseSemantics();
  }

  onOpen() {
    this.invalidateAsyncTasks();
    this.modalIsOpen = true;
    this.applyBaseSemantics();
    this.createModalStructure();
  }

  onClose() {
    this.modalIsOpen = false;
    this.invalidateAsyncTasks();
    this.removeAllListeners();
    this.searchHandles.forEach((search) => search.destroy());
    this.searchHandles = [];
    this.modalEl.empty();
    this.applyBaseSemantics();
  }

  protected beginAsyncTask(key: string): ModalAsyncTaskScope {
    this.asyncTaskControllers.get(key)?.abort();

    const ownerWindow = this.modalEl.ownerDocument.defaultView;
    const AbortControllerCtor = ownerWindow?.AbortController
      ?? AbortController;
    const controller = new AbortControllerCtor();
    const epoch = this.asyncTaskEpoch;
    this.asyncTaskControllers.set(key, controller);

    return {
      signal: controller.signal,
      isCurrent: () =>
        this.modalIsOpen &&
        !controller.signal.aborted &&
        this.asyncTaskEpoch === epoch &&
        this.asyncTaskControllers.get(key) === controller,
    };
  }

  private invalidateAsyncTasks(): void {
    this.asyncTaskEpoch += 1;
    this.asyncTaskControllers.forEach((controller) => controller.abort());
    this.asyncTaskControllers.clear();
  }

  private applyBaseSemantics(): void {
    this.modalEl.setAttr("role", "dialog");
    this.modalEl.setAttr("aria-modal", "true");
    this.modalEl.removeAttribute("aria-labelledby");
    this.modalEl.removeAttribute("aria-describedby");
    this.modalEl.setAttr("aria-label", StandardModal.fallbackAccessibleName);
  }

  protected registerDomEvent<K extends keyof HTMLElementEventMap>(
    element: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ) {
    element.addEventListener(type, listener);
    this.listenerCleanups.push(() => element.removeEventListener(type, listener));
  }

  private removeAllListeners() {
    this.listenerCleanups.forEach((cleanup) => cleanup());
    this.listenerCleanups = [];
  }

  protected createModalStructure() {
    this.modalEl.empty();
    this.headerEl = this.modalEl.createDiv("ss-modal__header");
    this.contentEl = this.modalEl.createDiv("ss-modal__content");
    this.footerEl = this.modalEl.createDiv("ss-modal__footer");
  }

  setSize(size: "small" | "medium" | "large" | "fullwidth") {
    this.modalEl.removeClass("ss-modal--small", "ss-modal--medium", "ss-modal--large", "ss-modal--fullwidth");
    
    this.modalEl.addClass(`ss-modal--${size}`);
  }

  addTitle(title: string, description?: string) {
    const titleContainer = this.headerEl.createDiv({ cls: "ss-modal__title-container" });
    const titleId = `ss-modal-title-${++StandardModal.nextTitleId}`;
    titleContainer.createEl("h2", {
      text: title,
      cls: "ss-modal__title",
      attr: { id: titleId },
    });

    this.modalEl.removeAttribute("aria-label");
    this.modalEl.setAttr("aria-labelledby", titleId);
    
    this.addCloseButton(titleContainer);
    
    if (description) {
      const descriptionId = `${titleId}-description`;
      this.headerEl.createDiv({
        text: description,
        cls: "ss-modal__description",
        attr: { id: descriptionId },
      });
      this.modalEl.setAttr("aria-describedby", descriptionId);
    }
  }

  addActionButton(
    testId: string,
    text: string,
    callback: () => void,
    primary: boolean = false,
    icon?: string,
    tone?: UiActionTone,
  ) {
    const button = createUiAction(this.footerEl, {
      label: text,
      testId,
      icon,
      tone: tone ?? (primary ? "primary" : "default"),
    });
    this.registerDomEvent(button, "click", callback);
    return button;
  }

  addSearchBar(testId: string, placeholder: string, callback: (query: string) => void) {
    const search = createUiSearch(this.contentEl, {
      placeholder,
      testId,
      onQuery: callback,
    });
    search.root.addClass("ss-modal__search");
    this.searchHandles.push(search);
    return search.input;
  }

  protected addCloseButton(
    parent: HTMLElement,
    onClose: () => void = () => this.close(),
  ): HTMLButtonElement {
    const closeButton = createUiAction(parent, {
      label: "Close",
      testId: "modal.close",
      icon: "x",
      size: "icon",
    });
    closeButton.addClass("ss-modal__close-button");
    this.registerDomEvent(closeButton, "click", onClose);
    return closeButton;
  }
}
