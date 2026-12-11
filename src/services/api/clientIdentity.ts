import { apiVersion } from "obsidian";
import { API_BASE_URL } from "../../constants/api";
import { getHostOperatingSystem } from "../../platform/hostCapabilities";

let pluginVersion = "";

export function setClientPluginVersion(version: string): void {
  pluginVersion = typeof version === "string" ? version.trim() : "";
}

type ClientPlatformTag = "ios" | "android" | "macos" | "windows" | "linux";

const PLATFORM_TAGS: Record<string, ClientPlatformTag> = {
  iOS: "ios", Android: "android", macOS: "macos", Windows: "windows", Linux: "linux",
};

function clientPlatformTag(): ClientPlatformTag | null {
  return PLATFORM_TAGS[getHostOperatingSystem()] ?? null;
}

const API_ORIGIN = new URL(API_BASE_URL).origin;

function isSystemSculptApiUrl(url: string): boolean {
  try {
    return new URL(url).origin === API_ORIGIN;
  } catch {
    return false;
  }
}

function clientIdentityHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (pluginVersion) headers["x-plugin-version"] = pluginVersion;
  const obsidianVersion = typeof apiVersion === "string" ? apiVersion.trim() : "";
  if (obsidianVersion) headers["x-obsidian-version"] = obsidianVersion;
  const platform = clientPlatformTag();
  if (platform) headers["x-systemsculpt-platform"] = platform;
  return headers;
}

export function withClientIdentityHeaders(
  url: string,
  headers: Record<string, string>,
): Record<string, string> {
  if (!isSystemSculptApiUrl(url)) return headers;
  const identity = clientIdentityHeaders();
  const taken = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  for (const name of Object.keys(identity)) {
    if (taken.has(name)) delete identity[name];
  }
  return { ...identity, ...headers };
}
