import { API_BASE_URL } from "../../constants/api";
import { LicenseService } from "../LicenseService";
import { PlatformRequestTimeoutError } from "../PlatformRequestClient";
import { ManagedAdmission } from "../managed/ManagedAdmission";
import { HostedTransportAdapter } from "../managed/adapters/HostedTransportAdapter";

const request = jest.fn();
const requestClient = { request } as any;

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function admission(
  code: "allowed" | "license_required" | "license_rejected" | "rate_limited" | "temporarily_unavailable",
  extra: Record<string, unknown> = {},
) {
  return {
    contract_version: "admission-v1",
    code,
    message: "Admission response.",
    request_id: "request-1",
    ...extra,
  };
}

function createPlugin(overrides: Record<string, unknown> = {}) {
  const settings = {
    licenseKey: "license_test",
    licenseValid: false,
    userEmail: "",
    userName: "",
    displayName: "",
    subscriptionStatus: "",
    lastValidated: 0,
    ...overrides,
  };
  const persistedUpdates = jest.fn();
  const updateSettings = jest.fn(async (update: Record<string, unknown> | ((current: typeof settings) => Record<string, unknown>)) => {
    const patch = typeof update === "function" ? update(settings) : update;
    persistedUpdates(patch);
    Object.assign(settings, patch);
  });
  return {
    manifest: { version: "6.0.0" },
    settings,
    getSettingsManager: () => ({ updateSettings }),
    updateSettings,
    persistedUpdates,
  } as any;
}

/** License validation reads through the plugin's managed admission (#386). */
function createLicenseService(plugin: any) {
  const transport = new HostedTransportAdapter({
    baseUrl: new URL(API_BASE_URL).origin,
    pluginVersion: plugin.manifest.version,
    licenseKey: () => plugin.settings.licenseKey,
    requestClient,
  });
  const admission = new ManagedAdmission({ transport, licenseKey: () => plugin.settings.licenseKey });
  return Object.assign(new LicenseService(plugin, () => admission), { sharedAdmission: admission });
}

