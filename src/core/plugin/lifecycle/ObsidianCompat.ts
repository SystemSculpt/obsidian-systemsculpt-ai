import { compareNumericVersions, parseNumericVersion } from "../../../utils/semver";

export const MINIMUM_OBSIDIAN_VERSION = "1.7.2";

export interface ObsidianCompatResult {
  supported: boolean;
  currentVersion: string;
  minimumVersion: string;
}

export function checkObsidianCompatibility(
  currentVersion: string | undefined | null,
  minimumVersion: string = MINIMUM_OBSIDIAN_VERSION,
): ObsidianCompatResult {
  const current = typeof currentVersion === "string" ? currentVersion : "";
  if (!parseNumericVersion(current)) {
    return { supported: true, currentVersion: current, minimumVersion };
  }
  return {
    supported: compareNumericVersions(current, minimumVersion) >= 0,
    currentVersion: current,
    minimumVersion,
  };
}
