import { desktopHost } from "../platform/desktopOnly";
import { getHostOperatingSystem, type HostOperatingSystem } from "../platform/hostCapabilities";

export type ConnectDevice = Readonly<{ mode: "token"; label: string; platform?: string }>;

const LABEL_MAX_CHARS = 64;
const PLATFORM_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const PLATFORM_BY_OS: Readonly<Partial<Record<HostOperatingSystem, string>>> = {
  macOS: "macos",
  Windows: "windows",
  Linux: "linux",
  iOS: "ios",
  Android: "android",
};

/** @internal */
export function connectDeviceFor(os: HostOperatingSystem, hostname = ""): ConnectDevice {
  const platform = PLATFORM_BY_OS[os];
  const base = platform ? `Obsidian on ${os}` : "Obsidian";
  const name = (hostname.trim().split(".")[0] ?? "").replace(/\s+/g, " ").trim();
  const budget = LABEL_MAX_CHARS - base.length - " ()".length;
  const label = name && budget > 0 ? `${base} (${[...name].slice(0, budget).join("")})` : base;
  return platform ? { mode: "token", label, platform } : { mode: "token", label };
}

export function currentConnectDevice(): ConnectDevice {
  return connectDeviceFor(getHostOperatingSystem(), desktopHost.hostname());
}

export function readConnectDevice(value: unknown): ConnectDevice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { mode, label, platform } = value as Record<string, unknown>;
  if (mode !== "token" || typeof label !== "string" || !label || [...label].length > LABEL_MAX_CHARS) return null;
  if (platform === undefined) return { mode, label };
  return typeof platform === "string" && PLATFORM_PATTERN.test(platform) ? { mode, label, platform } : null;
}
