import { SystemSculptSettings } from "../types";
import type { CreditsBalanceSnapshot } from "../services/credits/HostedCreditsClient";

export interface PremiumUserStatus {
  isPremium: boolean;
  displayName: string;
  greeting?: string;
}

function knownNameOf(settings: SystemSculptSettings): string {
  return settings.displayName || settings.userName || settings.userEmail || "";
}

export function checkPremiumUserStatus(settings: SystemSculptSettings): PremiumUserStatus {
  const isPremium = settings.licenseValid === true;
  const knownName = knownNameOf(settings);
  const displayName = knownName || "User";

  let status: PremiumUserStatus = {
    isPremium,
    displayName,
  };

  // Generate personalized greeting for premium users
  if (isPremium && displayName.toLowerCase().includes("daughter")) {
    status.greeting = `Welcome back, cherished family member ${displayName}! Your premium pro access is active.`;
  } else if (isPremium) {
    // A license key alone carries no name, so most buyers have none here (T-4482).
    status.greeting = knownName
      ? `Welcome, ${knownName}. SystemSculpt Pro is active.`
      : "SystemSculpt Pro is active.";
  }

  return status;
}

/**
 * A free starter account: a valid key whose plan includes no monthly credits
 * and no plan subscription that can still bill. A failed renewal also earns
 * no included credits, so the plan status keeps it out (T-5348).
 */
export function isStarterBalance(balance: CreditsBalanceSnapshot | null | undefined): boolean {
  return !!balance && balance.usageClass !== "master_auth" && balance.includedCreditsEntitled === false
    && !balance.subscriptionStatus;
}

/** A plan whose renewal payment failed: the card is fixed in the billing portal, never with a second checkout (T-5348). */
export function needsPaymentFix(balance: CreditsBalanceSnapshot | null | undefined): boolean {
  return balance?.subscriptionStatus === "past_due" || balance?.subscriptionStatus === "unpaid";
}

export const PAYMENT_FIX_LEAD = "Your last payment failed.";
export const PAYMENT_FIX_LINK = "Update your card";

/**
 * What signing out of SystemSculpt clears: Deactivate in Account settings, and
 * the plugin itself when the server no longer knows the saved key.
 */
export const SIGNED_OUT_LICENSE_SETTINGS: Readonly<Partial<SystemSculptSettings>> = Object.freeze({
  licenseKey: "",
  licenseValid: false,
  userEmail: "",
  userName: "",
  displayName: "",
  subscriptionStatus: "",
  lastValidated: 0,
});

/**
 * Said after the plugin signs itself out of a key the server no longer knows,
 * such as one replaced from the dashboard: on the Account row, and as a notice
 * when it happens in the background.
 */
export const LICENSE_SIGNED_OUT_LINE = "Your license key was replaced or removed, so you were signed out. Sign in again.";
export const LICENSE_SIGNED_OUT_NOTICE = "Your SystemSculpt license key was replaced or removed, so you were signed out. Sign in again in Account settings.";

/** Said after this device's sign-in was revoked, or is not recognized (TRL-507). */
export const DEVICE_SIGNED_OUT_LINE = "This device was signed out of SystemSculpt. Sign in again.";
export const DEVICE_SIGNED_OUT_NOTICE = "This device was signed out of SystemSculpt. Sign in again in Account settings.";

const DEVICE_TOKEN = /^sst_[0-9a-f]{64}$/;

/**
 * A per-device sign-in token (TRL-507) rather than an account's license key.
 * Both are stored and sent the same way; only Account settings tell them apart.
 */
export function isDeviceToken(credential: string | undefined): boolean {
  return DEVICE_TOKEN.test((credential ?? "").trim());
}

/** Under this many available credits, a starter account is told it is running low (T-4520). */
const LOW_CREDITS_OFFER_THRESHOLD = 100;
/**
 * Under this many, half the 500-credit starter grant is used and the Monthly
 * offer shows (T-4652): 7 of 9 starter accounts that used hosted AI stopped
 * between 120 and 485 credits, so a 100-credit trigger never reached them.
 */
const STARTER_OFFER_THRESHOLD = 250;
export const MONTHLY_OFFER_LINE = "$9 a month for 10,000 credits every month";

function starterAvailable(balance: CreditsBalanceSnapshot | null | undefined): number | null {
  if (!balance || !isStarterBalance(balance)) return null;
  const available = Math.min(balance.availableUnreserved ?? balance.totalRemaining, balance.totalRemaining);
  return Number.isFinite(available) ? available : null;
}

/**
 * When a starter account should see the Monthly offer: "out" with nothing left
 * to spend, "low" under 100 credits (a hosted turn costs about 22), "half"
 * under 250, else null.
 */
function starterCreditsOffer(balance: CreditsBalanceSnapshot | null | undefined): "low" | "out" | "half" | null {
  const available = starterAvailable(balance);
  if (available === null) return null;
  if (available <= 0) return "out";
  if (available < LOW_CREDITS_OFFER_THRESHOLD) return "low";
  return available < STARTER_OFFER_THRESHOLD ? "half" : null;
}

/** The words before the Monthly offer link, or null when no offer shows. */
export function starterOfferLead(balance: CreditsBalanceSnapshot | null | undefined): string | null {
  const offer = starterCreditsOffer(balance);
  if (offer === "out") return "Out of credits.";
  if (offer === "low") return "Running low on credits.";
  if (offer === "half") return `${Math.floor(starterAvailable(balance) ?? 0)} starter credits left.`;
  return null;
}

/**
 * The Account row line for an active license. A valid key alone does not say
 * the plan: starter keys validate too (T-4527), so Pro is claimed only once the
 * balance shows a paid plan. An unknown balance gets a plan-neutral line; a
 * server too old to report entitlement keeps the Pro greeting.
 */
export function activeAccountLine(
  settings: SystemSculptSettings,
  balance: CreditsBalanceSnapshot | null | undefined,
  formatCredits: (value: number) => string = String,
): string {
  const knownName = knownNameOf(settings);
  if (!balance) return knownName ? `Welcome, ${knownName}.` : "License active.";
  if (isStarterBalance(balance)) {
    const left = Math.max(0, balance.availableUnreserved ?? balance.totalRemaining);
    const plan = `Free starter plan: ${formatCredits(left)} credits left.`;
    return knownName ? `Welcome, ${knownName}. ${plan}` : plan;
  }
  return checkPremiumUserStatus(settings).greeting || "Pro features enabled.";
}
