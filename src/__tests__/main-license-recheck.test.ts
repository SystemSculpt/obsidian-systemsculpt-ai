/** @jest-environment jsdom */

import { App } from "obsidian";
import SystemSculptPlugin from "../main";
import { LicenseManager } from "../core/license/LicenseManager";
import { PlatformRequestClient } from "../services/PlatformRequestClient";
import { SystemSculptService } from "../services/SystemSculptService";
import { DEFAULT_SETTINGS } from "../types";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const response = new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  // The jsdom test Response has no clone(); managed reads clone error bodies.
  return Object.assign(response, { clone: () => jsonResponse(status, body, headers) });
}

function createPlugin() {
  const plugin = new SystemSculptPlugin(new App(), { id: "systemsculpt", version: "1.0.0" } as any);
  plugin._internal_settings_systemsculpt_plugin = { ...DEFAULT_SETTINGS, licenseKey: "license_old", licenseValid: true };
  const recheckAfterRejection = jest.fn(async () => undefined);
  (plugin as any).licenseManager = { recheckAfterRejection };
  return { plugin, recheckAfterRejection };
}

describe("SystemSculptPlugin license re-check", () => {
  let request: jest.SpiedFunction<PlatformRequestClient["request"]>;

  beforeEach(() => {
    request = jest.spyOn(PlatformRequestClient.prototype, "request");
  });
  afterEach(() => {
    request.mockRestore();
    SystemSculptService.clearInstance();
  });

  it("re-checks the license when a managed request is refused", async () => {
    const { plugin, recheckAfterRejection } = createPlugin();
    request.mockImplementation(async () => jsonResponse(401, { error: "Invalid license key", code: "license_invalid" }));

    await plugin.getManagedCapabilityGraph().transport.request({ path: "/api/plugin/images/models", method: "GET" });

    expect(recheckAfterRejection).toHaveBeenCalledTimes(1);
  });

  it("re-checks the license when managed work finds the key refused", async () => {
    const { plugin, recheckAfterRejection } = createPlugin();
    request.mockImplementation(async () => jsonResponse(403, {
      contract_version: "admission-v1",
      code: "license_rejected",
      reason: "invalid",
      message: "License rejected.",
      request_id: "request-1",
    }));

    await expect(plugin.getManagedCapabilityGraph().admission.checkLicense())
      .resolves.toMatchObject({ outcome: "license_rejected", reason: "invalid" });

    expect(recheckAfterRejection).toHaveBeenCalledTimes(1);
  });

  it("re-checks the license when a credits read is refused", async () => {
    const { plugin, recheckAfterRejection } = createPlugin();
    request.mockImplementation(async () => jsonResponse(401, { error: "Invalid license key", code: "license_invalid" }));

    await expect(plugin.aiService.credits.readBalance({ fresh: true })).rejects.toBeDefined();

    expect(recheckAfterRejection).toHaveBeenCalledTimes(1);
  });

  it("signs out a device whose token a hosted request finds revoked (TRL-507)", async () => {
    const plugin = new SystemSculptPlugin(new App(), { id: "systemsculpt", version: "1.0.0" } as any);
    const deviceToken = `sst_${"0123456789abcdef".repeat(4)}`;
    plugin._internal_settings_systemsculpt_plugin = {
      ...DEFAULT_SETTINGS, licenseKey: deviceToken, licenseValid: true, userEmail: "user@example.com",
    };
    const updateSettings = jest.fn(async (update: unknown) => {
      const patch = typeof update === "function" ? update(plugin.settings) : update;
      Object.assign(plugin.settings, patch);
      return true;
    });
    jest.spyOn(plugin, "getSettingsManager").mockReturnValue({ updateSettings } as any);
    (plugin as any).licenseManager = new LicenseManager(plugin, plugin.app);
    request.mockImplementation(async (input) => String(input.url).endsWith("/api/plugin/license/validate")
      ? jsonResponse(403, {
        contract_version: "admission-v1",
        code: "license_rejected",
        reason: "revoked",
        message: "License rejected.",
        request_id: "request-1",
      }, { "x-systemsculpt-error-code": "device_revoked" })
      : jsonResponse(401, { error: "This device was signed out of SystemSculpt. Sign in again.", code: "device_revoked" }));

    await plugin.getManagedCapabilityGraph().transport.request({ path: "/api/plugin/images/models", method: "GET" });
    for (let tick = 0; tick < 50 && plugin.settings.licenseKey; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));

    expect(request.mock.calls.map(([input]) => input.licenseKey)).toEqual([deviceToken, deviceToken]);
    expect(plugin.settings).toMatchObject({ licenseKey: "", licenseValid: false, userEmail: "", licenseSignOutReason: "device" });
  });

  it("does nothing before the license manager exists", () => {
    const { plugin } = createPlugin();
    (plugin as any).licenseManager = undefined;

    expect(() => plugin.recheckLicenseAfterRejection()).not.toThrow();
  });
});
