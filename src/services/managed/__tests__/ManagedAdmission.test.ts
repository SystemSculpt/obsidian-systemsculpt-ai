import fixture from "../../../../testing/fixtures/managed/managed-capabilities-v2.json";
import { ManagedAdmission } from "../ManagedAdmission";
import { ManagedCapabilityCatalog } from "../ManagedCapabilityCatalog";
import { PlatformRequestTimeoutError } from "../../PlatformRequestClient";

const catalog = ManagedCapabilityCatalog.parse(fixture);

describe("ManagedAdmission", () => {
  let now = 1_000_000;
  const getCatalog = jest.fn();
  const getAdmission = jest.fn();
  const licenseKey = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    now = 1_000_000;
    getCatalog.mockResolvedValue(catalog);
    getAdmission.mockResolvedValue({ outcome: "allowed", diagnostics: { status: 200 } });
    licenseKey.mockReturnValue("license");
  });

  const create = () => new ManagedAdmission({ transport: { getCatalog, getAdmission } as any, licenseKey, now: () => now });

  it.each(["allowed", "license_required", "license_rejected", "temporarily_unavailable", "rate_limited"] as const)(
    "preserves server outcome %s", async (outcome) => {
      getAdmission.mockResolvedValue({ outcome, diagnostics: { status: 200 } });
      expect((await create().acquireLease({ alias: "systemsculpt/chat", requestContract: "chat_turn" })).outcome).toBe(outcome);
    },
  );

  it.each([null, "disclosure-compatibility-metadata"]) (
    "treats disclosure metadata %p as non-authoritative",
    async (disclosureVersion) => {
    const compatible = structuredClone(fixture) as any;
    compatible.disclosure_version = disclosureVersion;
    getCatalog.mockResolvedValue(ManagedCapabilityCatalog.parse(compatible));
    const first = await create().acquireLease({ alias: "systemsculpt/chat", requestContract: "chat_turn" });
    expect(first.outcome).toBe("allowed");

    const unavailable = structuredClone(fixture) as any;
    unavailable.capabilities[0].availability = "unavailable";
    getCatalog.mockResolvedValue(ManagedCapabilityCatalog.parse(unavailable));
    const second = await create().acquireLease({ alias: "systemsculpt/chat" });
    expect(second.outcome).toBe("capability_unavailable");
  });

  it("uses one deterministic cache entry, expiring at the exact boundary", async () => {
    const admission = create();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    now += 299_999;
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getCatalog).toHaveBeenCalledTimes(1);
    now += 1;
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getCatalog).toHaveBeenCalledTimes(2);
  });

  it("invalidates synchronously for license changes", async () => {
    const admission = create();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    licenseKey.mockReturnValue("other");
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getCatalog).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, null, false, "300", {}, [], 0, -1, 1, 299, 301, 1.5, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY])(
    "returns temporarily_unavailable and never caches cache TTL drift %p",
    async (cacheTTL) => {
      const drifted = { ...catalog, cache_ttl_seconds: cacheTTL } as any;
      if (typeof cacheTTL === "undefined") delete drifted.cache_ttl_seconds;
      getCatalog.mockResolvedValue(drifted);
      const admission = create();
      expect((await admission.acquireLease({ alias: "systemsculpt/chat" })).outcome).toBe("temporarily_unavailable");
      expect((await admission.acquireLease({ alias: "systemsculpt/chat" })).outcome).toBe("temporarily_unavailable");
      expect(getCatalog).toHaveBeenCalledTimes(2);
      expect(getAdmission).not.toHaveBeenCalled();
    },
  );

  it("discards a stale pending catalog, refetches once, and never uses the old catalog", async () => {
    let resolveFirst!: (value: typeof catalog) => void;
    let resolveSecond!: (value: typeof catalog) => void;
    getCatalog
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    const stale = structuredClone(catalog);
    stale.capabilities[0] = { ...stale.capabilities[0], availability: "unavailable" };
    const admission = create();
    const pending = admission.acquireLease({ alias: "systemsculpt/chat", requestContract: "chat_turn" });
    licenseKey.mockReturnValue("mutated-during-fetch");
    resolveFirst(stale);
    await Promise.resolve();
    await Promise.resolve();
    expect(getCatalog).toHaveBeenCalledTimes(2);
    resolveSecond(catalog);
    expect((await pending).outcome).toBe("allowed");
    expect(getCatalog).toHaveBeenCalledTimes(2);
  });

  it("returns temporarily_unavailable when snapshots mutate during the one allowed refetch", async () => {
    let resolveFirst!: (value: typeof catalog) => void;
    let resolveSecond!: (value: typeof catalog) => void;
    getCatalog
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    const admission = create();
    const pending = admission.acquireLease({ alias: "systemsculpt/chat", requestContract: "chat_turn" });
    licenseKey.mockReturnValue("first-mutation");
    resolveFirst(catalog);
    await Promise.resolve();
    await Promise.resolve();
    expect(getCatalog).toHaveBeenCalledTimes(2);
    licenseKey.mockReturnValue("second-mutation");
    resolveSecond(catalog);
    expect((await pending).outcome).toBe("temporarily_unavailable");
    expect(getCatalog).toHaveBeenCalledTimes(2);
    expect(getAdmission).not.toHaveBeenCalled();
  });

  it("returns temporarily_unavailable after expiry when config refresh fails", async () => {
    const admission = create();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    now += 300_000;
    getCatalog.mockRejectedValue(new Error("offline"));
    expect((await admission.acquireLease({ alias: "systemsculpt/chat" })).outcome).toBe("temporarily_unavailable");
  });

  it("forwards the caller's signal to the catalog and license requests", async () => {
    const controller = new AbortController();
    await create().acquireLease({ alias: "systemsculpt/chat" }, controller.signal);
    expect(getCatalog).toHaveBeenCalledWith(controller.signal);
    expect(getAdmission).toHaveBeenCalledWith(controller.signal, { epoch: 0 });
  });

  it("rejects with the caller's abort instead of a lease when cancelled mid-request", async () => {
    // Like the platform request client: never settles until its signal aborts.
    const abortable = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    const until = async (mock: jest.Mock) => {
      for (let turn = 0; turn < 50 && mock.mock.calls.length === 0; turn += 1) await Promise.resolve();
      expect(mock).toHaveBeenCalled();
    };
    getAdmission.mockImplementation(abortable);
    const controller = new AbortController();
    const admission = create();

    const lease = admission.acquireLease({ alias: "systemsculpt/chat" }, controller.signal);
    await until(getAdmission);
    controller.abort();
    await expect(lease).rejects.toMatchObject({ name: "AbortError" });

    getCatalog.mockClear();
    getCatalog.mockImplementation(abortable);
    now += 300_000;
    const second = new AbortController();
    const refetch = admission.acquireLease({ alias: "systemsculpt/chat" }, second.signal);
    await until(getCatalog);
    second.abort();
    await expect(refetch).rejects.toMatchObject({ name: "AbortError" });
  });

  it("does not contact the server for an already cancelled caller", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(create().acquireLease({ alias: "systemsculpt/chat" }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(getCatalog).not.toHaveBeenCalled();
    expect(getAdmission).not.toHaveBeenCalled();
  });

  it("maps a request deadline to a retryable temporarily_unavailable lease", async () => {
    getAdmission.mockRejectedValue(new PlatformRequestTimeoutError(30_000));
    expect((await create().acquireLease({ alias: "systemsculpt/chat" })).outcome).toBe("temporarily_unavailable");
  });

  it("reuses an allowed license admission for a minute per license key", async () => {
    const admission = create();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    now += 59_999;
    await admission.acquireLease({ alias: "systemsculpt/transcription" });
    await admission.acquireLease({ alias: "systemsculpt/images" });
    expect(getAdmission).toHaveBeenCalledTimes(1);

    now += 1;
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getAdmission).toHaveBeenCalledTimes(2);

    licenseKey.mockReturnValue("other");
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getAdmission).toHaveBeenCalledTimes(3);
  });

  it.each(["license_required", "license_rejected", "temporarily_unavailable", "rate_limited"] as const)(
    "never caches a %s admission", async (outcome) => {
      getAdmission.mockResolvedValue({ outcome, diagnostics: { status: 200 } });
      const admission = create();
      await admission.acquireLease({ alias: "systemsculpt/chat" });
      await admission.acquireLease({ alias: "systemsculpt/chat" });
      expect(getAdmission).toHaveBeenCalledTimes(2);
    },
  );

  it("drops the cached admission when a managed endpoint answers 401 or 403", async () => {
    let rejected: (() => void) | null = null;
    const admission = new ManagedAdmission({
      transport: {
        getCatalog,
        getAdmission,
        onAuthorizationRejected: (listener: () => void) => {
          rejected = listener;
          return () => undefined;
        },
      } as any,
      licenseKey,
      now: () => now,
    });
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getAdmission).toHaveBeenCalledTimes(1);

    rejected!();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    expect(getAdmission).toHaveBeenCalledTimes(2);
  });

  it("reads fresh for an explicit license check and caches its allowed result", async () => {
    const admission = create();
    await admission.acquireLease({ alias: "systemsculpt/chat" });
    await expect(admission.checkLicense(undefined, { fresh: true })).resolves.toMatchObject({ outcome: "allowed" });
    expect(getAdmission).toHaveBeenCalledTimes(2);
    await admission.checkLicense();
    expect(getAdmission).toHaveBeenCalledTimes(2);
  });

  it("does not cache an allowed admission for a different license selected during the read", async () => {
    let finish!: (value: unknown) => void;
    getAdmission.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const admission = create();
    const pending = admission.checkLicense();
    licenseKey.mockReturnValue("replacement-license");
    finish({ outcome: "allowed", diagnostics: { status: 200 } });
    await pending;

    getAdmission.mockResolvedValue({ outcome: "license_rejected", diagnostics: { status: 403 } });
    await expect(admission.checkLicense()).resolves.toMatchObject({ outcome: "license_rejected" });
    expect(getAdmission).toHaveBeenCalledTimes(2);
  });

  it("does not cache a successful response after its caller was cancelled", async () => {
    let finish!: (value: unknown) => void;
    getAdmission.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const controller = new AbortController();
    const admission = create();
    const pending = admission.checkLicense(controller.signal);
    controller.abort();
    finish({ outcome: "allowed", diagnostics: { status: 200 } });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    await admission.checkLicense();
    expect(getAdmission).toHaveBeenCalledTimes(2);
  });

  it.each([
    { alias: "systemsculpt/unknown" as never },
    { alias: "systemsculpt/chat" as const, requestContract: "embeddings" as const },
  ])("does not admit an unsupported capability or request contract: %p", async (operation) => {
    await expect(create().acquireLease(operation)).resolves.toMatchObject({ outcome: "capability_unavailable" });
  });

  it("does not admit a capability while the server catalog is unavailable", async () => {
    getCatalog.mockResolvedValue({ ...catalog, status: "temporarily_unavailable" });
    await expect(create().acquireLease({ alias: "systemsculpt/chat" }))
      .resolves.toMatchObject({ outcome: "capability_unavailable" });
  });

  it("never refills the cache from a read that was pending when a 401 or 403 invalidated it", async () => {
    let rejected: (() => void) | null = null;
    let finishStale!: (value: unknown) => void;
    getAdmission
      .mockReturnValueOnce(new Promise((resolve) => { finishStale = resolve; }))
      .mockResolvedValue({ outcome: "allowed", diagnostics: { status: 200 } });
    const admission = new ManagedAdmission({
      transport: {
        getCatalog,
        getAdmission,
        onAuthorizationRejected: (listener: () => void) => {
          rejected = listener;
          return () => undefined;
        },
      } as any,
      licenseKey,
      now: () => now,
    });

    const stale = admission.checkLicense();
    expect(getAdmission).toHaveBeenLastCalledWith(undefined, { epoch: 0 });
    rejected!();
    finishStale({ outcome: "allowed", diagnostics: { status: 200 } });
    await expect(stale).resolves.toMatchObject({ outcome: "allowed" });

    await admission.checkLicense();
    expect(getAdmission).toHaveBeenCalledTimes(2);
    // The read after the rejection cannot join the stale in-flight one.
    expect(getAdmission).toHaveBeenLastCalledWith(undefined, { epoch: 1 });
    // A read started after the rejection is trusted again.
    await admission.checkLicense();
    expect(getAdmission).toHaveBeenCalledTimes(2);
  });

  describe("license rejection reports", () => {
    const rejectedKey = { outcome: "license_rejected", reason: "invalid", diagnostics: { status: 403 } };
    const createReporting = (onLicenseRejected: () => void) => new ManagedAdmission({
      transport: { getCatalog, getAdmission } as any, licenseKey, now: () => now, onLicenseRejected,
    });

    it("reports a key refused while managed work checks it", async () => {
      const reported = jest.fn();
      getAdmission.mockResolvedValue(rejectedKey);
      const admission = createReporting(reported);

      await expect(admission.acquireLease({ alias: "systemsculpt/chat" })).resolves.toMatchObject({ outcome: "license_rejected" });
      await expect(admission.checkLicense()).resolves.toMatchObject({ outcome: "license_rejected" });

      expect(reported).toHaveBeenCalledTimes(2);
    });

    it("reports a revoked device token a legacy answer names (TRL-507)", async () => {
      const reported = jest.fn();
      getAdmission.mockResolvedValue({ outcome: "temporarily_unavailable", deviceRejection: "device_revoked", diagnostics: { status: 400 } });

      await createReporting(reported).checkLicense();

      expect(reported).toHaveBeenCalledTimes(1);
    });

    it("leaves an explicit check to apply its own answer", async () => {
      const reported = jest.fn();
      getAdmission.mockResolvedValue(rejectedKey);

      await createReporting(reported).checkLicense(undefined, { fresh: true });

      expect(reported).not.toHaveBeenCalled();
    });

    it.each(["allowed", "license_required", "rate_limited", "temporarily_unavailable"] as const)(
      "does not report %s", async (outcome) => {
        const reported = jest.fn();
        getAdmission.mockResolvedValue({ outcome, diagnostics: { status: 200 } });

        await createReporting(reported).checkLicense();

        expect(reported).not.toHaveBeenCalled();
      },
    );

    it("ignores an answer for a key replaced during the check", async () => {
      const reported = jest.fn();
      let finish!: (value: unknown) => void;
      getAdmission.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      const pending = createReporting(reported).checkLicense();

      licenseKey.mockReturnValue("license_after_sign_in");
      finish(rejectedKey);

      await expect(pending).resolves.toMatchObject({ outcome: "license_rejected" });
      expect(reported).not.toHaveBeenCalled();
    });

    it("returns the answer when the report throws", async () => {
      getAdmission.mockResolvedValue(rejectedKey);

      await expect(createReporting(() => { throw new Error("listener failed"); }).checkLicense())
        .resolves.toMatchObject({ outcome: "license_rejected", reason: "invalid" });
    });
  });
});

