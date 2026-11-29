/** @jest-environment jsdom */

import { renderAccountSection } from "../settings/setup/SetupTabAccountSection";
import { renderSupportSection } from "../settings/setup/SetupTabSupportSection";
import { SystemSculptSettingTab } from "../settings/SystemSculptSettingTab";
import { App, Notice } from "obsidian";
import { DEVICE_SIGNED_OUT_LINE, LICENSE_SIGNED_OUT_LINE, SIGNED_OUT_LICENSE_SETTINGS } from "../utils/licenseUtils";

jest.mock("obsidian", () => {
  const actual = jest.requireActual("obsidian");
  return {
    ...actual,
    Notice: jest.fn(() => ({ hide: jest.fn() })),
  };
});

var getCreditsBalanceMock: jest.Mock;
jest.mock("../services/SystemSculptService", () => {
  getCreditsBalanceMock = jest.fn();
  return {
    SystemSculptService: {
      getInstance: jest.fn(() => ({
        credits: { readBalance: getCreditsBalanceMock },
      })),
    },
  };
});

const mockedNotice = Notice as unknown as jest.Mock;

const createPluginStub = () => {
  const settingsManager = {
    updateSettings: jest.fn().mockResolvedValue(undefined),
  };

  const licenseManager = {
    validateLicenseKeyDetailed: jest.fn().mockResolvedValue({ outcome: "valid", isValid: true }),
  };

  const accountConnectService = {
    hasPendingRequest: jest.fn(() => false),
    pendingUserCode: jest.fn(async () => "G1JP-JTC9"),
    cancelPending: jest.fn(),
    reopen: jest.fn().mockResolvedValue(true),
    begin: jest.fn().mockResolvedValue(undefined),
    submitManualCode: jest.fn().mockResolvedValue({ kind: "error", reason: "expired" }),
    pollInBackground: jest.fn(),
  };

  return {
    manifest: { version: "1.0.0" },
    settings: {
      settingsMode: "standard",
      licenseValid: false,
      licenseKey: "",
      customProviders: [],
      enableSystemSculptProvider: false,
      useSystemSculptAsFallback: false,
    },
    getSettingsManager: jest.fn(() => settingsManager),
    getLicenseManager: jest.fn(() => licenseManager),
    getAccountConnectService: jest.fn(() => accountConnectService),
    accountConnectService,
    openCreditsBalanceModal: jest.fn().mockResolvedValue(undefined),
    embeddingsManager: {
      isSuspended: jest.fn(() => false),
      resumeProcessing: jest.fn(),
    },
    modelService: {
      refreshModels: jest.fn().mockResolvedValue(undefined),
    },
    startHostedChat: jest.fn().mockResolvedValue(undefined),
    readyPrompt: jest.fn(() => null),
  } as any;
};

