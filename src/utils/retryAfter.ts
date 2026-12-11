type RetryAfterOptions = Readonly<{
  now?: number;
  payload?: Record<string, unknown>;
}>;

function delayMs(value: unknown, now: number): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0
      ? Math.ceil(Math.min(Number.MAX_VALUE, value * 1_000))
      : undefined;
  }
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.ceil(Math.min(Number.MAX_VALUE, Number(raw) * 1_000));
  }
  if (!/^[a-z]{3}(?:,|[a-z]+,| )/i.test(raw)) return undefined;
  const date = /^[a-z]{3} [a-z]{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/i.test(raw)
    ? `${raw} GMT`
    : raw;
  const at = Date.parse(date);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

export function parseRetryAfterMs(
  header: string | null,
  { now = Date.now(), payload }: RetryAfterOptions = {},
): number | undefined {
  return delayMs(header, now)
    ?? delayMs(payload?.retry_after_seconds, now)
    ?? delayMs(payload?.retry_after, now);
}
