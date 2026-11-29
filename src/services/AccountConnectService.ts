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

/** A server answer to one sign-in request, whatever its status. */
type SignInAnswer = Readonly<{ status: number; payload: unknown }>;

type PendingConnectRequest = {
  readonly state: string;
  readonly verifier: string;
  readonly mode: AccountConnectMode;
  readonly createdAt: number;
  /** Sent with every poll and exchange of this sign-in, unchanged, to ask for a device token. */
  readonly device: ConnectDevice;
  /** The copy-test arm whose prompt started this sign-in; its page link carries it. */
  readonly arm?: CopyExperimentArm;
  /** Aborts this sign-in's requests still in flight once it ends. */
  readonly controller: AbortController;
  /** This sign-in's requests whose answer has not been handled yet. */
  readonly unsettled: Set<Promise<SignInAnswer | null>>;
  /**
   * A request of this sign-in ended without a definitive answer. The server
   * may still have burned the single-use code for it, so a later "invalid
   * code" does not prove the sign-in failed.
   */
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

/**
 * Result of a sign-in, however it finished. Presentation (the account surface
 * that started it) owns the user-facing copy for each outcome.
 */
export type ConnectOutcome =
  | Readonly<{
    kind: "signed-in";
    name: string | null;
    email: string | null;
    licenseValid: boolean;
    /** Credits a starter (free) account can spend now; absent for paid plans or an unknown balance. */
    starterCredits?: number;
  }>
  | Readonly<{ kind: "no-license"; name: string | null; email: string | null }>
  | Readonly<{ kind: "error"; reason: ConnectErrorReason }>;

/** How long a finished sign-in waits for the credit balance before showing its result without it. */
const CONNECT_CREDITS_WAIT_MS = 3_000;

/** Pending browser sign-in requests expire after ten minutes. */
const PENDING_CONNECT_TTL_MS = 10 * 60_000;
const PENDING_CONNECT_STORAGE_KEY = "systemsculpt-ai:pending-account-connect-v1";
const PKCE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * While a sign-in is pending the plugin polls the server for completion.
 * The obsidian:// deep link is only an accelerator — the host may gate it
 * behind a trust prompt or drop it entirely (observed on iOS and desktop),
 * so polling is what guarantees the sign-in finishes.
 */
const CONNECT_POLL_INTERVAL_MS = 3_500;

/**
 * Once the user leaves the sign-in screen, polling slows to this cadence
 * until the sign-in expires (#359). It still finishes a sign-in whose deep
 * link was lost (the mobile callback-loss path, #322) while Obsidian stays
 * in the foreground.
 */
const CONNECT_BACKGROUND_POLL_INTERVAL_MS = 30_000;

/**
 * Each poll owns the in-flight slot until it is answered, and a code exchange
 * waits on it. A poll the network does not answer gives that slot back after
 * a few intervals so later polls and the exchange can proceed; its request
 * stays observed (see send()).
 */
const CONNECT_POLL_TIMEOUT_MS = 15_000;

/** How long a code exchange waits for its own answer before reporting a network failure. */
const CONNECT_EXCHANGE_TIMEOUT_MS = PLATFORM_REQUEST_TIMEOUT_MS;

/**
 * How long an exchange told the code is already used waits for this sign-in's
 * requests still in flight, since one of them may have used it.
 */
const CONNECT_LATE_ANSWER_GRACE_MS = 15_000;

function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Browser-based "Sign in with SystemSculpt" for the plugin.
 *
 * Owns the PKCE-style pending request (state + verifier), opens the
 * website sign-in flow, receives the obsidian://systemsculpt-connect deep link
 * (or a manually pasted code), and exchanges the one-time code for a token
 * for this device (TRL-507), or the account's license key from a server that
 * predates device tokens. Either is stored as the license key. The pending request survives a host restart for at
 * most ten minutes in Obsidian's vault-scoped device-local storage. It is
 * never written to synced settings or data.json.
 *
 * Polls and exchanges race for the same single-use code, and the one answer
 * that carries the license key cannot be fetched again. So each sign-in has
 * exactly one completer: whichever of its requests first delivers a success,
 * whenever that answer lands. An exchange never races a poll it can wait for,
 * and it adopts the completion's outcome instead.
 *
 * Every outcome reaches the outcome handler once, whichever of poll, deep
 * link, or pasted code produced it. A late deep link that adopts a completion
 * already presented shows nothing new.
 */
export class AccountConnectService {
  private readonly requestClient: Pick<PlatformRequestClient, "request">;
  private readonly openUrl: (url: string, ownerWindow?: Window) => Promise<boolean>;
  private pending: PendingConnectRequest | null = null;
  private pollTimer: number | null = null;
  /** Detaches the one-poll-per-return listeners of a background sign-in. */
  private detachReturnPoll: (() => void) | null = null;
  /** The sign-in screen was left: poll at the background cadence. */
  private backgroundPolling = false;
  /** Settles when the poll holding the in-flight slot is answered or gives the slot back. */
  private pollSlot: Promise<void> | null = null;
  /** The completion of the latest sign-in, adopted by an exchange that was waiting on it. */
  private completion: Readonly<{ state: string; outcome: Promise<ConnectOutcome> }> | null = null;
  private exchangeInProgress = false;
  private outcomeHandler: ((outcome: ConnectOutcome) => void) | null = null;
  /** The outcome last handed to the outcome handler. */
  private presentedOutcome: ConnectOutcome | null = null;
  /** The sign-in the user cancelled; its late results are not shown. */
  private cancelled: PendingConnectRequest | null = null;

  constructor(
    private readonly plugin: SystemSculptPlugin,
    requestClient: Pick<PlatformRequestClient, "request"> = new PlatformRequestClient(),
    openUrl: (url: string, ownerWindow?: Window) => Promise<boolean> = openExternalUrl,
  ) {
    this.requestClient = requestClient;
    this.openUrl = openUrl;
    // Stop live work on unload but keep the bounded request for a restart.
    this.plugin.register(() => this.endPending(false));
    this.restorePending();
  }

  /** Inspect device-local recovery without starting a service or polling. */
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

  /**
   * The user left the sign-in screen without finishing it (#359). Polling
   * slows from every 3.5 s to every 30 s until the sign-in expires, and each
   * return to Obsidian polls at once. The deep link or a pasted code still
   * completes it; a new sign-in or plugin unload ends it.
   */
  public pollInBackground(): void {
    if (!this.activePending()) return;
    this.backgroundPolling = true;
    // An exchange in progress restarts polling itself when it needs to.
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

  /**
   * Receives each sign-in outcome once, from polling, the deep link, or a
   * pasted code, so one account surface can show it.
   */
  public setOutcomeHandler(handler: ((outcome: ConnectOutcome) => void) | null): void {
    this.outcomeHandler = handler;
  }

  /**
   * Hands an outcome to the UI unless it is the completion already shown or
   * the result of the sign-in the user cancelled.
   */
  private present(outcome: ConnectOutcome, signIn?: PendingConnectRequest): ConnectOutcome {
    if (outcome === this.presentedOutcome || (signIn && signIn === this.cancelled)) return outcome;
    this.presentedOutcome = outcome;
    this.outcomeHandler?.(outcome);
    return outcome;
  }

  /**
   * Starts a browser sign-in or sign-up and records the pending request.
   * Resolves false when the browser could not be opened so callers can show
   * the manual path instead of failing silently.
   */
  public async begin(mode: AccountConnectMode, ownerWindow?: Window, arm?: CopyExperimentArm): Promise<boolean> {
    const state = base64UrlEncode(this.randomBytes());
    const verifier = base64UrlEncode(this.randomBytes());
    // A superseded sign-in's requests must neither hold the slot nor complete this one.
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

  /**
   * Re-opens the browser page for the active pending request (same state and
   * challenge, so any code the site mints still completes this sign-in).
   * Returns false when nothing is pending — callers should begin() instead.
   */
  public async reopen(ownerWindow?: Window): Promise<boolean> {
    const pending = this.activePending();
    if (!pending) return false;
    return this.openUrl(await this.connectUrl(pending), ownerWindow);
  }

  /**
   * The code the sign-in page asks for (connectUserCode.ts), as shown to the
   * person: null when no sign-in is pending.
   */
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
    // uc=1: this plugin shows the code the page asks for (connectUserCode.ts).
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
    // Registered so a plugin unload can never leak the interval.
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

  /**
   * Ends the pending sign-in, whether it completed, failed, was cancelled,
   * superseded, or expired: stops polling and aborts its requests in flight.
   */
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
      // Hosts without device storage keep the current in-memory flow.
    }
  }

  private clearStoredPending(): void {
    try {
      if (requireApiVersion("1.8.7")) this.plugin.app?.saveLocalStorage?.(PENDING_CONNECT_STORAGE_KEY, null);
    } catch {
      // Storage failure must not prevent cancellation or completion.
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
      // A request saved before device sign-in has no device: describe this one now.
      device: readConnectDevice(value.device) ?? currentConnectDevice(),
      controller: new AbortController(),
      unsettled: new Set(),
      // The previous host may have sent a request that consumed the code
      // without receiving its answer. Keep a rejected code recoverable by
      // reopening this same pending sign-in for a fresh one.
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
    // An exchange owns the single-use code while it runs; never race it.
    if (this.pollSlot || this.exchangeInProgress) return;
    const answer = this.send(pending, "/auth/poll", { verifier: pending.verifier, device: pending.device });
    const slot = this.waitFor(answer, CONNECT_POLL_TIMEOUT_MS).then(() => undefined);
    this.pollSlot = slot;
    await slot;
    if (this.pollSlot === slot) this.pollSlot = null;
  }

  /**
   * Sends one sign-in request. Poll and exchange both burn the single-use
   * code, and the answer that carries the license key cannot be fetched
   * again, so the request has no client deadline: it stays observed until it
   * settles or this sign-in ends, and callers bound only how long they wait
   * for it. Resolves once its answer has been handled, or null when none came.
   */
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
      // A server failure can come after the code was already burned.
      if (received.status >= 500) pending.unanswered = true;
      if (received.status === 401 && this.readError(received.payload) === "device_revoked") {
        this.deviceRevoked(pending);
        return received;
      }
      // A completion that fails reaches the exchange adopting it, if any.
      await this.acceptSuccess(pending, received).catch(() => undefined);
      return received;
    })();
    pending.unsettled.add(answer);
    void answer.then(() => pending.unsettled.delete(answer));
    return answer;
  }

  /**
   * Completes the sign-in from the first of its requests to deliver a
   * success. An exchange waiting on this sign-in adopts and presents the
   * outcome; otherwise it is presented from here.
   */
  private async acceptSuccess(pending: PendingConnectRequest, answer: SignInAnswer): Promise<void> {
    if (answer.status !== 200) return;
    const success = this.readExchangeSuccess(answer.payload);
    // Another request completed this sign-in first, or it already ended.
    if (!success || this.pending !== pending) return;
    const outcome = await this.complete(pending.state, success);
    if (!this.exchangeInProgress) this.present(outcome);
  }

  /**
   * The device this sign-in created was revoked before a retry fetched its
   * token. Every retry of this verifier is refused now, so the sign-in ends;
   * signing in again starts a new one with a new verifier.
   */
  private deviceRevoked(pending: PendingConnectRequest): void {
    if (this.pending !== pending) return;
    const outcome: ConnectOutcome = { kind: "error", reason: "device-revoked" };
    this.endPending();
    // An exchange waiting on this sign-in adopts and presents it.
    this.completion = { state: pending.state, outcome: Promise.resolve(outcome) };
    if (!this.exchangeInProgress) this.present(outcome, pending);
  }

  /** Waits up to `ms` for `promise`; null when it has not settled by then. */
  private waitFor<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(null), ms);
      void promise.then((value) => {
        window.clearTimeout(timer);
        resolve(value);
      });
    });
  }

  /** Handles the obsidian://systemsculpt-connect deep link from the website. */
  public async handleProtocolCallback(params: Record<string, string>): Promise<ConnectOutcome> {
    const pending = this.activePending();
    if (!pending) {
      // A poll may have consumed the code before the browser returned. Reuse
      // its actual result, including save failures, only for that same sign-in.
      if (this.completion && this.completion.state === params.state) {
        return this.present(await this.completion.outcome);
      }
      const expired: ConnectOutcome = { kind: "error", reason: "expired" };
      // An older sign-in's link must not replace the result of the one that finished.
      return this.completion ? expired : this.present(expired);
    }
    if ((params.state || "") !== pending.state) {
      return this.present({ kind: "error", reason: "state-mismatch" });
    }
    return this.present(await this.exchange((params.code || "").trim(), pending), pending);
  }

  /**
   * Exchanges a code the user pasted from the website. The state equality
   * check is skipped for manual entry; the in-memory verifier still binds the
   * exchange to this plugin instance.
   */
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
      // A code in hand supersedes polling — but a poll fired on app-resume
      // may already be consuming this sign-in server-side. Racing it for the
      // single-use code would 401 here while the poll succeeds, so wait for
      // it and adopt its outcome instead.
      this.stopPolling();
      if (this.pollSlot) await this.pollSlot;
      if (this.pending !== pending) return await this.adoptCompletion();

      const request = this.send(pending, "/auth/exchange", { code, verifier: pending.verifier, device: pending.device });
      const answer = await this.waitFor(request, CONNECT_EXCHANGE_TIMEOUT_MS);
      // This exchange's own success, or a late poll's, completed the sign-in.
      if (this.pending !== pending) return await this.adoptCompletion();
      if (!answer) {
        // Keep the pending request (and its polling guarantee) so the
        // manual code can be retried offline. If this exchange is still in
        // flight, a late success completes the sign-in in the background.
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

  /**
   * The server says the code is invalid or already used. If another request
   * of this sign-in may have used it without its answer reaching us, that
   * proves nothing: wait briefly for such requests still in flight, and
   * otherwise keep the sign-in open so a fresh code from the browser can
   * finish it.
   */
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

  /** The outcome of whatever ended this sign-in while an exchange waited on it. */
  private adoptCompletion(): Promise<ConnectOutcome> {
    return this.completion?.outcome ?? Promise.resolve({ kind: "error", reason: "expired" });
  }

  /** Stores the account from the one request that completed this sign-in. */
  private complete(state: string, success: ExchangeSuccess): Promise<ConnectOutcome> {
    this.endPending();
    const outcome = (success.status === "ok"
      ? this.completeSignIn(success.licenseKey, success.account)
      : this.completeWithoutLicense(success.account, success.deviceToken))
      // The code is consumed and polling has stopped. A local save or license
      // check failure must reach the UI even when no exchange is awaiting it.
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

  /**
   * The spendable balance of a starter account, so the result can say what
   * is ready. Paid plans, internal accounts and a slow or failed read give null.
   */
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

  /**
   * Signed in to an account with no plan. A device token is kept: it starts
   * working as soon as the account has a plan, with no new sign-in.
   */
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
    // A server with device tokens answers this device's token and never the
    // license key; one that predates them ignores the request for it.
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
