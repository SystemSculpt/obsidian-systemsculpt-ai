import { Component, Menu, setIcon, type MenuItem } from "obsidian";
import { containMenuEscape, returnFocusAfterMenu } from "../../core/ui/surface";
import { getHostOperatingSystem } from "../../platform/hostCapabilities";
import {
  backendMenu,
  modeMenu,
  modelMenu,
  presentRunLine,
  type AgentChromeState,
  type ChromeMenuEntry,
  type RunLineSegment,
} from "./AgentChatChrome";

export type AgentRunLineOptions = Readonly<{
  onSelectBackend: (id: string) => void;
  onSelectMode: (value: string) => void;
  onModelChange: (id: string) => void;
  onDetectAgain: () => void;
  onOpenSettings: () => void;
  onAction: (action: NonNullable<RunLineSegment["action"]>) => void;
  onModelMenuOpen?: () => void;
}>;

type MenuKind = "backend" | "mode" | "detail";

const SEGMENTS: Readonly<Record<MenuKind, Readonly<{ testId: string }>>> = {
  backend: { testId: "chat.run.backend" },
  mode: { testId: "chat.run.mode" },
  detail: { testId: "chat.run.detail" },
};

export class AgentRunLine extends Component {
  public readonly element: HTMLElement;
  private state: AgentChromeState | null = null;
  private segments: HTMLButtonElement[] = [];
  private openMenu: Menu | null = null;
  private openMenuKind: MenuKind | null = null;
  private openMenuLoading = false;
  private openBackendItems = new Map<string, MenuItem>();

  constructor(parent: HTMLElement, private readonly options: AgentRunLineOptions) {
    super();
    this.element = parent.createDiv({
      cls: "systemsculpt-agent-run-line",
      attr: {
        role: "toolbar",
        "aria-label": "Chat run settings",
        "data-testid": "chat.run",
      },
    });
    this.registerDomEvent(this.element, "keydown", (event) => this.handleKeydown(event));
  }

  public override onunload(): void {
    this.openMenu?.hide();
    this.openMenu = null;
  }

  public render(state: AgentChromeState): void {
    const detectionChanged = this.state?.detection !== state.detection;
    this.state = state;
    const focusedKey = this.segments.find((segment) =>
      segment === segment.ownerDocument.activeElement)?.dataset.segment;
    const presentation = presentRunLine(state);
    this.element.empty();
    this.segments = [];
    this.element.classList.toggle("is-detecting", presentation.kind === "detecting");
    if (presentation.kind === "detecting") {
      const status = this.element.createSpan({
        cls: "systemsculpt-agent-run-status",
        attr: { "data-testid": "chat.run.detecting" },
      });
      const icon = status.createSpan({ cls: "systemsculpt-agent-run-icon is-spinning", attr: { "aria-hidden": "true" } });
      setIcon(icon, "loader-circle");
      status.createSpan({ text: presentation.label });
      return;
    }
    presentation.segments.forEach((segment, index) => {
      if (index > 0) {
        this.element.createSpan({ cls: "systemsculpt-agent-run-separator", text: "·", attr: { "aria-hidden": "true" } });
      }
      this.segments.push(this.renderSegment(segment, index === 0));
    });
    const restored = focusedKey
      ? this.segments.find((segment) => segment.dataset.segment === focusedKey)
      : undefined;
    if (restored) {
      this.setRovingFocus(restored);
      restored.focus();
    }
    if (this.openMenuKind) {
      this.segment(this.openMenuKind)?.setAttribute("aria-expanded", "true");
      if (this.openMenuLoading && state.backend === "codex" && state.codex.models !== null) {
        this.showMenu(this.openMenuKind);
      } else if (this.openMenuKind === "backend" && detectionChanged) {
        const entries = backendMenu(state).filter(entry => entry.kind === "item");
        if (entries.length !== this.openBackendItems.size || entries.some(entry => !this.openBackendItems.has(entry.id))) {
          this.showMenu("backend");
        } else {
          for (const entry of entries) this.updateMenuItem(this.openBackendItems.get(entry.id)!, "backend", entry);
        }
      }
    }
  }

  public openBackendMenu(): void {
    this.showMenu("backend");
  }

  public openModeMenu(): void {
    this.showMenu("mode");
  }

  private renderSegment(segment: RunLineSegment, first: boolean): HTMLButtonElement {
    const button = this.element.createEl("button", {
      cls: `systemsculpt-agent-run-segment is-${segment.key}`,
      attr: {
        type: "button",
        "data-testid": SEGMENTS[segment.key].testId,
        "data-segment": segment.key,
        "aria-label": segment.ariaLabel,
        tabindex: first ? "0" : "-1",
        ...(segment.menu ? { "aria-haspopup": "menu", "aria-expanded": "false" } : {}),
      },
    });
    if (segment.menu && (segment.key === "backend" || segment.key === "mode")) {
      const modifier = getHostOperatingSystem() === "macOS" ? "Meta" : "Control";
      button.setAttribute("aria-keyshortcuts", `${modifier}+${segment.key === "backend" ? "Shift+" : ""}.`);
    }
    if (segment.tone) button.addClass(`is-${segment.tone}`);
    if (segment.key === "mode" && this.state) {
      button.dataset.mode = this.state.backend === "claude"
        ? this.state.claude.mode
        : this.state.backend === "codex"
          ? this.state.codex.mode
          : this.state.hostedMode;
    }
    if (segment.icon) {
      const icon = button.createSpan({ cls: "systemsculpt-agent-run-icon", attr: { "aria-hidden": "true" } });
      setIcon(icon, segment.icon);
    }
    const label = button.createSpan({ cls: "systemsculpt-agent-run-label", text: segment.label });
    if (segment.wideSuffix) {
      label.createSpan({ cls: "systemsculpt-agent-run-wide", text: segment.wideSuffix });
    }
    if (segment.menu) {
      const chevron = button.createSpan({ cls: "systemsculpt-agent-run-chevron", attr: { "aria-hidden": "true" } });
      setIcon(chevron, "chevron-down");
    }
    button.addEventListener("click", () => {
      this.setRovingFocus(button);
      if (segment.menu) this.showMenu(segment.key);
      else if (segment.action) this.options.onAction(segment.action);
    });
    return button;
  }

