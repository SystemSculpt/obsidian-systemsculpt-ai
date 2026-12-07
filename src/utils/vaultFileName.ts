import { replaceControlCharacters } from "./characterValidation";


const UNSAFE_RUN = / *(?:[<>:"/\\|?*#^[\]]+ *)+/g;

const WINDOWS_RESERVED_STEM = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

const TRAILING_EXTENSION = /^(.*[^.\s])(\.[A-Za-z0-9]{1,16})$/s;

const MAX_VAULT_FILE_NAME_BYTES = 200;

export type SafeVaultFileNameOptions = {
  fallback?: string;
  replacement?: string;
  maxBytes?: number;
};

const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).byteLength;
}

function replaceUnsafeRuns(value: string, replacement: string): string {
  return value.replace(UNSAFE_RUN, (run) => {
    const spaced = run.startsWith(" ") || run.endsWith(" ");
    if (!replacement.trim()) return spaced ? " " : replacement;
    return `${run.startsWith(" ") ? " " : ""}${replacement}${run.endsWith(" ") ? " " : ""}`;
  });
}

function trimEdges(value: string): string {
  return value.replace(/^[\s.]+/u, "").replace(/[\s.]+$/u, "");
}

function avoidReservedStem(value: string): string {
  const dot = value.indexOf(".");
  const stem = dot < 0 ? value : value.slice(0, dot);
  if (!WINDOWS_RESERVED_STEM.test(stem.trimEnd())) return value;
  return `${stem.trimEnd()}_${dot < 0 ? "" : value.slice(dot)}`;
}

function truncateToBytes(value: string, maxBytes: number): string {
  if (utf8Length(value) <= maxBytes) return value;
  let result = "";
  let used = 0;
  for (const character of value) {
    const size = utf8Length(character);
    if (used + size > maxBytes) break;
    result += character;
    used += size;
  }
  return result;
}

function sanitizeStem(value: string, replacement: string): string {
  const visible = replaceControlCharacters(value.replace(/[\t\n\v\f\r]+/g, " "), "?", true);
  return trimEdges(replaceUnsafeRuns(visible, replacement));
}

export function toSafeVaultFileName(
  name: string,
  options: SafeVaultFileNameOptions = {},
): string {
  const fallback = options.fallback ?? "Untitled";
  const replacement = options.replacement ?? " ";
  const maxBytes = Math.max(16, Math.floor(options.maxBytes ?? MAX_VAULT_FILE_NAME_BYTES));
  const raw = String(name ?? "");

  const extensionMatch = TRAILING_EXTENSION.exec(raw);
  const extension = extensionMatch ? extensionMatch[2] : "";
  let stem = sanitizeStem(extensionMatch ? extensionMatch[1] : raw, replacement);
  if (!stem) {
    if (!fallback) return "";
    stem = fallback;
  }

  let safe = avoidReservedStem(`${stem}${extension}`);
  if (utf8Length(safe) > maxBytes) {
    const room = Math.max(1, maxBytes - utf8Length(extension));
    const shortened = trimEdges(truncateToBytes(safe.slice(0, safe.length - extension.length), room));
    safe = avoidReservedStem(`${shortened || fallback || "Untitled"}${extension}`);
  }
  return safe;
}
