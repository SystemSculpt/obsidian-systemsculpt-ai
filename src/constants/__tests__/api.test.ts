/** @jest-environment node */
import {
  API_BASE_URL,
  SYSTEMSCULPT_API_ENDPOINTS,
  SYSTEMSCULPT_API_HEADERS,
} from "../api";

describe("managed API constants", () => {
  it("defaults define-less test hosts to the canonical production base", () => {
    expect(API_BASE_URL).toBe("https://systemsculpt.com/api/plugin");
  });

  it("exposes only current billing and credits endpoints", () => {
    expect(SYSTEMSCULPT_API_ENDPOINTS).toEqual({
      BILLING: { PORTAL: "/billing/portal" },
      CREDITS: { BALANCE: "/credits/balance", USAGE: "/credits/usage" },
    });
  });

  it("adds the managed license key to standard headers", () => {
    expect(SYSTEMSCULPT_API_HEADERS.WITH_LICENSE("license-key")).toMatchObject({
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-SystemSculpt-Client": "obsidian-plugin",
      "x-license-key": "license-key",
    });
  });
});
