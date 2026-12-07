
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(timestampMs: number): number {
  const date = new Date(timestampMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function daysBefore(timestampMs: number, nowMs: number): number {
  return Math.round((startOfDay(nowMs) - startOfDay(timestampMs)) / DAY_MS);
}

export function chatHistoryGroup(
  timestampMs: number,
  favorite: boolean,
  nowMs: number,
  locale?: string,
): string {
  if (favorite) return "Favorites";
  const days = daysBefore(timestampMs, nowMs);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  const date = new Date(timestampMs);
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return date.toLocaleDateString(locale, sameYear ? { month: "long" } : { month: "long", year: "numeric" });
}

export function chatHistoryTime(timestampMs: number, nowMs: number, locale?: string): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const date = new Date(timestampMs);
  const days = daysBefore(timestampMs, nowMs);
  if (days <= 0) {
    const minutes = Math.max(0, Math.floor((nowMs - timestampMs) / 60_000));
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h`;
  }
  if (days === 1) return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (days < 7) return date.toLocaleDateString(locale, { weekday: "short" });
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return date.toLocaleDateString(
    locale,
    sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
  );
}

export function chatHistoryFullTime(timestampMs: number, locale?: string): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  return new Date(timestampMs).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
