
export function parseNumericVersion(version: unknown): number[] | null {
  if (typeof version !== "string") return null;
  const trimmed = version.trim().replace(/^v/i, "");
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return null;
  const parts = trimmed.split(".").map((part) => parseInt(part, 10));
  return parts.every((n) => Number.isInteger(n) && n >= 0) ? parts : null;
}

export function compareNumericVersions(a: string, b: string): number {
  const partsA = parseNumericVersion(a);
  const partsB = parseNumericVersion(b);
  if (!partsA || !partsB) return 0;

  const length = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < length; i++) {
    const partA = i < partsA.length ? partsA[i] : 0;
    const partB = i < partsB.length ? partsB[i] : 0;
    if (partA > partB) return 1;
    if (partA < partB) return -1;
  }
  return 0;
}
