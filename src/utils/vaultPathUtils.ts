type VaultAdapterLike = {
  getFullPath?: (path: string) => string;
  basePath?: string;
};

type VaultPathOptions = {
  decodeUri?: boolean;
  trim?: boolean;
  preserveCharacters?: boolean;
  validateRelative?: {
    allowLeadingDot?: boolean;
    allowRepeatedSeparators?: boolean;
  };
};

export function normalizeVaultRelativePath(value: string, options: VaultPathOptions = {}): string {
  if (options.validateRelative && typeof value !== "string") {
    throw new Error("Invalid vault-relative directory path.");
  }
  let raw = String(value ?? "");
  if (options.trim !== false) raw = raw.trim();
  if (options.decodeUri) {
    for (let i = 0; i < 2 && /%[0-9A-Fa-f]{2}/.test(raw); i++) {
      try {
        const decoded = decodeURIComponent(raw);
        if (decoded === raw) break;
        raw = decoded;
      } catch {
        break;
      }
    }
  }
  raw = raw.replace(/\\/g, "/");
  if (options.validateRelative?.allowLeadingDot) raw = raw.replace(/^\.\//, "");
  raw = raw.replace(/\/+$/, "");
  if (options.validateRelative) {
    const invalidSegment = raw.split("/").some((part) =>
      part === "." || part === ".." || (!part && !options.validateRelative?.allowRepeatedSeparators),
    );
    if (!raw || raw.startsWith("/") || invalidSegment) {
      throw new Error("Invalid vault-relative directory path.");
    }
  }
  const normalized = raw.replace(/\/{2,}/g, "/").replace(/^\/+/, "");
  return options.preserveCharacters
    ? normalized
    : normalized.replace(/[\xA0\u{202F}]/gu, " ").normalize("NFC");
}

export function joinFilesystemPath(basePath: string, ...segments: string[]): string {
  const normalizedBasePath = String(basePath || "").trim();
  if (!normalizedBasePath) {
    return "";
  }

  const separator =
    normalizedBasePath.includes("\\") || /^[a-zA-Z]:/.test(normalizedBasePath) ? "\\" : "/";
  const normalizedSegments = segments
    .flatMap((segment) => normalizeVaultRelativePath(segment).split("/"))
    .filter(Boolean);
  if (normalizedSegments.length === 0) {
    return normalizedBasePath;
  }
  const trimmedBase = normalizedBasePath.replace(/[\\/]+$/, "");
  return `${trimmedBase}${separator}${normalizedSegments.join(separator)}`;
}

export function resolveAbsoluteVaultPath(adapterLike: unknown, vaultPath: string): string | null {
  const normalizedVaultPath = normalizeVaultRelativePath(vaultPath);
  if (!normalizedVaultPath) {
    return null;
  }

  const adapter = adapterLike as VaultAdapterLike | null;
  if (adapter && typeof adapter.getFullPath === "function") {
    try {
      const fullPath = adapter.getFullPath(normalizedVaultPath);
      if (typeof fullPath === "string" && fullPath.trim().length > 0) {
        return fullPath;
      }
    } catch {
      // Fall through to base path fallback.
    }
  }

  if (adapter && typeof adapter.basePath === "string" && adapter.basePath.trim().length > 0) {
    return joinFilesystemPath(adapter.basePath.replace(/[\\/]+$/, ""), normalizedVaultPath);
  }

  return null;
}

export function isAbsoluteFilesystemPath(path: string): boolean {
  const normalized = String(path || "").replace(/\\/g, "/");
  return normalized.startsWith("/") || /^[a-zA-Z]:\//.test(normalized);
}