describe("LicenseService website-owned validation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    request.mockReset();
  });

  it("returns a local rejection without making a request when the key is empty", async () => {
    const plugin = createPlugin({ licenseKey: "", licenseValid: true });
    const service = createLicenseService(plugin);

    await expect(service.validateLicenseDetailed()).resolves.toEqual({
      outcome: "rejected",
      isValid: false,
      reason: "missing",
    });

    expect(request).not.toHaveBeenCalled();
    expect(plugin.persistedUpdates).toHaveBeenCalledWith({ licenseValid: false });
  });

  it.each([undefined, "", " \t "])("does not persist or request an already-inactive empty key (%j)", async (licenseKey) => {
    const plugin = createPlugin({ licenseKey, licenseValid: false });

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "rejected", isValid: false, reason: "missing",
    });
    expect(request).not.toHaveBeenCalled();
    expect(plugin.updateSettings).not.toHaveBeenCalled();
  });

  it.each([
    [200, admission("allowed"), false],
    [403, admission("license_rejected", { reason: "revoked" }), true],
    [403, admission("license_rejected", { reason: "invalid" }), true],
    [200, { status: "success", data: { email: "old@example.com", user_name: "Old account", subscription_status: "active" } }, false],
  ])("does not apply an old account's validation after the key changes (%s, %j)", async (status, payload, currentValidity) => {
    const plugin = createPlugin({ licenseValid: !currentValidity });
    let finish!: (response: Response) => void;
    request.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const validation = createLicenseService(plugin).validateLicenseDetailed();

    plugin.settings.licenseKey = "replacement_account";
    plugin.settings.licenseValid = currentValidity;
    finish(jsonResponse(status as number, payload));

    await expect(validation).resolves.toEqual({ outcome: "unavailable", isValid: currentValidity });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
    expect(plugin.settings.userEmail).toBe("");
  });

  it.each([
    [200, admission("allowed")],
    [403, admission("license_rejected", { reason: "revoked" })],
    [403, admission("license_rejected", { reason: "invalid" })],
    [200, { status: "success", data: { email: "old@example.com", user_name: "Old account", subscription_status: "active" } }],
  ])("checks the account inside a queued settings update for HTTP %s", async (status, payload) => {
    const plugin = createPlugin();
    request.mockResolvedValue(jsonResponse(status as number, payload));
    let finishUpdate!: () => void;
    let notifyQueued!: () => void;
    const queued = new Promise<void>((resolve) => { notifyQueued = resolve; });
    plugin.updateSettings.mockImplementation((update: Record<string, unknown> | ((current: unknown) => Record<string, unknown>)) => new Promise<void>((resolve) => {
      finishUpdate = () => {
        const patch = typeof update === "function" ? update(plugin.settings) : update;
        Object.assign(plugin.settings, patch);
        resolve();
      };
      notifyQueued();
    }));
    const validation = createLicenseService(plugin).validateLicenseDetailed();
    await queued;
    plugin.settings.licenseKey = "replacement_account";
    finishUpdate();

    await expect(validation).resolves.toEqual({ outcome: "unavailable", isValid: false });
    expect(plugin.settings.licenseValid).toBe(false);
    expect(plugin.settings.lastValidated).toBe(0);
    expect(plugin.settings.licenseKey).toBe("replacement_account");
  });

  it("uses the plugin's shared admission graph by default", async () => {
    const plugin = createPlugin();
    const checkLicense = jest.fn().mockResolvedValue({ outcome: "allowed" });
    plugin.getManagedCapabilityGraph = () => ({ admission: { checkLicense } });
    await expect(new LicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({ outcome: "valid", isValid: true });
    expect(checkLicense).toHaveBeenCalledWith(undefined, { fresh: true });
    expect(plugin.settings.licenseValid).toBe(true);
  });

  it("does not invalidate a new key queued ahead of an empty-key update", async () => {
    const plugin = createPlugin({ licenseKey: "", licenseValid: true });
    plugin.updateSettings.mockImplementation(async (update: (current: unknown) => Record<string, unknown>) => {
      plugin.settings.licenseKey = "replacement-key";
      Object.assign(plugin.settings, update(plugin.settings));
    });
    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({ outcome: "unavailable", isValid: true });
    expect(plugin.settings.licenseValid).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not let an older allowed check overwrite a newer rejection of the same key", async () => {
    const plugin = createPlugin();
    let finishOld!: (value: unknown) => void;
    const checkLicense = jest.fn()
      .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValueOnce({ outcome: "license_rejected", reason: "revoked" });
    const service = new LicenseService(plugin, () => ({ checkLicense }));
    const older = service.validateLicenseDetailed();
    await expect(service.validateLicenseDetailed()).resolves.toEqual({ outcome: "rejected", isValid: false, reason: "revoked" });
    finishOld({ outcome: "allowed" });
    await expect(older).resolves.toEqual({ outcome: "unavailable", isValid: false });
    expect(plugin.settings.licenseValid).toBe(false);
    expect(plugin.settings.lastValidated).toBe(0);
  });

  it("negotiates admission-v1 through the website API", async () => {
    const plugin = createPlugin();
    request.mockResolvedValue(jsonResponse(200, admission("allowed")));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "valid",
      isValid: true,
    });

    // The request client applies no-store and the license header itself.
    const requestInput = request.mock.calls[0][0];
    expect(requestInput).toMatchObject({
      url: `${API_BASE_URL}/license/validate`,
      method: "GET",
      licenseKey: "license_test",
      headers: {
        "x-plugin-version": "6.0.0",
        "x-systemsculpt-admission-contract": "admission-v1",
      },
    });

    expect(plugin.persistedUpdates).toHaveBeenCalledWith({
      licenseValid: true,
      subscriptionStatus: "active",
      lastValidated: expect.any(Number),
    });
  });

  it("accepts the established legacy success envelope without trusting arbitrary 200 JSON", async () => {
    const plugin = createPlugin();
    request.mockResolvedValue(jsonResponse(200, {
      status: "success",
      data: {
        email: "user@example.com",
        user_name: "User",
        subscription_status: "active",
      },
    }));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "valid",
      isValid: true,
    });
    expect(plugin.persistedUpdates).toHaveBeenCalledWith({
      licenseValid: true,
      userEmail: "user@example.com",
      userName: "User",
      displayName: "User",
      subscriptionStatus: "active",
      lastValidated: expect.any(Number),
    });
  });

  it.each(["expired", "revoked"] as const)(
    "keeps a license_rejected/%s key, which renewing or fixing payment makes work again",
    async (reason) => {
      const plugin = createPlugin({ licenseValid: true, userEmail: "user@example.com" });
      request.mockResolvedValue(jsonResponse(
        403,
        admission("license_rejected", { reason }),
      ));

      await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
        outcome: "rejected",
        isValid: false,
        reason,
      });
      expect(plugin.persistedUpdates.mock.calls).toEqual([[{ licenseValid: false }]]);
      expect(plugin.settings).toMatchObject({ licenseKey: "license_test", userEmail: "user@example.com" });
    },
  );

  it("signs out a key the server no longer knows, such as one replaced from the dashboard", async () => {
    const plugin = createPlugin({
      licenseValid: true,
      userEmail: "user@example.com",
      userName: "User",
      displayName: "User",
      subscriptionStatus: "active",
      lastValidated: 1,
    });
    request.mockResolvedValue(jsonResponse(403, admission("license_rejected", { reason: "invalid" })));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "rejected",
      isValid: false,
      reason: "invalid",
      signedOut: true,
    });
    expect(plugin.persistedUpdates.mock.calls).toEqual([[{
      licenseKey: "",
      licenseValid: false,
      userEmail: "",
      userName: "",
      displayName: "",
      subscriptionStatus: "",
      lastValidated: 0,
      licenseSignOutReason: "invalid",
    }]]);
  });

  it("only reports an unknown key the user just entered, so the caller can restore the saved one", async () => {
    const plugin = createPlugin({ licenseValid: false, userEmail: "user@example.com" });
    request.mockResolvedValue(jsonResponse(403, admission("license_rejected", { reason: "invalid" })));

    await expect(createLicenseService(plugin).validateLicenseDetailed({ enteredKey: true })).resolves.toEqual({
      outcome: "rejected",
      isValid: false,
      reason: "invalid",
    });
    expect(plugin.persistedUpdates.mock.calls).toEqual([[{ licenseValid: false }]]);
    expect(plugin.settings).toMatchObject({ licenseKey: "license_test", userEmail: "user@example.com" });
  });

  it("signs out an unknown key when a refused request asks", async () => {
    const plugin = createPlugin({ licenseValid: true, userEmail: "user@example.com" });
    request.mockResolvedValue(jsonResponse(403, admission("license_rejected", { reason: "invalid" })));

    await expect(createLicenseService(plugin).validateLicenseDetailed({ afterRefusal: true })).resolves.toEqual({
      outcome: "rejected",
      isValid: false,
      reason: "invalid",
      signedOut: true,
    });
    expect(plugin.settings).toMatchObject({ licenseKey: "", userEmail: "", licenseSignOutReason: "invalid" });
  });

  it.each(["expired", "revoked"] as const)(
    "leaves a license_rejected/%s key as it was when a refused request asks",
    async (reason) => {
      const plugin = createPlugin({ licenseValid: true, userEmail: "user@example.com" });
      request.mockResolvedValue(jsonResponse(403, admission("license_rejected", { reason })));

      await expect(createLicenseService(plugin).validateLicenseDetailed({ afterRefusal: true })).resolves.toEqual({
        outcome: "rejected",
        isValid: false,
        reason,
      });
      expect(plugin.updateSettings).not.toHaveBeenCalled();
      expect(plugin.settings).toMatchObject({ licenseKey: "license_test", licenseValid: true, userEmail: "user@example.com" });
    },
  );

  it("validates and uses the new key after signing in again", async () => {
    const plugin = createPlugin({ licenseValid: true });
    const service = createLicenseService(plugin);
    request.mockResolvedValueOnce(jsonResponse(403, admission("license_rejected", { reason: "invalid" })));
    await service.validateLicenseDetailed();
    expect(plugin.settings.licenseKey).toBe("");

    // Signing in stores the account's current key (AccountConnectService).
    await plugin.updateSettings({ licenseKey: "license_new", userEmail: "user@example.com" });
    request.mockResolvedValueOnce(jsonResponse(200, admission("allowed")));

    await expect(service.validateLicenseDetailed()).resolves.toEqual({ outcome: "valid", isValid: true });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toMatchObject({ licenseKey: "license_new" });
    expect(plugin.settings).toMatchObject({ licenseKey: "license_new", licenseValid: true });
  });

  it.each([
    [401, admission("license_required")],
    [401, { error: "License key required", code: "missing_license" }],
    [401, { error: "Invalid license key", code: "license_invalid" }],
    [403, { error: "Access denied", code: "access_denied" }],
    [429, { error: "Too many requests", code: "auth_rate_limited" }],
    [429, { error: "Daily limit reached", code: "probe_key_capped" }],
    [429, { error: "Daily limit reached", code: "probe_key_cost_capped" }],
    [429, admission("rate_limited")],
    [503, { error: "Authentication unavailable", code: "auth_unavailable" }],
    [503, admission("temporarily_unavailable", { retryable: true, grace_eligible: true })],
    [500, { error: "Internal error" }],
    [502, "<html>Bad gateway</html>"],
  ])("keeps a working key for HTTP %s %j", async (status, payload) => {
    const plugin = createPlugin({ licenseValid: true, userEmail: "user@example.com" });
    request.mockResolvedValue(typeof payload === "string"
      ? new Response(payload, { status, headers: { "content-type": "text/html" } })
      : jsonResponse(status, payload));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "unavailable",
      isValid: true,
    });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
    expect(plugin.settings).toMatchObject({ licenseKey: "license_test", licenseValid: true, userEmail: "user@example.com" });
  });

  it.each([
    ["a network failure", new Error("offline")],
    ["a timeout", new PlatformRequestTimeoutError(30_000)],
  ])("keeps a working key after %s", async (_label, error) => {
    const plugin = createPlugin({ licenseValid: true });
    request.mockRejectedValue(error);

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "unavailable",
      isValid: true,
    });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
    expect(plugin.settings.licenseKey).toBe("license_test");
  });

  it.each([400, 401, 403, 404])(
    "does not reinterpret raw HTTP %s as an invalid license",
    async (status) => {
      const plugin = createPlugin({ licenseValid: true });
      request.mockResolvedValue(jsonResponse(status, { error: "rejected" }));

      await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
        outcome: "unavailable",
        isValid: true,
      });
      expect(plugin.updateSettings).not.toHaveBeenCalledWith({ licenseValid: false });
    },
  );

  it.each([429, 500, 503])(
    "preserves last-known-good validity for transient HTTP %s",
    async (status) => {
      const plugin = createPlugin({ licenseValid: true });
      request.mockResolvedValue(jsonResponse(status, { error: "transient" }));

      await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toMatchObject({
        isValid: true,
      });
      expect(plugin.updateSettings).not.toHaveBeenCalledWith({ licenseValid: false });
    },
  );

  it("reports a transport failure as unavailable on first activation", async () => {
    const plugin = createPlugin({ licenseValid: false });
    request.mockRejectedValue(new Error("offline"));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "unavailable",
      isValid: false,
    });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
  });

  it("keeps cached validity when the check times out", async () => {
    const plugin = createPlugin({ licenseValid: true });
    request.mockRejectedValue(new PlatformRequestTimeoutError(30_000));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "unavailable",
      isValid: true,
    });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
  });

  it("cancels the validation request with the caller's signal", async () => {
    const plugin = createPlugin({ licenseValid: true });
    const controller = new AbortController();
    request.mockImplementation((input: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      input.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));

    const validation = createLicenseService(plugin).validateLicenseDetailed({ signal: controller.signal });
    await Promise.resolve();
    controller.abort();

    await expect(validation).resolves.toEqual({ outcome: "unavailable", isValid: true });
    expect(request.mock.calls[0][0].signal.aborted).toBe(true);
    expect(plugin.updateSettings).not.toHaveBeenCalled();
  });

  it("shares one admission read and cache with managed operations", async () => {
    const plugin = createPlugin();
    request.mockImplementation(async () => jsonResponse(200, admission("allowed")));
    const service = createLicenseService(plugin);

    const [validated, leased] = await Promise.all([
      service.validateLicenseDetailed(),
      service.sharedAdmission.checkLicense(),
    ]);
    expect(validated).toEqual({ outcome: "valid", isValid: true });
    expect(leased.outcome).toBe("allowed");
    expect(request).toHaveBeenCalledTimes(1);

    await service.sharedAdmission.checkLicense();
    expect(request).toHaveBeenCalledTimes(1);

    // Explicit validation always asks the server again.
    await service.validateLicenseDetailed();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    [200, admission("allowed", { token: "forbidden" })],
    [200, { code: "allowed" }],
    [200, null],
    [403, admission("license_rejected")],
    [401, admission("allowed")],
  ])("treats malformed or contradictory admission response %s as unavailable", async (status, json) => {
    const plugin = createPlugin({ licenseValid: true });
    request.mockResolvedValue(jsonResponse(status as number, json));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "unavailable",
      isValid: true,
    });
    expect(plugin.updateSettings).not.toHaveBeenCalledWith({ licenseValid: false });
  });
});