  private showMenu(kind: MenuKind): void {
    const state = this.state;
    const opener = this.segment(kind);
    if (!state || !opener || opener.getAttribute("aria-haspopup") !== "menu") return;
    if (kind === "detail") this.options.onModelMenuOpen?.();
    this.openMenu?.hide();
    const entries = kind === "backend"
      ? backendMenu(state)
      : kind === "mode"
        ? modeMenu(state)
        : modelMenu(state);
    const menu = new Menu().setUseNativeMenu(false);
    const ownerDocument = opener.ownerDocument;
    const releaseEscape = containMenuEscape(menu, ownerDocument);
    for (const entry of entries) this.addEntry(menu, kind, entry, (id) => this.select(kind, id));
    menu.onHide(() => {
      releaseEscape();
      if (this.openMenu !== menu) return;
      this.openMenu = null;
      this.openMenuKind = null;
      this.openBackendItems.clear();
      this.segment(kind)?.setAttribute("aria-expanded", "false");
      returnFocusAfterMenu(this.element, () => this.segment(kind));
    });
    this.openMenu = menu;
    this.openMenuKind = kind;
    this.openMenuLoading = kind === "detail" && state.backend === "codex" && state.codex.models === null;
    opener.setAttribute("aria-expanded", "true");
    const rect = opener.getBoundingClientRect();
    const lineLeft = this.element.getBoundingClientRect().left;
    menu.showAtPosition({ x: Math.min(rect.left, lineLeft), y: rect.top, overlap: true, left: false }, ownerDocument);
  }

  private segment(kind: MenuKind): HTMLButtonElement | undefined {
    return this.segments.find((segment) => segment.dataset.segment === kind);
  }

  private addEntry(menu: Menu, kind: MenuKind, entry: ChromeMenuEntry, onSelect: (id: string) => void): void {
    if (entry.kind === "separator") {
      menu.addSeparator();
      return;
    }
    menu.addItem((item) => {
      if (entry.kind === "label") {
        item.setTitle(createFragment((fragment) => {
          fragment.createSpan({ cls: "systemsculpt-agent-menu-label", text: entry.title });
        })).setIsLabel(true);
        return;
      }
      this.updateMenuItem(item, kind, entry);
      if (kind === "backend") this.openBackendItems.set(entry.id, item);
      item.onClick(() => onSelect(entry.id));
    });
  }

  private updateMenuItem(item: MenuItem, kind: MenuKind, entry: Extract<ChromeMenuEntry, { kind: "item" }>): void {
    const title = createFragment((fragment) => {
      fragment.createSpan({
        cls: "systemsculpt-agent-menu-title",
        text: entry.title,
        attr: { "data-menu-item": `${kind}.${entry.id}` },
      });
      if (entry.description) {
        fragment.createSpan({ cls: "systemsculpt-agent-menu-description", text: entry.description });
      }
    });
    item.setTitle(title);
    if (entry.icon) item.setIcon(entry.icon);
    if (entry.checked !== undefined) item.setChecked(entry.checked);
    item.setDisabled(entry.disabled ?? false);
    if (entry.warning) item.setWarning(true);
  }

  private select(kind: MenuKind, id: string): void {
    if (kind === "backend") {
      if (id === "detect") this.options.onDetectAgain();
      else if (id === "settings") this.options.onOpenSettings();
      else this.options.onSelectBackend(id);
    } else if (kind === "mode") {
      this.options.onSelectMode(id);
    } else {
      this.options.onModelChange(id);
    }
  }

  private handleKeydown(event: KeyboardEvent): void {
    const index = this.segments.findIndex((segment) => segment === event.target);
    if (index < 0) return;
    const last = this.segments.length - 1;
    const next = event.key === "ArrowRight"
      ? (index + 1) % this.segments.length
      : event.key === "ArrowLeft"
        ? (index - 1 + this.segments.length) % this.segments.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : event.key === "ArrowUp" || event.key === "ArrowDown"
              ? -2
              : -1;
    if (next === -1) return;
    event.preventDefault();
    if (next === -2) {
      this.segments[index].click();
      return;
    }
    this.setRovingFocus(this.segments[next]);
    this.segments[next].focus();
  }

  private setRovingFocus(target: HTMLButtonElement): void {
    for (const segment of this.segments) segment.tabIndex = segment === target ? 0 : -1;
  }
}
