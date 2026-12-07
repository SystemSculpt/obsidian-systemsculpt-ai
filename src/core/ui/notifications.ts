import { App, Notice } from "obsidian";
import { showPrompt } from "./modals/PromptModal";
import { createSurfaceFragment, getSurfaceOwnerWindow, resolveSurfaceDomContext } from "./surface";

interface NotificationOptions {
  duration?: number;
}

interface ConfirmOptions {
  title?: string;
  primaryButton?: string;
  secondaryButton?: string;
  icon?: string;
}

export async function showConfirm(
  app: App,
  message: string,
  options: ConfirmOptions = {}
): Promise<{ confirmed: boolean }> {
  const {
    title = "Confirm Action",
    primaryButton = "Confirm",
    secondaryButton = "Cancel",
    icon = "help-circle",
  } = options;

  const result = await showPrompt(app, message, {
    title,
    primaryButton,
    secondaryButton,
    icon,
  });

  return { confirmed: result?.confirmed || false };
}

export function showActionNotice(
  message: string,
  action: { label: string; onSelect: () => void },
  options: NotificationOptions = {},
): Notice {
  const fragment = createSurfaceFragment(resolveSurfaceDomContext().document);
  fragment.createDiv({ cls: "systemsculpt-notice-message", text: message });
  const button = fragment.createEl("button", {
    cls: "systemsculpt-notice-action mod-cta",
    text: action.label,
    attr: { type: "button", "data-testid": "notice.action" },
  });
  const notice = new Notice(fragment, options.duration ?? 10_000);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    notice.hide();
    action.onSelect();
  });
  return notice;
}

export function askInNotice(
  message: string,
  labels: { confirm: string; cancel: string },
  signal?: AbortSignal,
): Promise<boolean | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const fragment = createSurfaceFragment(resolveSurfaceDomContext().document);
    fragment.createDiv({ cls: "systemsculpt-notice-message", text: message });
    const actions = fragment.createDiv({ cls: "systemsculpt-notice-actions" });
    const confirm = actions.createEl("button", {
      cls: "systemsculpt-notice-action mod-warning",
      text: labels.confirm,
      attr: { type: "button", "data-testid": "notice.confirm" },
    });
    const cancel = actions.createEl("button", {
      cls: "systemsculpt-notice-action",
      text: labels.cancel,
      attr: { type: "button", "data-testid": "notice.cancel" },
    });
    const notice = new Notice(fragment, 0);
    let settled = false;
    const settle = (answer: boolean | null, hide: boolean) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (hide) notice.hide();
      resolve(answer);
    };
    const onAbort = () => settle(null, true);
    signal?.addEventListener("abort", onAbort, { once: true });
    for (const [button, answer] of [[confirm, true], [cancel, false]] as const) {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        settle(answer, true);
      });
    }
    const messageElement = (notice as { noticeEl?: HTMLElement }).noticeEl;
    (messageElement?.closest(".notice") ?? messageElement)?.addEventListener("click", () => settle(false, false));
  });
}

const BUTTON_RESULT_MS = 1_500;
const buttonResults = new WeakMap<HTMLElement, { label: string; timer: number }>();

export function flashButtonResult(button: HTMLElement, result: string, durationMs = BUTTON_RESULT_MS): void {
  const labelEl = button.querySelector<HTMLElement>(".ss-button__label") ?? button;
  const ownerWindow = getSurfaceOwnerWindow(button);
  const pending = buttonResults.get(button);
  if (pending) ownerWindow.clearTimeout(pending.timer);
  const label = pending?.label ?? labelEl.textContent ?? "";
  labelEl.textContent = result;
  const timer = ownerWindow.setTimeout(() => {
    buttonResults.delete(button);
    labelEl.textContent = label;
  }, durationMs);
  buttonResults.set(button, { label, timer });
}
