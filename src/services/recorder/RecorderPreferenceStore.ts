import { getHostDeviceType } from "../../platform/hostCapabilities";

export type RecorderPreferenceHost = "desktop" | "mobile" | "unknown";

const STORAGE_PREFIX = "systemsculpt-ai:recorder-microphone";
const memoryPreferences = new Map<string, string>();

export function normalizePreferredMicrophoneId(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  return normalized && normalized !== "default" ? normalized : "";
}

export function getCurrentRecorderPreferenceHost(): RecorderPreferenceHost {
  switch (getHostDeviceType()) {
    case "Desktop":
      return "desktop";
    case "Mobile":
      return "mobile";
    default:
      return "unknown";
  }
}

export function getCurrentHostPreferredMicrophoneId(
  ownerWindow: Window,
  vaultIdentity: string,
): string {
  const host = getCurrentRecorderPreferenceHost();
  if (host === "unknown") return "";
  const key = recorderPreferenceKey(vaultIdentity, host);
  try {
    const stored = ownerWindow.localStorage.getItem(key);
    if (stored !== null) return normalizePreferredMicrophoneId(stored);
  } catch {
    // empty
  }
  return normalizePreferredMicrophoneId(memoryPreferences.get(key));
}

export function setCurrentHostPreferredMicrophoneId(
  ownerWindow: Window,
  vaultIdentity: string,
  preferredMicrophoneId: unknown,
): void {
  const host = getCurrentRecorderPreferenceHost();
  if (host === "unknown") return;
  const key = recorderPreferenceKey(vaultIdentity, host);
  const value = normalizePreferredMicrophoneId(preferredMicrophoneId);
  memoryPreferences.set(key, value);
  try {
    ownerWindow.localStorage.setItem(key, value);
  } catch {
    // empty
  }
}

export function seedCurrentHostPreferredMicrophoneId(
  ownerWindow: Window,
  vaultIdentity: string,
  preferredMicrophoneId: unknown,
): boolean {
  const host = getCurrentRecorderPreferenceHost();
  const value = normalizePreferredMicrophoneId(preferredMicrophoneId);
  if (host === "unknown" || !value) return false;

  const key = recorderPreferenceKey(vaultIdentity, host);
  try {
    if (ownerWindow.localStorage.getItem(key) !== null) return false;
  } catch {
    // Fall through to the in-process presence check when storage is unreadable.
  }
  if (memoryPreferences.has(key)) return false;

  memoryPreferences.set(key, value);
  try {
    ownerWindow.localStorage.setItem(key, value);
  } catch {
    // empty
  }
  return true;
}

function recorderPreferenceKey(
  vaultIdentity: string,
  host: Exclude<RecorderPreferenceHost, "unknown">,
): string {
  const vault = encodeURIComponent(vaultIdentity.trim() || "default-vault");
  return `${STORAGE_PREFIX}:${vault}:${host}`;
}
