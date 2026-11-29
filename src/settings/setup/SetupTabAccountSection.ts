import { Notice, TextComponent } from "obsidian";
import { createCatalogSetting } from "../SettingsCatalog";
import { hasHostCapability } from "../../platform/hostCapabilities";
import { SystemSculptService } from "../../services/SystemSculptService";
import { SYSTEMSCULPT_LEGAL_URLS, SYSTEMSCULPT_WEBSITE, withPluginAttribution } from "../../constants/externalServices";
import {
  activeAccountLine,
  checkPremiumUserStatus,
  DEVICE_SIGNED_OUT_LINE,
  isDeviceToken,
  isStarterBalance,
  LICENSE_SIGNED_OUT_LINE,
  MONTHLY_OFFER_LINE,
  SIGNED_OUT_LICENSE_SETTINGS,
  PAYMENT_FIX_LEAD,
  PAYMENT_FIX_LINK,
  needsPaymentFix,
  starterOfferLead,
} from "../../utils/licenseUtils";
import { openBillingPortal } from "../../utils/billingPortal";
import { SystemSculptSettingTab } from "../SystemSculptSettingTab";
import { getSurfaceOwnerWindow } from "../../core/ui/surface/SurfaceDomContext";
import { UpgradePlanModal } from "../../modals/UpgradePlanModal";
import {
  CONNECT_ERROR_COPY,
  LICENSE_CONFIRMING_COPY,
  canStartHostedChat,
  firstChatAction,
  creditsReadyLine,
  signedInLine,
} from "../../modals/AccountConnectOutcome";
import type { ConnectOutcome } from "../../services/AccountConnectService";
import { openExternalUrl } from "../../utils/externalUrl";
import type { LicenseValidationOptions, LicenseValidationResult } from "../../services/LicenseService";
import type { CreditsBalanceSnapshot } from "../../services/credits/HostedCreditsClient";

