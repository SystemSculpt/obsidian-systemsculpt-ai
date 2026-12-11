import { API_BASE_URL, SYSTEMSCULPT_API_HEADERS } from "../constants/api";
import SystemSculptPlugin from "../main";
import { PLATFORM_REQUEST_TIMEOUT_MS, PlatformRequestClient } from "./PlatformRequestClient";
import { openExternalUrl } from "../utils/externalUrl";
import { bytesToBase64 } from "../utils/base64";
import { sha256HexFromBytes } from "../utils/sha256";
import { isStarterBalance } from "../utils/licenseUtils";
import { requireApiVersion } from "obsidian";
import { withExperimentArm, type CopyExperimentArm } from "./CopyExperiments";
import { deriveConnectUserCode, formatConnectUserCode } from "./connectUserCode";
import { currentConnectDevice, readConnectDevice, type ConnectDevice } from "./connectDevice";

export type AccountConnectMode = "sign-in" | "sign-up";

type SignInAnswer = Readonly<{ status: number; payload: unknown }>;

type PendingConnectRequest = {
  readonly state: string;
  readonly verifier: string;
  readonly mode: AccountConnectMode;
  readonly createdAt: number;
  readonly device: ConnectDevice;
  readonly arm?: CopyExperimentArm;
  readonly controller: AbortController;
  readonly unsettled: Set<Promise<SignInAnswer | null>>;
  unanswered: boolean;
};

type ExchangeAccount = Readonly<{ email: string | null; name: string | null }>;
type ExchangeSuccess =
  | Readonly<{ status: "ok"; licenseKey: string; account: ExchangeAccount }>
  | Readonly<{ status: "no_license"; account: ExchangeAccount; deviceToken?: string }>;

export type ConnectErrorReason =
  | "expired"
  | "state-mismatch"
  | "missing-code"
  | "network"
  | "invalid-code"
  | "rate-limited"
  | "unavailable"
  | "unconfirmed"
  | "device-revoked";

export type ConnectOutcome =
  | Readonly<{
    kind: "signed-in";
    name: string | null;
    email: string | null;
    licenseValid: boolean;
    starterCredits?: number;
  }>
  | Readonly<{ kind: "no-license"; name: string | null; email: string | null }>
  | Readonly<{ kind: "error"; reason: ConnectErrorReason }>;

const CONNECT_CREDITS_WAIT_MS = 3_000;

const PENDING_CONNECT_TTL_MS = 10 * 60_000;
const PENDING_CONNECT_STORAGE_KEY = "systemsculpt-ai:pending-account-connect-v1";
const PKCE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const CONNECT_POLL_INTERVAL_MS = 3_500;

const CONNECT_BACKGROUND_POLL_INTERVAL_MS = 30_000;

const CONNECT_POLL_TIMEOUT_MS = 15_000;

const CONNECT_EXCHANGE_TIMEOUT_MS = PLATFORM_REQUEST_TIMEOUT_MS;

const CONNECT_LATE_ANSWER_GRACE_MS = 15_000;

