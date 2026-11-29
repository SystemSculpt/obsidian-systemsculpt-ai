import { desktopHost } from "../platform/desktopOnly";
import { getHostOperatingSystem, type HostOperatingSystem } from "../platform/hostCapabilities";

/**
 * What a sign-in tells the server about this device, so that it answers with
 * a token for this device instead of the account's license key (TRL-507).
 * The account owner sees the label and platform under Connected devices. One
 * sign-in sends the same values on every poll and exchange.
 */
export type ConnectDevice = Readonly<{ mode: "token"; label: string; platform?: string }>;

/** The server keeps the first 64 characters of a label. */
const LABEL_MAX_CHARS = 64;
const PLATFORM_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const PLATFORM_BY_OS: Readonly<Partial<Record<HostOperatingSystem, string>>> = {
  macOS: "macos",
  Windows: "windows",
  Linux: "linux",
  iOS: "ios",
  Android: "android",
};

/**
 * "Obsidian on macOS (Work-MacBook)": the operating system, and the
 * computer's name where the desktop host gives one.
 * @internal Tests describe each host through it.
 */
export function connectDeviceFor(os: HostOperatingSystem, hostname = ""): ConnectDevice {
  const platform = PLATFORM_BY_OS[os];
  const base = platform ? `Obsidian on ${os}` : "Obsidian";
  // The first DNS label names the computer; "Work-MacBook.local" or
  // "box.corp.example" would also name its network.
  const name = (hostname.trim().split(".")[0] ?? "").replace(/\s+/g, " ").trim();
  const budget = LABEL_MAX_CHARS - base.length - " ()".length;
  const label = name && budget > 0 ? `${base} (${[...name].slice(0, budget).join("")})` : base;
  return platform ? { mode: "token", label, platform } : { mode: "token", label };
}

/** This device, described once when a sign-in starts. */
export function currentConnectDevice(): ConnectDevice {
  return connectDeviceFor(getHostOperatingSystem(), desktopHost.hostname());
}

/** The device saved with a pending sign-in, or null when the stored value is not one. */
export function readConnectDevice(value: unknown): ConnectDevice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { mode, label, platform } = value as Record<string, unknown>;
  if (mode !== "token" || typeof label !== "string" || !label || [...label].length > LABEL_MAX_CHARS) return null;
  if (platform === undefined) return { mode, label };
  return typeof platform === "string" && PLATFORM_PATTERN.test(platform) ? { mode, label, platform } : null;
}
