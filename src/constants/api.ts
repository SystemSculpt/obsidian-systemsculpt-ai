declare const __SYSTEMSCULPT_API_BASE_URL__: string | undefined;

function normalizeCompiledApiBaseUrl(value: string): string {
  const raw = value.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("The compiled SystemSculpt API base is invalid.");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
    || parsed.pathname !== "/api/plugin"
  ) {
    throw new Error("The compiled SystemSculpt API base is invalid.");
  }
  return raw;
}

const COMPILED_API_BASE_URL =
  typeof __SYSTEMSCULPT_API_BASE_URL__ === "string"
    ? __SYSTEMSCULPT_API_BASE_URL__
    : undefined;
if (COMPILED_API_BASE_URL === undefined) {
  throw new Error("The SystemSculpt API base was not compiled into this build.");
}

export const API_BASE_URL = normalizeCompiledApiBaseUrl(COMPILED_API_BASE_URL);

export const SYSTEMSCULPT_API_ENDPOINTS = {
  BILLING: {
    PORTAL: "/billing/portal",
  },
  CREDITS: {
    BALANCE: "/credits/balance",
    USAGE: "/credits/usage",
  },
} as const;

export const SYSTEMSCULPT_API_HEADERS = {
  DEFAULT: {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-SystemSculpt-Client": "obsidian-plugin",
  },
  WITH_LICENSE: (licenseKey: string) => ({
    ...SYSTEMSCULPT_API_HEADERS.DEFAULT,
    "x-license-key": licenseKey,
  }),
} as const;