function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export class AccountConnectService {
  private readonly requestClient: Pick<PlatformRequestClient, "request">;
  private readonly openUrl: (url: string, ownerWindow?: Window) => Promise<boolean>;
  private pending: PendingConnectRequest | null = null;
  private pollTimer: number | null = null;
  private detachReturnPoll: (() => void) | null = null;
  private backgroundPolling = false;
  private pollSlot: Promise<void> | null = null;
  private completion: Readonly<{ state: string; outcome: Promise<ConnectOutcome> }> | null = null;
  private exchangeInProgress = false;
  private outcomeHandler: ((outcome: ConnectOutcome) => void) | null = null;
  private presentedOutcome: ConnectOutcome | null = null;
  private cancelled: PendingConnectRequest | null = null;

  constructor(
    private readonly plugin: SystemSculptPlugin,
    requestClient: Pick<PlatformRequestClient, "request"> = new PlatformRequestClient(),
    openUrl: (url: string, ownerWindow?: Window) => Promise<boolean> = openExternalUrl,
  ) {
    this.requestClient = requestClient;
    this.openUrl = openUrl;
    this.plugin.register(() => this.endPending(false));
    this.restorePending();
  }

  public static hasStoredPendingRequest(app: SystemSculptPlugin["app"]): boolean {
    try {
      return requireApiVersion("1.8.7") && app.loadLocalStorage?.(PENDING_CONNECT_STORAGE_KEY) != null;
    } catch {
      return false;
    }
  }

  public hasPendingRequest(): boolean {
    return this.activePending() !== null;
  }

  public cancelPending(): void {
    this.cancelled = this.pending;
    this.endPending();
    this.completion = null;
  }

  public pollInBackground(): void {
    if (!this.activePending()) return;
    this.backgroundPolling = true;
    if (!this.exchangeInProgress) this.startPolling();
    if (this.detachReturnPoll || typeof window === "undefined") return;
    const pollOnReturn = (): void => {
      if (typeof document !== "undefined" && document.hidden) return;
      void this.pollOnce();
    };
    window.addEventListener("focus", pollOnReturn);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", pollOnReturn);
    this.detachReturnPoll = () => {
      window.removeEventListener("focus", pollOnReturn);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", pollOnReturn);
    };
  }

  public setOutcomeHandler(handler: ((outcome: ConnectOutcome) => void) | null): void {
    this.outcomeHandler = handler;
  }

  private present(outcome: ConnectOutcome, signIn?: PendingConnectRequest): ConnectOutcome {
    if (outcome === this.presentedOutcome || (signIn && signIn === this.cancelled)) return outcome;
    this.presentedOutcome = outcome;
    this.outcomeHandler?.(outcome);
    return outcome;
  }

  public async begin(mode: AccountConnectMode, ownerWindow?: Window, arm?: CopyExperimentArm): Promise<boolean> {
    const state = base64UrlEncode(this.randomBytes());
    const verifier = base64UrlEncode(this.randomBytes());
    this.endPending();
    this.completion = null;
    this.backgroundPolling = false;
    this.pending = {
      state,
      verifier,
      mode,
      createdAt: Date.now(),
      device: currentConnectDevice(),
      ...(arm ? { arm } : {}),
      controller: new AbortController(),
      unsettled: new Set(),
      unanswered: false,
    };
    this.savePending();
    this.startPolling();

    const opened = await this.openUrl(await this.connectUrl(this.pending), ownerWindow);
    this.refreshSettingsTab();
    return opened;
  }

  public async reopen(ownerWindow?: Window): Promise<boolean> {
    const pending = this.activePending();
    if (!pending) return false;
    return this.openUrl(await this.connectUrl(pending), ownerWindow);
  }

  public async pendingUserCode(): Promise<string | null> {
    const pending = this.activePending();
    if (!pending) return null;
    return formatConnectUserCode(await deriveConnectUserCode(await this.challengeFor(pending.verifier)));
  }

  private async challengeFor(verifier: string): Promise<string> {
    const hash = await sha256HexFromBytes(new TextEncoder().encode(verifier));
    const digest = Uint8Array.from({ length: hash.length / 2 }, (_, index) =>
      Number.parseInt(hash.slice(index * 2, index * 2 + 2), 16));
    return base64UrlEncode(digest);
  }

  private async connectUrl(pending: PendingConnectRequest): Promise<string> {
    const challenge = await this.challengeFor(pending.verifier);
    const origin = new URL(API_BASE_URL).origin;
    const path = pending.mode === "sign-up" ? "/sign-up" : "/sign-in";
    const redirect = `/plugin/connect?state=${pending.state}&challenge=${challenge}&uc=1`;
    const url = `${origin}${path}?redirect_url=${encodeURIComponent(redirect)}`;
    if (!pending.arm) return url;
    return withExperimentArm(`${url}&utm_source=obsidian-plugin&utm_medium=modal`, pending.arm);
  }

  private startPolling(): void {
    this.stopPolling();
    if (!this.backgroundPolling) this.stopReturnPoll();
    if (typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      void this.pollOnce();
    }, this.backgroundPolling ? CONNECT_BACKGROUND_POLL_INTERVAL_MS : CONNECT_POLL_INTERVAL_MS);
    this.pollTimer = timer;
    this.plugin.registerInterval(timer);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private stopReturnPoll(): void {
    this.detachReturnPoll?.();
    this.detachReturnPoll = null;
  }

  private endPending(clearStored = true): void {
    const pending = this.pending;
    this.pending = null;
    this.pollSlot = null;
    this.stopPolling();
    this.stopReturnPoll();
    pending?.controller.abort();
    if (clearStored) this.clearStoredPending();
  }

  private savePending(): void {
    if (!this.pending) return;
    const { state, verifier, mode, createdAt, device } = this.pending;
    try {
      if (requireApiVersion("1.8.7")) {
        this.plugin.app?.saveLocalStorage?.(PENDING_CONNECT_STORAGE_KEY, { state, verifier, mode, createdAt, device });
      }
    } catch {
      // empty
    }
  }

  private clearStoredPending(): void {
    try {
      if (requireApiVersion("1.8.7")) this.plugin.app?.saveLocalStorage?.(PENDING_CONNECT_STORAGE_KEY, null);
    } catch {
      // empty
    }
  }

  private restorePending(): void {
    let stored: unknown;
    try {
      if (requireApiVersion("1.8.7")) stored = this.plugin.app?.loadLocalStorage?.(PENDING_CONNECT_STORAGE_KEY);
    } catch {
      return;
    }
    if (stored == null) return;
    const value = stored as Partial<Pick<PendingConnectRequest, "state" | "verifier" | "mode" | "createdAt">> & { device?: unknown };
    if (typeof value !== "object"
      || typeof value.state !== "string" || !PKCE_TOKEN.test(value.state)
      || typeof value.verifier !== "string" || !PKCE_TOKEN.test(value.verifier)
      || (value.mode !== "sign-in" && value.mode !== "sign-up")
      || typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)
      || value.createdAt > Date.now() || Date.now() - value.createdAt >= PENDING_CONNECT_TTL_MS) {
      this.clearStoredPending();
      return;
    }
    this.pending = {
      state: value.state,
      verifier: value.verifier,
      mode: value.mode,
      createdAt: value.createdAt,
      device: readConnectDevice(value.device) ?? currentConnectDevice(),
      controller: new AbortController(),
      unsettled: new Set(),
      unanswered: true,
    };
    this.pollInBackground();
  }

  private async pollOnce(): Promise<void> {
    const pending = this.activePending();
    if (!pending) {
      this.stopPolling();
      return;
    }
    if (this.pollSlot || this.exchangeInProgress) return;
    const answer = this.send(pending, "/auth/poll", { verifier: pending.verifier, device: pending.device });
    const slot = this.waitFor(answer, CONNECT_POLL_TIMEOUT_MS).then(() => undefined);
    this.pollSlot = slot;
    await slot;
    if (this.pollSlot === slot) this.pollSlot = null;
  }

  private send(
    pending: PendingConnectRequest,
    path: "/auth/poll" | "/auth/exchange",
    body: Readonly<Record<string, unknown>>,
  ): Promise<SignInAnswer | null> {
    const answer = (async (): Promise<SignInAnswer | null> => {
      let received: SignInAnswer;
      try {
        const response = await this.requestClient.request({
          url: `${API_BASE_URL}${path}`,
          method: "POST",
          headers: { ...SYSTEMSCULPT_API_HEADERS.DEFAULT },
          body,
          signal: pending.controller.signal,
          timeoutMs: null,
        });
        received = { status: response.status, payload: await this.readJson(response) };
      } catch {
        pending.unanswered = true;
        return null;
      }
      if (received.status >= 500) pending.unanswered = true;
      if (received.status === 401 && this.readError(received.payload) === "device_revoked") {
        this.deviceRevoked(pending);
        return received;
      }
      await this.acceptSuccess(pending, received).catch(() => undefined);
      return received;
    })();
    pending.unsettled.add(answer);
    void answer.then(() => pending.unsettled.delete(answer));
    return answer;
  }

  private async acceptSuccess(pending: PendingConnectRequest, answer: SignInAnswer): Promise<void> {
    if (answer.status !== 200) return;
    const success = this.readExchangeSuccess(answer.payload);
    if (!success || this.pending !== pending) return;
    const outcome = await this.complete(pending.state, success);
    if (!this.exchangeInProgress) this.present(outcome);
  }

  private deviceRevoked(pending: PendingConnectRequest): void {
    if (this.pending !== pending) return;
    const outcome: ConnectOutcome = { kind: "error", reason: "device-revoked" };
    this.endPending();
    this.completion = { state: pending.state, outcome: Promise.resolve(outcome) };
    if (!this.exchangeInProgress) this.present(outcome, pending);
  }

  private waitFor<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(null), ms);
      void promise.then((value) => {
        window.clearTimeout(timer);
        resolve(value);
      });
    });
  }

  public async handleProtocolCallback(params: Record<string, string>): Promise<ConnectOutcome> {
    const pending = this.activePending();
    if (!pending) {
      if (this.completion && this.completion.state === params.state) {
        return this.present(await this.completion.outcome);
      }
      const expired: ConnectOutcome = { kind: "error", reason: "expired" };
      return this.completion ? expired : this.present(expired);
    }
    if ((params.state || "") !== pending.state) {
      return this.present({ kind: "error", reason: "state-mismatch" });
    }
    return this.present(await this.exchange((params.code || "").trim(), pending), pending);
  }

  public async submitManualCode(code: string): Promise<ConnectOutcome> {
    const pending = this.activePending();
    if (!pending) {
      return this.present({ kind: "error", reason: "expired" });
    }
    return this.present(await this.exchange(code.trim(), pending), pending);
  }

  private async exchange(code: string, pending: PendingConnectRequest): Promise<ConnectOutcome> {
    if (!code) {
      return { kind: "error", reason: "missing-code" };
    }

    this.exchangeInProgress = true;
    try {
      this.stopPolling();
      if (this.pollSlot) await this.pollSlot;
      if (this.pending !== pending) return await this.adoptCompletion();

      const request = this.send(pending, "/auth/exchange", { code, verifier: pending.verifier, device: pending.device });
      const answer = await this.waitFor(request, CONNECT_EXCHANGE_TIMEOUT_MS);
      if (this.pending !== pending) return await this.adoptCompletion();
      if (!answer) {
        this.startPolling();
        return { kind: "error", reason: "network" };
      }
      if (answer.status === 401) {
        return await this.codeRejected(pending, request);
      }
      this.startPolling();
      return { kind: "error", reason: answer.status === 429 ? "rate-limited" : "unavailable" };
    } finally {
      this.exchangeInProgress = false;
    }
  }

  private async codeRejected(
    pending: PendingConnectRequest,
    exchange: Promise<SignInAnswer | null>,
  ): Promise<ConnectOutcome> {
    const inFlight = [...pending.unsettled].filter((request) => request !== exchange);
    if (!pending.unanswered && inFlight.length === 0) {
      this.endPending();
      return { kind: "error", reason: "invalid-code" };
    }
    if (inFlight.length > 0) {
      await this.waitFor(Promise.all(inFlight), CONNECT_LATE_ANSWER_GRACE_MS);
    }
    if (this.pending !== pending) return this.adoptCompletion();
    this.startPolling();
    return { kind: "error", reason: "unconfirmed" };
  }

  private adoptCompletion(): Promise<ConnectOutcome> {
    return this.completion?.outcome ?? Promise.resolve({ kind: "error", reason: "expired" });
  }

  private complete(state: string, success: ExchangeSuccess): Promise<ConnectOutcome> {
    this.endPending();
    const outcome = (success.status === "ok"
      ? this.completeSignIn(success.licenseKey, success.account)
      : this.completeWithoutLicense(success.account, success.deviceToken))
      .catch((): ConnectOutcome => ({ kind: "error", reason: "unavailable" }));
    this.completion = { state, outcome };
    return outcome;
  }

  private async completeSignIn(licenseKey: string, account: ExchangeAccount): Promise<ConnectOutcome> {
    const saved = await this.plugin.getSettingsManager().updateSettings({
      licenseKey,
      userEmail: account.email ?? "",
      userName: account.name ?? account.email ?? "",
      displayName: account.name ?? account.email ?? "",
    });
    if (!saved) return { kind: "error", reason: "unavailable" };
    await this.plugin.getLicenseManager().validateLicenseKeyDetailed();
    this.refreshSettingsTab();
    const licenseValid = this.plugin.settings.licenseValid === true;
    const starterCredits = licenseValid ? await this.readStarterCredits() : null;
    return {
      kind: "signed-in",
      name: account.name,
      email: account.email,
      licenseValid,
      ...(starterCredits ? { starterCredits } : {}),
    };
  }

  private async readStarterCredits(): Promise<number | null> {
    try {
      const balance = await this.waitFor(
        this.plugin.aiService.credits.readBalance({ fresh: true }).catch(() => null),
        CONNECT_CREDITS_WAIT_MS,
      );
      if (!balance || !isStarterBalance(balance)) return null;
      const credits = Math.floor(balance.availableUnreserved ?? balance.totalRemaining);
      return Number.isFinite(credits) && credits > 0 ? credits : null;
    } catch {
      return null;
    }
  }

  private async completeWithoutLicense(account: ExchangeAccount, deviceToken = ""): Promise<ConnectOutcome> {
    const saved = await this.plugin.getSettingsManager().updateSettings({
      licenseKey: deviceToken,
      licenseValid: false,
      userEmail: account.email ?? "",
      userName: account.name ?? account.email ?? "",
      displayName: account.name ?? account.email ?? "",
      subscriptionStatus: "",
    });
    if (!saved) return { kind: "error", reason: "unavailable" };
    this.refreshSettingsTab();
    return { kind: "no-license", name: account.name, email: account.email };
  }

  private activePending(): PendingConnectRequest | null {
    if (!this.pending) return null;
    if (Date.now() - this.pending.createdAt >= PENDING_CONNECT_TTL_MS) {
      this.endPending();
      return null;
    }
    return this.pending;
  }

  private randomBytes(): Uint8Array {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return bytes;
  }

  private async readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text.trim()) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }

  private readExchangeSuccess(value: unknown): ExchangeSuccess | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const envelope = value as Record<string, unknown>;
    const account = this.readAccount(envelope.account);
    const deviceToken = this.readCredential(envelope.device_token);
    if (envelope.status === "ok") {
      const licenseKey = deviceToken || this.readCredential(envelope.license_key);
      if (!licenseKey) return null;
      return { status: "ok", licenseKey, account };
    }
    if (envelope.status === "no_license") {
      return deviceToken ? { status: "no_license", account, deviceToken } : { status: "no_license", account };
    }
    return null;
  }

  private readCredential(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
  }

  private readError(value: unknown): string | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const { error } = value as Record<string, unknown>;
    return typeof error === "string" ? error : null;
  }

  private readAccount(value: unknown): ExchangeAccount {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { email: null, name: null };
    }
    const record = value as Record<string, unknown>;
    const email = typeof record.email === "string" && record.email.trim() ? record.email.trim() : null;
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : null;
    return { email, name };
  }

  private refreshSettingsTab(): void {
    const tab = this.plugin.settingsTab;
    if (!tab?.containerEl?.isConnected) return;
    void Promise.resolve().then(() => tab.refreshAccountSection()).catch(() => undefined);
  }
}
