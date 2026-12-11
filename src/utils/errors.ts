export const ERROR_CODES = {
  INVALID_LICENSE: "INVALID_LICENSE",
  LICENSE_EXPIRED: "LICENSE_EXPIRED",
  LICENSE_DISABLED: "LICENSE_DISABLED",
  PRO_REQUIRED: "PRO_REQUIRED",

  MODEL_UNAVAILABLE: "MODEL_UNAVAILABLE",
  MODEL_REQUEST_ERROR: "MODEL_REQUEST_ERROR",

  STREAM_ERROR: "STREAM_ERROR",
  INVALID_RESPONSE: "INVALID_RESPONSE",
  NO_IMAGE: "NO_IMAGE",

  FILE_NOT_FOUND: "FILE_NOT_FOUND",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  UNSUPPORTED_FORMAT: "UNSUPPORTED_FORMAT",
  PROCESSING_ERROR: "PROCESSING_ERROR",

  NETWORK_ERROR: "NETWORK_ERROR",
  TIMEOUT_ERROR: "TIMEOUT_ERROR",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  RATE_LIMIT_ERROR: "RATE_LIMIT_ERROR",

  UNKNOWN_ERROR: "UNKNOWN_ERROR",
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",

  INSUFFICIENT_CREDITS: "INSUFFICIENT_CREDITS",
  TURN_IN_FLIGHT: "TURN_IN_FLIGHT",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function toError(reason: unknown, fallbackMessage = "Operation failed."): Error {
  if (reason instanceof Error) return reason;
  const error = new Error(
    typeof reason === "string" && reason.trim() ? reason : fallbackMessage,
  ) as Error & { cause?: unknown };
  error.cause = reason;
  return error;
}

export function isMissingPathError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { code?: unknown }).code === "ENOENT") return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /ENOENT|not found|does not exist|doesn't exist/i.test(message);
}

export class SystemSculptError extends Error {
  constructor(
    message: string,
    public code: ErrorCode = ERROR_CODES.UNKNOWN_ERROR,
    public statusCode: number = 500,
    public metadata?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SystemSculptError";
  }
}

export const PLAN_REQUIRED_MESSAGE =
  "Start free with 500 credits, or choose a plan.";

export function planRequiredError(feature: string): SystemSculptError {
  return new SystemSculptError(
    `${feature} needs an active SystemSculpt plan. ${PLAN_REQUIRED_MESSAGE}`,
    ERROR_CODES.PRO_REQUIRED,
    401,
  );
}

const PLAN_ACCESS_CODES = new Set<string>([
  ERROR_CODES.PRO_REQUIRED,
  ERROR_CODES.INVALID_LICENSE,
  ERROR_CODES.LICENSE_EXPIRED,
  ERROR_CODES.LICENSE_DISABLED,
  "license_required",
  "license_rejected",
]);

export function isPlanAccessError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && PLAN_ACCESS_CODES.has(code);
}

export const CREDITS_REQUIRED_MESSAGE = "Not enough credits. Add more to continue.";

const CREDITS_REQUIRED_CODES = new Set<string>([
  ERROR_CODES.INSUFFICIENT_CREDITS,
  "insufficient_credits",
  "out_of_credits",
  "payment_required",
]);

export function isCreditsRequiredError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const { code, status } = current as { code?: unknown; status?: unknown };
    if (typeof code === "string" && CREDITS_REQUIRED_CODES.has(code)) return true;
    if (status === 402) return true;
    const wrapper = current as { originalError?: unknown; cause?: unknown };
    current = wrapper.originalError ?? wrapper.cause;
  }
  return false;
}
