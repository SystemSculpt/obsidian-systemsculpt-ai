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

  if (isPremium && displayName.toLowerCase().includes("daughter")) {
    status.greeting = `Welcome back, cherished family member ${displayName}! Your premium pro access is active.`;
  } else if (isPremium) {
    status.greeting = knownName
      ? `Welcome, ${knownName}. SystemSculpt Pro is active.`
      : "SystemSculpt Pro is active.";
  }

  return status;
}

export function isStarterBalance(balance: CreditsBalanceSnapshot | null | undefined): boolean {
  return !!balance && balance.usageClass !== "master_auth" && balance.includedCreditsEntitled === false
    && !balance.subscriptionStatus;
}

export function needsPaymentFix(balance: CreditsBalanceSnapshot | null | undefined): boolean {
  return balance?.subscriptionStatus === "past_due" || balance?.subscriptionStatus === "unpaid";
}

export const PAYMENT_FIX_LEAD = "Your last payment failed.";
export const PAYMENT_FIX_LINK = "Update your card";

export const SIGNED_OUT_LICENSE_SETTINGS: Readonly<Partial<SystemSculptSettings>> = Object.freeze({
  licenseKey: "",
  licenseValid: false,
  userEmail: "",
  userName: "",
  displayName: "",
  subscriptionStatus: "",
  lastValidated: 0,
});

export const LICENSE_SIGNED_OUT_LINE = "Your license key was replaced or removed, so you were signed out. Sign in again.";
export const LICENSE_SIGNED_OUT_NOTICE = "Your SystemSculpt license key was replaced or removed, so you were signed out. Sign in again in Account settings.";

export const DEVICE_SIGNED_OUT_LINE = "This device was signed out of SystemSculpt. Sign in again.";
export const DEVICE_SIGNED_OUT_NOTICE = "This device was signed out of SystemSculpt. Sign in again in Account settings.";

const DEVICE_TOKEN = /^sst_[0-9a-f]{64}$/;

export function isDeviceToken(credential: string | undefined): boolean {
  return DEVICE_TOKEN.test((credential ?? "").trim());
}

const LOW_CREDITS_OFFER_THRESHOLD = 100;
const STARTER_OFFER_THRESHOLD = 250;
export const MONTHLY_OFFER_LINE = "$9 a month for 10,000 credits every month";

function starterAvailable(balance: CreditsBalanceSnapshot | null | undefined): number | null {
  if (!balance || !isStarterBalance(balance)) return null;
  const available = Math.min(balance.availableUnreserved ?? balance.totalRemaining, balance.totalRemaining);
  return Number.isFinite(available) ? available : null;
}

function starterCreditsOffer(balance: CreditsBalanceSnapshot | null | undefined): "low" | "out" | "half" | null {
  const available = starterAvailable(balance);
  if (available === null) return null;
  if (available <= 0) return "out";
  if (available < LOW_CREDITS_OFFER_THRESHOLD) return "low";
  return available < STARTER_OFFER_THRESHOLD ? "half" : null;
}

export function starterOfferLead(balance: CreditsBalanceSnapshot | null | undefined): string | null {
  const offer = starterCreditsOffer(balance);
  if (offer === "out") return "Out of credits.";
  if (offer === "low") return "Running low on credits.";
  if (offer === "half") return `${Math.floor(starterAvailable(balance) ?? 0)} starter credits left.`;
  return null;
}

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