describe("LicenseService device tokens (TRL-507)", () => {
  const deviceToken = `sst_${"0123456789abcdef".repeat(4)}`;
  const signedInDevice = {
    licenseKey: deviceToken,
    licenseValid: true,
    userEmail: "user@example.com",
    userName: "User",
    displayName: "User",
    subscriptionStatus: "active",
    lastValidated: 1,
  };
  const deviceSignedOut = {
    licenseKey: "",
    licenseValid: false,
    userEmail: "",
    userName: "",
    displayName: "",
    subscriptionStatus: "",
    lastValidated: 0,
    licenseSignOutReason: "device",
  };

  function answer(status: number, payload: unknown, errorCode?: string): Response {
    return new Response(JSON.stringify(payload), {
      status,
      headers: {
        "content-type": "application/json",
        ...(errorCode ? { "x-systemsculpt-error-code": errorCode } : {}),
      },
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    request.mockReset();
  });

  it("sends the stored device token as the license key", async () => {
    const plugin = createPlugin(signedInDevice);
    request.mockResolvedValue(answer(200, admission("allowed")));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({ outcome: "valid", isValid: true });
    expect(request.mock.calls[0][0]).toMatchObject({
      url: `${new URL(API_BASE_URL).origin}/api/plugin/license/validate`,
      licenseKey: deviceToken,
    });
  });

  it.each([
    ["an admission-v1 revoked device", 403, admission("license_rejected", { reason: "revoked" }), "device_revoked", "revoked"],
    ["an admission-v1 unknown device", 403, admission("license_rejected", { reason: "invalid" }), "device_invalid", "invalid"],
    ["a legacy 400 revoked device", 400, { error: "Invalid license key" }, "device_revoked", "invalid"],
    ["a legacy 404 unknown device", 404, { error: "License not found" }, "device_invalid", "invalid"],
  ])("discards the token and signs out for %s", async (_case, status, payload, errorCode, reason) => {
    const plugin = createPlugin(signedInDevice);
    request.mockResolvedValue(answer(status as number, payload, errorCode as string));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({
      outcome: "rejected", isValid: false, reason, signedOut: true,
    });
    expect(plugin.persistedUpdates.mock.calls).toEqual([[deviceSignedOut]]);
  });

  it("signs out a revoked device when a refused request asks", async () => {
    const plugin = createPlugin(signedInDevice);
    request.mockResolvedValue(answer(403, admission("license_rejected", { reason: "revoked" }), "device_revoked"));

    await expect(createLicenseService(plugin).validateLicenseDetailed({ afterRefusal: true })).resolves.toEqual({
      outcome: "rejected", isValid: false, reason: "revoked", signedOut: true,
    });
    expect(plugin.settings).toMatchObject(deviceSignedOut);
  });

  it.each(["expired", "revoked"] as const)("keeps the token when the plan is %s", async (reason) => {
    const plugin = createPlugin(signedInDevice);
    const service = createLicenseService(plugin);
    request.mockResolvedValue(answer(403, admission("license_rejected", { reason })));

    await expect(service.validateLicenseDetailed({ afterRefusal: true })).resolves.toEqual({ outcome: "rejected", isValid: false, reason });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
    await expect(service.validateLicenseDetailed()).resolves.toEqual({ outcome: "rejected", isValid: false, reason });
    expect(plugin.persistedUpdates.mock.calls).toEqual([[{ licenseValid: false }]]);
    expect(plugin.settings).toMatchObject({ licenseKey: deviceToken, userEmail: "user@example.com" });
    expect(plugin.settings).not.toHaveProperty("licenseSignOutReason");
  });

  it("only reports a revoked device token the user just entered", async () => {
    const plugin = createPlugin(signedInDevice);
    request.mockResolvedValue(answer(403, admission("license_rejected", { reason: "revoked" }), "device_revoked"));

    await expect(createLicenseService(plugin).validateLicenseDetailed({ enteredKey: true })).resolves.toEqual({
      outcome: "rejected", isValid: false, reason: "revoked",
    });
    expect(plugin.persistedUpdates.mock.calls).toEqual([[{ licenseValid: false }]]);
    expect(plugin.settings).toMatchObject({ licenseKey: deviceToken, userEmail: "user@example.com" });
  });

  it.each([
    [429, admission("rate_limited")],
    [503, admission("temporarily_unavailable", { retryable: true, grace_eligible: true })],
    [500, { error: "internal" }],
  ])("ignores the device header on an answer that is not a refusal (%s)", async (status, payload) => {
    const plugin = createPlugin(signedInDevice);
    request.mockResolvedValue(answer(status, payload, "device_revoked"));

    await expect(createLicenseService(plugin).validateLicenseDetailed()).resolves.toEqual({ outcome: "unavailable", isValid: true });
    expect(plugin.updateSettings).not.toHaveBeenCalled();
  });
});
