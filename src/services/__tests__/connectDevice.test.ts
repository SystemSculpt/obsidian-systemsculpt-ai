import { Platform } from "obsidian";
import { connectDeviceFor, currentConnectDevice, readConnectDevice } from "../connectDevice";

type HostPlatform = Record<"isDesktop" | "isDesktopApp" | "isMacOS" | "isWin" | "isLinux" | "isIosApp" | "isAndroidApp", boolean | undefined>;

describe("sign-in device (TRL-507)", () => {
  it.each([
    ["macOS", "macos"],
    ["Windows", "windows"],
    ["Linux", "linux"],
    ["iOS", "ios"],
    ["Android", "android"],
  ] as const)("names %s and sends the platform %s", (os, platform) => {
    expect(connectDeviceFor(os)).toEqual({ mode: "token", label: `Obsidian on ${os}`, platform });
  });

  it("adds the computer's name without its network domain", () => {
    expect(connectDeviceFor("macOS", "Work-MacBook.local"))
      .toEqual({ mode: "token", label: "Obsidian on macOS (Work-MacBook)", platform: "macos" });
    expect(connectDeviceFor("Linux", "  build   box.corp.example ").label).toBe("Obsidian on Linux (build box)");
    expect(connectDeviceFor("Windows", ".local").label).toBe("Obsidian on Windows");
  });

  it("keeps the label within the 64 characters the server keeps", () => {
    const { label } = connectDeviceFor("Windows", "D".repeat(80));
    expect([...label]).toHaveLength(64);
    expect(label).toMatch(/^Obsidian on Windows \(D+\)$/);
  });

  it("sends no platform for a host it cannot name", () => {
    expect(connectDeviceFor("Unknown")).toEqual({ mode: "token", label: "Obsidian" });
  });

  describe("on this host", () => {
    const platform = Platform as unknown as HostPlatform;
    const host = window as unknown as { require?: unknown };
    let saved: { platform: HostPlatform; require: unknown };

    beforeEach(() => {
      saved = { platform: { ...platform }, require: host.require };
    });

    afterEach(() => {
      // Drop flags a test added (Platform starts without some of them), then put the rest back.
      for (const key of Object.keys(platform) as (keyof HostPlatform)[]) {
        if (!Object.hasOwn(saved.platform, key)) delete platform[key];
      }
      Object.assign(platform, saved.platform);
      host.require = saved.require;
    });

    // Each test names the whole host, so the random order can't leave another test's OS behind.
    const desktop = { isDesktop: true, isDesktopApp: true, isMacOS: false, isWin: false, isLinux: false, isIosApp: false, isAndroidApp: false };

    it("reads the operating system and the desktop computer's name", () => {
      Object.assign(platform, desktop, { isMacOS: true });
      host.require = jest.fn(() => ({ hostname: () => "Studio.local" }));

      expect(currentConnectDevice()).toEqual({ mode: "token", label: "Obsidian on macOS (Studio)", platform: "macos" });
      expect(host.require).toHaveBeenCalledWith("node:os");
    });

    it("names only the operating system on mobile, without loading Node", () => {
      Object.assign(platform, desktop, { isDesktop: false, isDesktopApp: false, isIosApp: true });
      host.require = jest.fn();

      expect(currentConnectDevice()).toEqual({ mode: "token", label: "Obsidian on iOS", platform: "ios" });
      expect(host.require).not.toHaveBeenCalled();
    });
  });

  it.each([
    { mode: "token", label: "Obsidian on Linux (box)", platform: "linux" },
    { mode: "token", label: "Obsidian" },
  ])("reads back a stored device: %j", (device) => {
    expect(readConnectDevice({ ...device, extra: 1 })).toEqual(device);
  });

  it.each([
    null,
    "device",
    [],
    { mode: "bearer", label: "Obsidian" },
    { mode: "token", label: "" },
    { mode: "token", label: "x".repeat(65) },
    { mode: "token", label: "Obsidian", platform: "MacOS" },
    { mode: "token", label: "Obsidian", platform: 1 },
  ])("rejects a stored value that is not a device: %j", (value) => {
    expect(readConnectDevice(value)).toBeNull();
  });
});
