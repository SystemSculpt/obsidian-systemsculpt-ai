import type { ConnectErrorReason, ConnectOutcome } from "../services/AccountConnectService";
import { READY_PROMPT_LABEL } from "../chat/ReadyPrompt";

export const CONNECT_ERROR_COPY: Record<ConnectErrorReason, string> = {
  expired: "Sign-in expired. Try again.",
  "state-mismatch": "Couldn't verify sign-in. Try again.",
  "missing-code": "No code received. Paste the code from your browser.",
  network: "Can't reach SystemSculpt. Check your connection.",
  "invalid-code": "Code invalid or expired. Sign in again.",
  "rate-limited": "Too many tries. Wait a moment.",
  unavailable: "Sign-in is down. Try again soon.",
  unconfirmed: "Sign-in didn't finish. Try again.",
  "device-revoked": "This device was signed out. Sign in again.",
};

export const RETRYABLE_CONNECT_REASONS: ReadonlySet<ConnectErrorReason> = new Set([
  "expired",
  "state-mismatch",
  "invalid-code",
  "unconfirmed",
  "unavailable",
  "device-revoked",
]);

export const LICENSE_CONFIRMING_COPY =
  "Confirming your license…";

const NO_PLAN_COPY =
  "No active plan. Choose one to start.";

export function signedInLine(email: string | null): string {
  return email ? `Signed in as ${email}.` : "Signed in to SystemSculpt.";
}

const START_CHAT_LABEL = "Start a chat";

type FirstChatHost = Readonly<{
  readyPrompt: () => string | null;
  startHostedChat: (options?: Readonly<{ prompt?: string }>) => Promise<void>;
}>;

export function firstChatAction(host: FirstChatHost): Readonly<{ label: string; onSelect: () => void }> {
  const ready = host.readyPrompt() !== null;
  return {
    label: ready ? READY_PROMPT_LABEL : START_CHAT_LABEL,
    onSelect: () => {
      const prompt = ready ? host.readyPrompt() ?? undefined : undefined;
      void host.startHostedChat(prompt ? { prompt } : {});
    },
  };
}

export function creditsReadyLine(outcome: ConnectOutcome): string | null {
  if (outcome.kind !== "signed-in" || !outcome.licenseValid || !outcome.starterCredits) return null;
  return `${outcome.starterCredits.toLocaleString("en-US")} credits ready.`;
}

export function canStartHostedChat(outcome: ConnectOutcome): boolean {
  return outcome.kind === "signed-in" && outcome.licenseValid;
}

export function connectOutcomeMessage(outcome: ConnectOutcome): string {
  if (outcome.kind === "error") return CONNECT_ERROR_COPY[outcome.reason];
  const signedIn = outcome.email ? `Signed in to SystemSculpt as ${outcome.email}.` : "Signed in to SystemSculpt.";
  if (outcome.kind === "no-license") return `${signedIn} ${NO_PLAN_COPY}`;
  if (!outcome.licenseValid) return `${signedIn} ${LICENSE_CONFIRMING_COPY}`;
  const credits = creditsReadyLine(outcome);
  return credits ? `${signedIn} ${credits}` : signedIn;
}
