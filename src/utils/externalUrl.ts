import { resolveElectronModule } from "../platform/hostCapabilities";

export async function openExternalUrl(url: string, ownerWindow?: Window): Promise<boolean> {
  const trimmed = String(url || "").trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const href = parsed.toString();

  const targetWindow = ownerWindow
    ?? (typeof window !== "undefined" ? window.activeWindow ?? window : undefined);
  const electron = resolveElectronModule<{
    shell?: { openExternal?: (url: string) => unknown };
  }>(targetWindow);
  const shell = electron?.shell;
  try {
    if (typeof shell?.openExternal === "function") {
      await shell.openExternal(href);
      return true;
    }
  } catch {
    // empty
  }
  const doc = targetWindow?.document;
  if (doc?.body && typeof doc.body.createEl === "function") {
    const anchor = doc.body.createEl("a", {
      attr: { href, target: "_blank", rel: "noopener noreferrer" },
    });
    try {
      anchor.click();
      return true;
    } catch {
      // Fall through to window.open below.
    } finally {
      anchor.remove();
    }
  }
  if (typeof targetWindow?.open === "function") {
    targetWindow.open(href, "_blank");
    return true;
  }
  return false;
}
