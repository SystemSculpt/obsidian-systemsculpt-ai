import {
  STUDIO_FILL_TEXT_ALIGNS,
  STUDIO_FILL_TEXT_STYLES,
  type StudioFillTextAlign,
  type StudioFillTextStyle,
} from "./StudioFillText";
import type { StudioJsonValue } from "./types";

export type StudioFillTextLook = {
  style: StudioFillTextStyle;
  align: StudioFillTextAlign;
  color: string | null;
};

const CONFIG_KEYS: Readonly<Record<keyof StudioFillTextLook, string>> = {
  style: "textStyle",
  align: "textAlign",
  color: "textColor",
};

function readChoice<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  const candidate = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (choices as readonly string[]).includes(candidate) ? (candidate as T) : fallback;
}

export function readStudioFillTextLook(config: Record<string, unknown>): StudioFillTextLook {
  const color = config[CONFIG_KEYS.color];
  const hex = typeof color === "string" ? color.trim().toLowerCase() : "";
  return {
    style: readChoice(config[CONFIG_KEYS.style], STUDIO_FILL_TEXT_STYLES, "plain"),
    align: readChoice(config[CONFIG_KEYS.align], STUDIO_FILL_TEXT_ALIGNS, "center"),
    color: /^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(hex) ? hex : null,
  };
}

export function studioFillTextLookConfig(
  change: Partial<StudioFillTextLook>
): Array<[key: string, value: StudioJsonValue]> {
  return (Object.keys(change) as Array<keyof StudioFillTextLook>).map((part) => [
    CONFIG_KEYS[part],
    change[part] ?? "",
  ]);
}