async function flushSetupSectionRender(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

describe("Setup tab SystemSculpt-only layout", () => {
  let app: App;
  let windowOpenSpy: jest.SpyInstance;
  let anchorClickSpy: jest.SpyInstance;
  let anchorHrefs: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
    app = new App();
    windowOpenSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    // External opens click a synthetic anchor when Electron is unavailable.
    anchorHrefs = [];
    anchorClickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        anchorHrefs.push(this.getAttribute("href") ?? "");
      });
    getCreditsBalanceMock.mockResolvedValue({
      totalRemaining: 2500,
      includedRemaining: 1200,
      includedPerMonth: 2000,
      addOnRemaining: 1300,
      cycleStartedAt: "2026-02-01T00:00:00.000Z",
      cycleEndsAt: "2026-03-01T00:00:00.000Z",
      purchaseUrl: "https://systemsculpt.com/pricing",
      billingCycle: "monthly",
      annualUpgradeOffer: {
        amountSavedCents: 12900,
        percentSaved: 57,
        annualPriceCents: 9900,
        monthlyEquivalentAnnualCents: 22800,
        checkoutUrl: "https://systemsculpt.com/checkout?resourceId=2b96b063-3ed9-4e5a-972c-6910fb611ab8&utm_source=obsidian-plugin&utm_medium=account&utm_campaign=upgrade",
      },
    });
  });

  afterEach(() => {
    windowOpenSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });

  it("opens comparison pricing from View plans and billing from Manage account", () => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === "View plans")!.click();
    expect(new URL(anchorHrefs[0]).pathname).toBe("/pricing");
    expect(new URL(anchorHrefs[0]).searchParams.get("utm_source")).toBe("obsidian-plugin");

    plugin.settings.licenseKey = "skss-test";
    plugin.settings.licenseValid = true;
    container.replaceChildren();
    renderAccountSection(container, tab, true);
    container.querySelector<HTMLElement>('[aria-label="Manage account"]')!.click();
    expect(new URL(anchorHrefs[1]).pathname).toBe("/dashboard/billing");
  });

  it("shows the code the sign-in page asks for while a sign-in is pending", async () => {
    const plugin = createPluginStub();
    plugin.accountConnectService.hasPendingRequest.mockReturnValue(true);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    await flushSetupSectionRender();
    expect(container.querySelector("[data-testid='account.user-code']")?.textContent)
      .toBe("Enter this code on the sign-in page: G1JP-JTC9");
  });

  it("reopens the pending browser request from the manual-code fallback", async () => {
    const plugin = createPluginStub();
    plugin.accountConnectService.hasPendingRequest.mockReturnValue(true);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === "Open the sign-in page again")!.click();
    await flushSetupSectionRender();
    expect(plugin.accountConnectService.reopen).toHaveBeenCalledTimes(1);
    expect(plugin.accountConnectService.begin).not.toHaveBeenCalled();
  });

  it("keeps the existing connection code valid when the browser cannot reopen", async () => {
    const plugin = createPluginStub();
    plugin.accountConnectService.hasPendingRequest.mockReturnValue(true);
    plugin.accountConnectService.reopen.mockResolvedValue(false);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === "Open the sign-in page again")!.click();
    await flushSetupSectionRender();
    expect(plugin.accountConnectService.begin).not.toHaveBeenCalled();
    expect(mockedNotice).toHaveBeenCalledWith(expect.stringContaining("existing connection code still works"));
  });

  it("submits a pasted connection code in place without opening a dialog", async () => {
    const plugin = createPluginStub();
    plugin.accountConnectService.hasPendingRequest.mockReturnValue(true);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.body.createDiv();
    renderAccountSection(container, tab, false);
    const codeInput = container.querySelector<HTMLInputElement>("input[placeholder='Paste code']");
    expect(codeInput).not.toBeNull();
    codeInput!.value = "  code-123  ";
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === "Complete sign-in")!.click();
    await flushSetupSectionRender();

    expect(plugin.accountConnectService.submitManualCode).toHaveBeenCalledWith("code-123");
    expect(document.querySelectorAll("[role='dialog'], .modal")).toHaveLength(0);
  });

  it.each([
    [{ kind: "error", reason: "network" }, "Can't reach SystemSculpt. Check your connection."],
    [{ kind: "signed-in", name: null, email: "user@example.test", licenseValid: true }, "Signed in as user@example.test."],
    [
      { kind: "signed-in", name: null, email: "user@example.test", licenseValid: false },
      "Signed in as user@example.test. Confirming your license…",
    ],
  ])("shows the latest sign-in result once under Account: %j", (outcome, text) => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.accountConnectOutcome = outcome as any;
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    const results = container.querySelectorAll('[data-testid="settings.account.connect-result"]');
    expect(results).toHaveLength(1);
    expect(results[0].textContent).toBe(text);
    expect(results[0].getAttribute("role")).toBe("status");
  });

  it("offers Start a chat with the starter credits after a valid sign-in, and not while the license confirms", () => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.accountConnectOutcome = {
      kind: "signed-in", name: null, email: "user@example.test", licenseValid: true, starterCredits: 500,
    };
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);

    expect(container.querySelector('[data-testid="settings.account.connect-result"]')?.textContent)
      .toBe("Signed in as user@example.test. 500 credits ready.");
    const start = container.querySelector<HTMLButtonElement>('[data-testid="settings.account.start-chat"]');
    expect(start?.textContent).toBe("Start a chat");
    start!.click();
    expect(plugin.startHostedChat).toHaveBeenCalledTimes(1);

    tab.accountConnectOutcome = { kind: "signed-in", name: null, email: "user@example.test", licenseValid: false };
    const confirming = document.createElement("div");
    renderAccountSection(confirming, tab, false);
    expect(confirming.querySelector('[data-testid="settings.account.start-chat"]')).toBeNull();
  });

  it("adds no result line for a plan-less account, whose Account row already says so", () => {
    const plugin = createPluginStub();
    plugin.settings.userEmail = "user@example.test";
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.accountConnectOutcome = { kind: "no-license", name: null, email: "user@example.test" };
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    expect(container.querySelector('[data-testid="settings.account.connect-result"]')).toBeNull();
    expect(container.textContent).toContain("Signed in as user@example.test.");
    expect(container.textContent).not.toContain("Choose a plan to start.");
    expect(container.textContent).toContain("Claude Code and Codex stay free on desktop.");
  });

  it("takes a sign-in result only while Account settings are on screen, and forgets it when settings close", () => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    plugin.consumePendingSettingsFocusTab = () => null;
    plugin.clearPendingSettingsFocusTab = jest.fn();
    const display = jest.spyOn(tab, "display");
    const outcome = { kind: "error", reason: "expired" } as const;

    expect(tab.showAccountConnectOutcome(outcome)).toBe(false);
    expect(tab.accountConnectOutcome).toBeNull();

    document.body.appendChild(tab.containerEl);
    tab.display();
    const support = tab.containerEl.querySelector('[data-ss-setting="account.documentation"]');
    expect(tab.showAccountConnectOutcome(outcome)).toBe(true);
    expect(tab.containerEl.querySelector('[data-testid="settings.account.connect-result"]')).not.toBeNull();
    expect(tab.containerEl.querySelector('[data-ss-setting="account.documentation"]')).toBe(support);
    expect(tab.accountConnectOutcome).toBe(outcome);
    expect(display).toHaveBeenCalledTimes(1);

    (tab as any).activeTabId = "workspace";
    expect(tab.showAccountConnectOutcome(outcome)).toBe(false);

    tab.hide();
    expect(tab.accountConnectOutcome).toBeNull();
  });

  it("renders account, license, and help surfaces without local Pi setup", () => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, false);
    renderSupportSection(container, tab, false);

    expect(container.querySelectorAll(".setting-item").length).toBeGreaterThan(0);
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.querySelector(".ss-help-link")).not.toBeNull();
    expect(container.textContent).toContain("Account & license");
    expect(container.textContent).toContain("Help & resources");
    expect(container.textContent).not.toContain("Release notes");
    expect(container.textContent).not.toContain("View changelog");
    expect(container.textContent).not.toContain("Pi Providers & Auth");
    expect(container.querySelector(".ss-setup-pi-auth-list")).toBeNull();
  });

  it("opens credits details from setup when pro is active", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-test";

    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    const detailsButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Details"
    );

    expect(detailsButton).toBeTruthy();
    (detailsButton as HTMLButtonElement).click();

    expect(plugin.openCreditsBalanceModal).toHaveBeenCalledTimes(1);
  });

  it("resumes payment-suspended embeddings when account refresh confirms credits", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-test";
    plugin.embeddingsManager.isSuspended.mockReturnValue(true);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    expect(plugin.embeddingsManager.resumeProcessing).toHaveBeenCalledTimes(1);
  });

  it("labels spendable, held, and gross credit balances separately", async () => {
    getCreditsBalanceMock.mockResolvedValueOnce({
      totalRemaining: 6030,
      heldInFlight: 5349,
      availableUnreserved: 681,
      includedRemaining: 6030,
      includedPerMonth: 10000,
      addOnRemaining: 0,
      usageClass: "customer",
      cycleStartedAt: "2026-07-01T00:00:00.000Z",
      cycleEndsAt: "2026-08-01T00:00:00.000Z",
      purchaseUrl: null,
      billingCycle: "monthly",
      annualUpgradeOffer: null,
    });
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-held";
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    expect(container.textContent).toContain("Available: 681 credits");
    expect(container.textContent).toContain("Held in current requests: 5,349 credits");
    expect(container.textContent).toContain("Total balance: 6,030 credits");
    expect(container.textContent).not.toContain("Remaining: 6,030 credits");
  });

  it.each([
    [false, "Welcome, ada@example.com. Free starter plan: 480 credits left.", "Available: 480 starter credits."],
    [true, "Welcome, ada@example.com. SystemSculpt Pro is active.", "Included 1,200/2,000"],
  ])("names the real plan on the Account row (paid %s)", async (paid, statusLine, creditsLine) => {
    getCreditsBalanceMock.mockResolvedValueOnce({
      totalRemaining: paid ? 2500 : 480,
      includedRemaining: paid ? 1200 : 0,
      includedPerMonth: paid ? 2000 : 0,
      includedCreditsEntitled: paid,
      addOnRemaining: paid ? 1300 : 480,
      usageClass: "customer",
      cycleStartedAt: "2026-07-01T00:00:00.000Z",
      cycleEndsAt: "2026-08-01T00:00:00.000Z",
      purchaseUrl: null,
      billingCycle: paid ? "monthly" : "unknown",
      annualUpgradeOffer: null,
    });
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-plan";
    plugin.settings.userEmail = "ada@example.com";
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    expect(container.textContent).not.toContain("Pro is active");
    await flushSetupSectionRender();

    expect(container.textContent).toContain(statusLine);
    expect(container.textContent).toContain(creditsLine);
    if (!paid) {
      expect(container.textContent).not.toContain("Pro");
      expect(container.textContent).not.toContain("Resets");
    }
  });

  it.each([0, 249, 250, 500])("keeps the Account starter offer under 250 credits with legacy checkout attribution (%s)", async (credits) => {
    getCreditsBalanceMock.mockResolvedValueOnce({
      totalRemaining: credits,
      availableUnreserved: credits,
      includedRemaining: 0,
      includedPerMonth: 0,
      includedCreditsEntitled: false,
      subscriptionStatus: null,
      addOnRemaining: credits,
      usageClass: "customer",
      cycleStartedAt: "2026-07-01T00:00:00.000Z",
      cycleEndsAt: "2026-08-01T00:00:00.000Z",
      purchaseUrl: null,
      billingCycle: "unknown",
      annualUpgradeOffer: null,
    });
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-starter";
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    const offer = container.querySelector<HTMLAnchorElement>('[data-testid="settings.account.credits-offer"] a');
    if (credits >= 250) {
      expect(offer).toBeNull();
      expect(anchorHrefs).toEqual([]);
      return;
    }
    expect(offer?.textContent).toBe("$9 a month for 10,000 credits every month");
    offer!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(anchorHrefs).toEqual([
      "https://systemsculpt.com/checkout?resourceId=0db55c50-daa0-4e46-bf8d-f3f6cf47d729&ref=plugin_low_credits&utm_source=obsidian-plugin&utm_medium=account&utm_campaign=upgrade",
    ]);
  });

  it("presents master auth as Internal QA without customer billing actions", async () => {
    getCreditsBalanceMock.mockResolvedValueOnce({
      totalRemaining: 0,
      includedRemaining: 0,
      includedPerMonth: 0,
      addOnRemaining: 0,
      usageClass: "master_auth",
      cycleStartedAt: "2026-07-01T00:00:00.000Z",
      cycleEndsAt: "2026-08-01T00:00:00.000Z",
      purchaseUrl: null,
      billingCycle: "unknown",
      annualUpgradeOffer: null,
    });
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-master-auth";
    plugin.embeddingsManager.isSuspended.mockReturnValue(true);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    expect(container.textContent).toContain("Usage mode");
    expect(container.textContent).toContain("Internal testing");
    expect(container.textContent).toContain("Internal testing. No credits used.");
    expect(container.textContent).not.toContain("Remaining: 0 credits");
    expect(plugin.embeddingsManager.resumeProcessing).toHaveBeenCalledTimes(1);
    const buyCreditsButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Buy credits",
    ) as HTMLButtonElement | undefined;
    const annualSwitchButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Switch to annual",
    ) as HTMLButtonElement | undefined;
    expect(buyCreditsButton).toBeTruthy();
    expect(buyCreditsButton?.hidden || buyCreditsButton?.style.display === "none").toBe(true);
    expect(buyCreditsButton?.disabled).toBe(true);
    expect(annualSwitchButton).toBeTruthy();
    expect(annualSwitchButton?.hidden || annualSwitchButton?.style.display === "none").toBe(true);
    expect(annualSwitchButton?.disabled).toBe(true);
  });

  it("never renders or copies the saved license and exposes canonical legal links", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-saved-secret";
    const clipboardWrite = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    const licenseInput = container.querySelector<HTMLInputElement>('input[type="password"]');
    expect(licenseInput).not.toBeNull();
    expect(licenseInput?.value).toBe("");
    licenseInput?.focus();
    expect(licenseInput?.type).toBe("password");
    expect(container.innerHTML).not.toContain("skss-saved-secret");
    expect(Array.from(container.querySelectorAll("button")).some((button) =>
      `${button.textContent} ${button.getAttribute("aria-label")} ${button.getAttribute("title")}`.includes("Copy license key")
    )).toBe(false);
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLAnchorElement>('a[href="https://systemsculpt.com/terms?utm_source=obsidian-plugin&utm_medium=plugin&utm_campaign=evergreen&utm_content=terms"]')?.textContent).toBe("Terms");
    expect(container.querySelector<HTMLAnchorElement>('a[href="https://systemsculpt.com/privacy?utm_source=obsidian-plugin&utm_medium=plugin&utm_campaign=evergreen&utm_content=privacy"]')?.textContent).toBe("Privacy");
  });

  it("replaces a saved license only on an explicit keyboard action", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-saved-secret";
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);

    const licenseInput = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    licenseInput.value = "skss-replacement";
    licenseInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(plugin.getSettingsManager().updateSettings).not.toHaveBeenCalledWith(
      expect.objectContaining({ licenseKey: "skss-replacement" })
    );

    licenseInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    licenseInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenCalledWith({ licenseKey: "skss-replacement" });
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenCalledTimes(1);
    // A key the user typed is checked, never used to sign the account out.
    expect(plugin.getLicenseManager().validateLicenseKeyDetailed).toHaveBeenCalledWith({ enteredKey: true });
    // The button's "Working..." state is the progress; the re-rendered
    // account row is the result.
    expect(mockedNotice).not.toHaveBeenCalled();
    expect(tab.refreshAccountSection).toHaveBeenCalledTimes(1);
  });

  it.each(["returns false", "throws"])(
    "restores the prior key and entitlement flags when replacement validation %s",
    async (failureMode) => {
      const plugin = createPluginStub();
      plugin.settings.licenseValid = true;
      plugin.settings.licenseKey = "skss-still-valid";
      plugin.settings.enableSystemSculptProvider = true;
      plugin.settings.useSystemSculptAsFallback = true;
      if (failureMode === "throws") {
        plugin.getLicenseManager().validateLicenseKeyDetailed.mockRejectedValue(new Error("upstream failure"));
      } else {
        plugin.getLicenseManager().validateLicenseKeyDetailed.mockResolvedValue({ outcome: "rejected", isValid: false, reason: "invalid" });
      }
      const tab = new SystemSculptSettingTab(app, plugin);
      tab.refreshAccountSection = jest.fn();
      const container = document.createElement("div");
      renderAccountSection(container, tab, true);

      const licenseInput = container.querySelector<HTMLInputElement>('input[type="password"]')!;
      licenseInput.value = "skss-invalid-replacement";
      licenseInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flushSetupSectionRender();

      expect(plugin.getSettingsManager().updateSettings).toHaveBeenNthCalledWith(1, {
        licenseKey: "skss-invalid-replacement",
      });
      expect(plugin.getSettingsManager().updateSettings).toHaveBeenLastCalledWith({
        licenseKey: "skss-still-valid",
        licenseValid: true,
      });
      expect(licenseInput.value).toBe("");
      expect(container.innerHTML).not.toContain("skss-still-valid");
      expect(container.innerHTML).not.toContain("skss-invalid-replacement");
    },
  );

  it("retains a first activation key for retry when validation is temporarily unavailable", async () => {
    const plugin = createPluginStub();
    plugin.getLicenseManager().validateLicenseKeyDetailed.mockResolvedValue({ outcome: "unavailable", isValid: false });
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    input.value = " new-license ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings.mock.calls).toEqual([
      [{ licenseKey: "new-license" }], [{ licenseValid: false }],
    ]);
    expect(mockedNotice).toHaveBeenCalledWith("Can't check licenses right now. Try again.");
    expect(input.value).toBe("");
    expect(tab.refreshAccountSection).toHaveBeenCalledTimes(1);
  });

  it("says why the plugin signed out, next to Sign in", () => {
    const plugin = createPluginStub();
    plugin.settings.licenseSignOutReason = "invalid";
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    expect(container.textContent).toContain(LICENSE_SIGNED_OUT_LINE);
    expect(container.textContent).not.toContain("Use your own AI.");
    const labels = Array.from(container.querySelectorAll("button")).map((button) => button.textContent);
    expect(labels).toEqual(expect.arrayContaining(["Sign in", "Sign up"]));
    expect(labels).not.toContain("Deactivate");
    expect(labels).not.toContain("Retry");
  });

  it("says this device was signed out, next to Sign in (TRL-507)", () => {
    const plugin = createPluginStub();
    plugin.settings.licenseSignOutReason = "device";
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    expect(container.textContent).toContain(DEVICE_SIGNED_OUT_LINE);
    expect(container.textContent).not.toContain(LICENSE_SIGNED_OUT_LINE);
    const labels = Array.from(container.querySelectorAll("button")).map((button) => button.textContent);
    expect(labels).toEqual(expect.arrayContaining(["Sign in", "Sign up"]));
    expect(labels).not.toContain("Retry");
  });

  it.each([
    { licenseKey: "license_new" },
    { userEmail: "user@example.com" },
  ])("drops the sign-out reason once an account is back (%j)", (account) => {
    const plugin = createPluginStub();
    Object.assign(plugin.settings, { licenseSignOutReason: "invalid" }, account);
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    expect(container.textContent).not.toContain(LICENSE_SIGNED_OUT_LINE);
  });

  it("re-renders the signed-out row when Retry finds the saved key replaced", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseKey = "license_old";
    plugin.getLicenseManager().validateLicenseKeyDetailed.mockResolvedValue({
      outcome: "rejected", isValid: false, reason: "invalid", signedOut: true,
    });
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Retry")!.click();
    await flushSetupSectionRender();

    expect(plugin.getLicenseManager().validateLicenseKeyDetailed).toHaveBeenCalledWith({});
    expect(mockedNotice).not.toHaveBeenCalled();
    expect(tab.refreshAccountSection).toHaveBeenCalledTimes(1);
  });

  it("does not write or validate a blank activation key", async () => {
    const plugin = createPluginStub();
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    input.value = " \t ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings).not.toHaveBeenCalled();
    expect(plugin.getLicenseManager().validateLicenseKeyDetailed).not.toHaveBeenCalled();
    expect(mockedNotice).toHaveBeenCalledWith("Enter a license key first.");
    expect([...container.querySelectorAll("button")].find((button) => button.textContent === "Activate")?.disabled).toBe(false);
  });

  it("restores the previous key after a failed replacement save without exposing its contents", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseKey = "old-license";
    plugin.settings.licenseValid = true;
    plugin.getSettingsManager().updateSettings.mockRejectedValueOnce(new Error("storage unavailable"));
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    input.value = "replacement-license";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenLastCalledWith({ licenseKey: "old-license", licenseValid: true });
    expect(plugin.getLicenseManager().validateLicenseKeyDetailed).not.toHaveBeenCalled();
    expect(mockedNotice).toHaveBeenCalledWith("Unable to update license. Try again.");
    expect(input.value).toBe("");
  });

  it("signs a plan-less account out without starting checkout or validation", async () => {
    const plugin = createPluginStub();
    plugin.settings.userEmail = "account@example.com";
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Sign out")!.click();
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenCalledWith({ ...SIGNED_OUT_LICENSE_SETTINGS });
    expect(plugin.accountConnectService.cancelPending).toHaveBeenCalledTimes(1);
    expect(plugin.getLicenseManager().validateLicenseKeyDetailed).not.toHaveBeenCalled();
    expect(anchorHrefs).toEqual([]);
  });

  it("shows a device sign-in without a plan as signed in, and Sign out drops its token (TRL-507)", async () => {
    const plugin = createPluginStub();
    const deviceToken = `sst_${"a".repeat(64)}`;
    Object.assign(plugin.settings, { userEmail: "account@example.com", licenseKey: deviceToken });
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    expect(container.textContent).toContain("Signed in as account@example.com.");
    const labels = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(labels).toEqual(expect.arrayContaining(["Choose a plan", "Sync license", "Sign out"]));
    expect(labels).not.toContain("Sign in");
    expect(container.innerHTML).not.toContain(deviceToken);

    [...container.querySelectorAll("button")].find((button) => button.textContent === "Sign out")!.click();
    await flushSetupSectionRender();
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenCalledWith({ ...SIGNED_OUT_LICENSE_SETTINGS });
  });

  it("keeps a saved license key whose plan lapsed on the Sign in row with Retry", () => {
    const plugin = createPluginStub();
    Object.assign(plugin.settings, { userEmail: "account@example.com", licenseKey: "license_old" });
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    const labels = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(labels).toEqual(expect.arrayContaining(["Sign in", "Retry"]));
    expect(labels).not.toContain("Sign out");
  });

  it("clears an annual offer when a credit refresh fails without resuming unfunded work", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseKey = "license-test";
    plugin.settings.licenseValid = true;
    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();
    getCreditsBalanceMock.mockRejectedValueOnce(new Error("offline"));
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Refresh")!.click();
    await flushSetupSectionRender();
    expect(container.textContent).toContain("Couldn't load credits. Try again.");
    const annual = [...container.querySelectorAll("button")].find((button) => button.textContent === "Switch to annual")!;
    expect(annual.disabled).toBe(true);
    expect(annual.style.display).toBe("none");
    expect(plugin.embeddingsManager.resumeProcessing).not.toHaveBeenCalled();
  });

  it("deactivates durably by clearing the stored license and account identity", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-saved-secret";
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, true);

    const deactivate = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Deactivate"
    ) as HTMLButtonElement;
    deactivate.click();
    await flushSetupSectionRender();
    expect(plugin.accountConnectService.cancelPending).toHaveBeenCalledTimes(1);
    expect(plugin.getSettingsManager().updateSettings).toHaveBeenCalledWith({
      licenseKey: "",
      licenseValid: false,
      userEmail: "",
      userName: "",
      displayName: "",
      subscriptionStatus: "",
      lastValidated: 0,
    });
    expect(container.innerHTML).not.toContain("skss-saved-secret");
    expect(tab.refreshAccountSection).toHaveBeenCalledTimes(1);
    expect(mockedNotice).not.toHaveBeenCalled();
  });

  it("uses bounded first-party copy when license validation throws", async () => {
    const plugin = createPluginStub();
    plugin.getLicenseManager().validateLicenseKeyDetailed.mockRejectedValue(
      new Error("upstream leaked skss-secret and request details")
    );
    const tab = new SystemSculptSettingTab(app, plugin);
    tab.refreshAccountSection = jest.fn();
    const container = document.createElement("div");
    renderAccountSection(container, tab, false);

    const licenseInput = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    licenseInput.value = "skss-secret";
    licenseInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushSetupSectionRender();

    const notices = mockedNotice.mock.calls.map((args) => String(args[0])).join("\n");
    expect(notices).toContain("Unable to validate license. Try again.");
    expect(notices).not.toContain("upstream leaked");
    expect(notices).not.toContain("skss-secret");
  });

  it("opens annual checkout upsell when monthly savings is available", async () => {
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-test";

    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    const annualSwitchButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Switch to annual"
    );

    expect(annualSwitchButton).toBeTruthy();
    (annualSwitchButton as HTMLButtonElement).click();

    expect(anchorHrefs).toEqual([
      "https://systemsculpt.com/checkout?resourceId=2b96b063-3ed9-4e5a-972c-6910fb611ab8&utm_source=obsidian-plugin&utm_medium=account&utm_campaign=upgrade",
    ]);
  });

  it("keeps rejected billing URLs from surfacing as settings actions", async () => {
    getCreditsBalanceMock.mockResolvedValueOnce({
      totalRemaining: 2500,
      includedRemaining: 1200,
      includedPerMonth: 2000,
      addOnRemaining: 1300,
      cycleStartedAt: "2026-02-01T00:00:00.000Z",
      cycleEndsAt: "2026-03-01T00:00:00.000Z",
      purchaseUrl: null,
      billingCycle: "monthly",
      annualUpgradeOffer: null,
    });
    const plugin = createPluginStub();
    plugin.settings.licenseValid = true;
    plugin.settings.licenseKey = "skss-test";

    const tab = new SystemSculptSettingTab(app, plugin);
    const container = document.createElement("div");

    renderAccountSection(container, tab, true);
    await flushSetupSectionRender();

    const annualSwitchButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Switch to annual"
    ) as HTMLButtonElement | undefined;
    expect(annualSwitchButton).toBeTruthy();
    expect(annualSwitchButton?.disabled).toBe(true);
    expect(annualSwitchButton?.style.display).toBe("none");

    const buyCreditsButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Buy credits"
    );
    expect(buyCreditsButton).toBeTruthy();
    (buyCreditsButton as HTMLButtonElement).click();

    // Only the safe fallback opens — the rejected URL never surfaces.
    expect(anchorHrefs).toEqual(["https://systemsculpt.com/pricing?utm_source=obsidian-plugin&utm_medium=account&utm_campaign=upgrade"]);
    expect(window.open).not.toHaveBeenCalled();
  });
});