export function renderAccountSection(
  root: HTMLElement,
  tabInstance: SystemSculptSettingTab,
  isProActive: boolean
): void {
  const ownerWindow = getSurfaceOwnerWindow(root);
  root.createEl("h3", { text: "Account & license" });

  const { plugin } = tabInstance;
  const userStatus = checkPremiumUserStatus(plugin.settings);
  const hasSavedLicense = (plugin.settings.licenseKey || "").trim().length > 0;
  const connectService = plugin.getAccountConnectService();
  const pendingSignIn = !isProActive && connectService.hasPendingRequest();
  const signedInEmail = (plugin.settings.userEmail || "").trim();
  // A device sign-in to an account without a plan keeps its token (TRL-507).
  const signedInWithoutPlan = !isProActive && signedInEmail.length > 0
    && (!hasSavedLicense || isDeviceToken(plugin.settings.licenseKey));
  // The plugin signed itself out of a key the server no longer knows, or of a revoked device.
  const signOutReason = !isProActive && !hasSavedLicense && !signedInEmail
    ? plugin.settings.licenseSignOutReason
    : undefined;

  const beginConnect = async (
    button: { setDisabled(disabled: boolean): unknown },
    mode: "sign-in" | "sign-up"
  ): Promise<void> => {
    try {
      button.setDisabled(true);
      tabInstance.accountConnectOutcome = null;
      const opened = await connectService.begin(mode, ownerWindow);
      if (!opened) {
        new Notice("Couldn't open your browser. Reopen sign-in below.");
      }
    } finally {
      button.setDisabled(false);
    }
  };

  let validateCurrentLicense: (options?: LicenseValidationOptions) => Promise<LicenseValidationResult>;
  validateCurrentLicense = async (options: LicenseValidationOptions = {}): Promise<LicenseValidationResult> => {
    // Both callers show "Working..." on their button while this runs.
    try {
      const result = await plugin.getLicenseManager().validateLicenseKeyDetailed(options);
      if (result.outcome === "rejected") {
        // A saved key the server no longer knows signed the account out; the
        // re-rendered row says why, next to Sign in.
        if (result.signedOut) tabInstance.refreshAccountSection();
        else new Notice("Invalid license key.");
        return result;
      }
      if (result.outcome === "unavailable") {
        new Notice("Can't check licenses right now. Try again.");
        return result;
      }
      tabInstance.refreshAccountSection();
      return result;
    } catch {
      new Notice("Unable to validate license. Try again.");
      return { outcome: "unavailable", isValid: !!plugin.settings.licenseValid };
    }
  };

  const formatCredits = (value: number): string => {
    try {
      return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
    } catch {
      return String(value);
    }
  };

  const statusSetting = createCatalogSetting(root, "account.status");
  // An active key's plan is known only from the balance, read below.
  const renderStatus = (balance: CreditsBalanceSnapshot | null): void => {
    const accountDesc = isProActive
      ? hasSavedLicense
        ? activeAccountLine(plugin.settings, balance, formatCredits)
        : userStatus.greeting || "Pro features enabled."
      : signedInWithoutPlan
        ? `Signed in as ${signedInEmail}.`
        : signOutReason === "device"
          ? DEVICE_SIGNED_OUT_LINE
          : signOutReason === "invalid"
            ? LICENSE_SIGNED_OUT_LINE
            : "Use your own AI. Subscribe for image and video generation, smart search and Studio.";
    statusSetting.setDesc(`${accountDesc}${hasHostCapability("local-cli", root) ? " Claude Code and Codex stay free on desktop." : ""}${pendingSignIn ? " Waiting for browser sign-in…" : ""}`);
    renderConnectOutcome(statusSetting.descEl, tabInstance.accountConnectOutcome);
  };
  renderStatus(null);
  if (tabInstance.accountConnectOutcome && canStartHostedChat(tabInstance.accountConnectOutcome)) {
    const first = firstChatAction(plugin);
    statusSetting.addButton((button) => {
      button
        .setButtonText(first.label)
        .setCta()
        .onClick(first.onSelect);
      button.buttonEl.setAttribute("data-testid", "settings.account.start-chat");
    });
  }

  if (isProActive) {
    statusSetting.addButton((button) => {
      button
        .setButtonText("Deactivate")
        .onClick(async () => {
          try {
            button.setDisabled(true).setButtonText("Working...");
            connectService.cancelPending();
            await plugin.getSettingsManager().updateSettings({ ...SIGNED_OUT_LICENSE_SETTINGS });
            tabInstance.refreshAccountSection();
          } finally {
            button.setDisabled(false).setButtonText("Deactivate");
          }
        });
    });
    statusSetting.addExtraButton((button) => {
      button
        .setIcon("external-link")
        .setTooltip("Manage account")
        .onClick(() => void openExternalUrl(SYSTEMSCULPT_WEBSITE.BILLING, ownerWindow));
    });
  } else if (signedInWithoutPlan) {
    statusSetting.addButton((button) => {
      button
        .setButtonText("Choose a plan")
        .setCta()
        .onClick(() => {
          UpgradePlanModal.openOnce(plugin);
        });
    });
    statusSetting.addButton((button) => {
      // Re-runs the browser connect; after a purchase the exchange returns
      // the account's license key.
      button
        .setButtonText("Sync license")
        .onClick(() => void beginConnect(button, "sign-in"));
    });
    statusSetting.addButton((button) => {
      button.setButtonText("Sign out").onClick(async () => {
        try {
          button.setDisabled(true).setButtonText("Working...");
          connectService.cancelPending();
          // Also drops a device token kept without a plan.
          await plugin.getSettingsManager().updateSettings({ ...SIGNED_OUT_LICENSE_SETTINGS });
          tabInstance.refreshAccountSection();
        } finally {
          button.setDisabled(false).setButtonText("Sign out");
        }
      });
    });
  } else {
    statusSetting.addButton((button) => {
      button
        .setButtonText("Sign in")
        .setCta()
        .onClick(() => void beginConnect(button, "sign-in"));
    });
    statusSetting.addButton((button) => {
      button
        .setButtonText("Sign up")
        .onClick(() => void beginConnect(button, "sign-up"));
    });
    if (hasSavedLicense) {
      statusSetting.addButton((button) => {
        button.setButtonText("Retry").onClick(async () => {
          try {
            button.setDisabled(true).setButtonText("Working...");
            await validateCurrentLicense();
          } finally {
            button.setDisabled(false).setButtonText("Retry");
          }
        });
      });
    }
    statusSetting.addButton((button) => {
      button
        .setButtonText("View plans")
        .onClick(() => void openExternalUrl(withPluginAttribution(SYSTEMSCULPT_WEBSITE.LICENSE, "account"), ownerWindow));
    });
  }

  if (pendingSignIn) {
    // The sign-in page asks for this code before it connects (connectUserCode.ts).
    const userCodeLine = root.createDiv({ cls: "setting-item-description", text: "The sign-in page will ask for your code." });
    void connectService.pendingUserCode().then((code) => {
      if (code) {
        userCodeLine.setText(`Enter this code on the sign-in page: ${code}`);
        userCodeLine.setAttr("data-testid", "account.user-code");
      }
    });
    createCatalogSetting(root, "account.browser-sign-in")
      .addButton((button) => {
        button.setButtonText("Open the sign-in page again").onClick(async () => {
          button.setDisabled(true);
          try {
            if (connectService.hasPendingRequest()) {
              if (!await connectService.reopen(ownerWindow)) {
                new Notice("Couldn't open your browser. Your existing connection code still works.");
              }
            } else {
              await beginConnect(button, "sign-in");
            }
          } finally {
            button.setDisabled(false);
          }
        });
      });
    const codeSetting = createCatalogSetting(root, "account.connection-code");
    let codeInput: TextComponent | null = null;
    let submitCode: (() => Promise<void>) | null = null;
    codeSetting.addText((text) => {
      codeInput = text;
      text.setPlaceholder("Paste code");
      tabInstance.registerListener(text.inputEl, "keydown", (event: KeyboardEvent) => {
        if (event.key !== "Enter" || !submitCode) return;
        event.preventDefault();
        void submitCode();
      });
    });
    codeSetting.addButton((button) => {
      button.setButtonText("Complete sign-in").setCta();
      submitCode = async () => {
        const value = (codeInput?.getValue() || "").trim();
        if (!value) {
          new Notice("Paste the connection code from your browser first.");
          return;
        }
        // The outcome replaces this section through the shared sign-in result.
        button.setDisabled(true).setButtonText("Signing in…");
        await connectService.submitManualCode(value);
        if (button.buttonEl.isConnected) button.setDisabled(false).setButtonText("Complete sign-in");
      };
      button.onClick(() => void submitCode?.());
    });
    codeSetting.addButton((button) => {
      button.setButtonText("Cancel").onClick(() => {
        connectService.cancelPending();
        void tabInstance.refreshAccountSection();
      });
    });
  }

  const licenseSetting = createCatalogSetting(root, "account.license-key")
    .setDesc(
      hasSavedLicense
        ? "Key saved. Enter a new one to replace it."
        : "Enter a license key to activate SystemSculpt."
    );

  let licenseInput: TextComponent | null = null;
  let submitLicense: (() => Promise<void>) | null = null;
  let licenseActionInFlight = false;
  licenseSetting.addText((text) => {
    licenseInput = text;
    text
      .setPlaceholder(hasSavedLicense ? "Saved key ••••••••" : "Paste your license key")
      .setValue("");
    text.inputEl.type = "password";
    tabInstance.registerListener(text.inputEl, "keydown", (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !submitLicense) return;
      event.preventDefault();
      void submitLicense();
    });
  });

  licenseSetting.addButton((button) => {
    const idleLabel = hasSavedLicense ? "Replace" : "Activate";
    button.setButtonText(idleLabel).setCta();
    submitLicense = async () => {
      if (!licenseInput || licenseActionInFlight) return;
      licenseActionInFlight = true;
      const currentValue = (licenseInput.getValue() || "").trim();
      const priorLicenseState = {
        licenseKey: plugin.settings.licenseKey,
        licenseValid: plugin.settings.licenseValid === true,
      };

      try {
        button.setDisabled(true);
        button.setButtonText("Working...");
        if (!currentValue) {
          new Notice("Enter a license key first.");
          return;
        }

        await plugin.getSettingsManager().updateSettings({ licenseKey: currentValue });
        // A typed key is checked, never used to sign the saved account out.
        const result = await validateCurrentLicense({ enteredKey: true });
        if (result.outcome !== "valid" && (priorLicenseState.licenseKey || result.outcome === "rejected")) {
          await plugin.getSettingsManager().updateSettings(priorLicenseState);
        } else if (result.outcome === "unavailable") {
          // Keep a first activation's key so the Retry action remains available
          // after a temporary outage. Existing active keys are restored above.
          await plugin.getSettingsManager().updateSettings({ licenseValid: false });
          tabInstance.refreshAccountSection();
        }
      } catch {
        await plugin.getSettingsManager().updateSettings(priorLicenseState).catch(() => undefined);
        new Notice("Unable to update license. Try again.");
      } finally {
        licenseInput.setValue("");
        licenseActionInFlight = false;
        button.setDisabled(false);
        button.setButtonText(idleLabel);
      }
    };
    button.onClick(() => submitLicense?.());
  });

  if (isProActive && (plugin.settings.licenseKey || "").trim().length > 0) {
    const creditsSetting = createCatalogSetting(root, "account.credits").setDesc("Fetching credits balance…");
    const aiService = SystemSculptService.getInstance(plugin);

    const formatDate = (iso: string): string => {
      if (!iso) return "unknown";
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return "unknown";
      try {
        return new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }).format(date);
      } catch {
        return date.toISOString().slice(0, 10);
      }
    };

    const formatUsd = (cents: number): string => {
      const normalizedCents = Number.isFinite(cents) ? Math.max(0, Math.floor(cents)) : 0;
      try {
        return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(
          normalizedCents / 100
        );
      } catch {
        return `$${(normalizedCents / 100).toFixed(2)}`;
      }
    };

    let purchaseUrl: string | null = null;
    let annualUpgradeOffer: {
      amountSavedCents: number;
      percentSaved: number;
      checkoutUrl: string;
    } | null = null;
    let internalQa = false;
    let refreshAnnualUpgradeButton: (() => void) | null = null;
    let refreshBuyCreditsButton: (() => void) | null = null;

    const syncCredits = async () => {
      try {
        creditsSetting.setDesc("Fetching credits balance…");
        tabInstance.invalidateSearchIndex();
        const balance = await aiService.credits.readBalance();
        if (
          (
            balance.usageClass === "master_auth"
            || (balance.availableUnreserved ?? balance.totalRemaining) > 0
          )
          && plugin.embeddingsManager?.isSuspended()
        ) {
          void Promise.resolve(plugin.embeddingsManager.resumeProcessing("funding")).catch(() => undefined);
        }
        renderStatus(balance);
        internalQa = balance.usageClass === "master_auth";
        if (internalQa) {
          purchaseUrl = null;
          annualUpgradeOffer = null;
          creditsSetting
            .setName("Usage mode")
            .setDesc(
              "Internal testing. No credits used.",
            );
          refreshAnnualUpgradeButton?.();
          refreshBuyCreditsButton?.();
          return;
        }
        creditsSetting.setName("Credits");
        purchaseUrl = balance.purchaseUrl;
        annualUpgradeOffer =
          balance.billingCycle === "monthly" &&
          balance.annualUpgradeOffer &&
          Number.isFinite(balance.annualUpgradeOffer.amountSavedCents) &&
          balance.annualUpgradeOffer.amountSavedCents > 0 &&
          typeof balance.annualUpgradeOffer.checkoutUrl === "string" &&
          balance.annualUpgradeOffer.checkoutUrl.trim().length > 0
            ? {
                amountSavedCents: Math.floor(balance.annualUpgradeOffer.amountSavedCents),
                percentSaved: Math.max(0, Math.floor(balance.annualUpgradeOffer.percentSaved)),
                checkoutUrl: balance.annualUpgradeOffer.checkoutUrl.trim(),
              }
            : null;
        const annualSavingsSuffix = annualUpgradeOffer
          ? ` Switch to annual to save ${formatUsd(annualUpgradeOffer.amountSavedCents)} per year${
              annualUpgradeOffer.percentSaved > 0 ? ` (${annualUpgradeOffer.percentSaved}%)` : ""
            }.`
          : "";
        const heldInFlight = balance.heldInFlight ?? 0;
        const availableUnreserved = balance.availableUnreserved ?? balance.totalRemaining;
        if (isStarterBalance(balance)) {
          // Starter credits are a one-time grant: no monthly allowance or reset.
          creditsSetting.setDesc(
            `Available: ${formatCredits(availableUnreserved)} starter credits.${
              heldInFlight > 0 ? ` Held in current requests: ${formatCredits(heldInFlight)} credits.` : ""
            }`
          );
          const lead = starterOfferLead(balance);
          if (lead) {
            // The Monthly offer once half the starter credits are used (T-4520, T-4652).
            const line = creditsSetting.descEl.createDiv({
              cls: "ss-account-credits-offer",
              text: `${lead} `,
              attr: { "data-testid": "settings.account.credits-offer" },
            });
            const link = line.createEl("a", { text: MONTHLY_OFFER_LINE, href: "#" });
            link.addEventListener("click", (event) => {
              event.preventDefault();
              void openExternalUrl(withPluginAttribution(SYSTEMSCULPT_WEBSITE.MONTHLY_LOW_CREDITS, "account"), ownerWindow);
            });
          }
          refreshAnnualUpgradeButton?.();
          refreshBuyCreditsButton?.();
          return;
        }
        creditsSetting.setDesc(
          `Available: ${formatCredits(availableUnreserved)} credits. Held in current requests: ${formatCredits(
            heldInFlight
          )} credits. Total balance: ${formatCredits(balance.totalRemaining)} credits (Included ${formatCredits(
            balance.includedRemaining
          )}/${formatCredits(balance.includedPerMonth)}, Add-on ${formatCredits(
            balance.addOnRemaining
          )}). Resets ${formatDate(balance.cycleEndsAt)}.${annualSavingsSuffix}`
        );
        if (needsPaymentFix(balance)) {
          // A failed renewal fixes its card on the existing plan (T-5348).
          const line = creditsSetting.descEl.createDiv({
            cls: "ss-account-credits-offer",
            text: `${PAYMENT_FIX_LEAD} `,
            attr: { "data-testid": "settings.account.payment-fix" },
          });
          const link = line.createEl("a", { text: PAYMENT_FIX_LINK, href: "#" });
          link.addEventListener("click", (event) => {
            event.preventDefault();
            void openBillingPortal(aiService, ownerWindow);
          });
        }
        refreshAnnualUpgradeButton?.();
        refreshBuyCreditsButton?.();
      } catch {
        annualUpgradeOffer = null;
        refreshAnnualUpgradeButton?.();
        refreshBuyCreditsButton?.();
        creditsSetting.setDesc("Couldn't load credits. Try again.");
      } finally {
        tabInstance.invalidateSearchIndex();
      }
    };

    creditsSetting.addButton((button) => {
      button.setButtonText("Details").onClick(async () => {
        await plugin.openCreditsBalanceModal({
          settingsTab: "account",
        });
      });
    });

    creditsSetting.addButton((button) => {
      button.setButtonText("Refresh").onClick(async () => {
        await syncCredits();
      });
    });

    creditsSetting.addButton((button) => {
      const applyState = () => {
        const enabled = !!annualUpgradeOffer?.checkoutUrl;
        button.buttonEl.style.display = enabled ? "" : "none";
        button.setDisabled(!enabled);
        if (enabled && annualUpgradeOffer) {
          button.setTooltip(`Save ${formatUsd(annualUpgradeOffer.amountSavedCents)} per year`);
        } else {
          button.setTooltip("Available for monthly subscriptions");
        }
      };
      refreshAnnualUpgradeButton = applyState;
      button.setButtonText("Switch to annual").onClick(() => {
        if (!annualUpgradeOffer?.checkoutUrl) {
          new Notice("Annual upgrade isn't available for this account.");
          return;
        }
        void openExternalUrl(withPluginAttribution(annualUpgradeOffer.checkoutUrl, "account"), ownerWindow);
      });
      applyState();
    });

    creditsSetting.addButton((button) => {
      const applyState = () => {
        button.buttonEl.style.display = internalQa ? "none" : "";
        button.setDisabled(internalQa);
      };
      refreshBuyCreditsButton = applyState;
      button
        .setButtonText("Buy credits")
        .onClick(() => {
          if (internalQa) return;
          void openExternalUrl(withPluginAttribution(purchaseUrl || SYSTEMSCULPT_WEBSITE.LICENSE, "account"), ownerWindow);
        });
      applyState();
    });

    void syncCredits();
  }

  const managedDataSetting = createCatalogSetting(root, "account.ai-data").setDesc("");
  managedDataSetting.descEl.append("AI features send request content to SystemSculpt. See ");
  const termsLink = managedDataSetting.descEl.createEl("a");
  termsLink.href = SYSTEMSCULPT_LEGAL_URLS.TERMS;
  termsLink.target = "_blank";
  termsLink.rel = "noopener noreferrer";
  termsLink.textContent = "Terms";
  const privacyLink = managedDataSetting.descEl.createEl("a");
  privacyLink.href = SYSTEMSCULPT_LEGAL_URLS.PRIVACY;
  privacyLink.target = "_blank";
  privacyLink.rel = "noopener noreferrer";
  privacyLink.textContent = "Privacy";
  managedDataSetting.descEl.append(termsLink, " and ", privacyLink, ".");
}

/**
 * The latest sign-in result under the Account row. A plan-less account needs
 * no line: the row itself says it is signed in without a plan.
 */
function renderConnectOutcome(descEl: HTMLElement, outcome: ConnectOutcome | null): void {
  if (!outcome || outcome.kind === "no-license") return;
  const text = outcome.kind === "error"
    ? CONNECT_ERROR_COPY[outcome.reason]
    : outcome.licenseValid
      ? [signedInLine(outcome.email), creditsReadyLine(outcome)].filter(Boolean).join(" ")
      : `${signedInLine(outcome.email)} ${LICENSE_CONFIRMING_COPY}`;
  descEl.createDiv({
    cls: `ss-account-connect-result${outcome.kind === "error" ? " is-error" : ""}`,
    text,
    attr: { role: "status", "data-testid": "settings.account.connect-result" },
  });
}
