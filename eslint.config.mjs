import { defineConfig, globalIgnores } from "eslint/config";
import { builtinRules } from "eslint/use-at-your-own-risk";
import obsidianmd from "eslint-plugin-obsidianmd";
import { communityScan, communityScanIgnores } from "./eslint.community.config.mjs";


const recommendedRuleIds = [
  ...new Set(
    obsidianmd.configs.recommended.flatMap((config) =>
      Object.keys(config.rules ?? {}),
    ),
  ),
];

const nonObsidianRecommendedRules = Object.fromEntries(
  recommendedRuleIds
    .filter((ruleId) => !ruleId.startsWith("obsidianmd/"))
    .map((ruleId) => [ruleId, "off"]),
);

const BROWSER_DIALOGS = ["prompt", "confirm", "alert"];
const BROWSER_DIALOG_MESSAGE =
  "Browser dialogs are banned in runtime source. Use Studio view-native inputs or the shared prompt surface instead.";

const repositoryPolicy = {
  meta: { name: "systemsculpt-repository-policy" },
  rules: {
    "ui/sentence-case": obsidianmd.rules["ui/sentence-case"],
    "no-restricted-globals": builtinRules.get("no-restricted-globals"),
    "no-restricted-properties": builtinRules.get("no-restricted-properties"),
  },
};

export default defineConfig(
  globalIgnores([
    "node_modules",
    "dist",
    "coverage",
    "artifacts",
    "main.js",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "jest.config.cjs",
    "jest.integration.config.cjs",
    "jest.embeddings.config.cjs",
    "src/**/*.js",
    "src/tests/**",
    "src/**/__tests__/**",
    "src/**/*.test.ts",
    "src/**/*.test.tsx",
    "src/**/*.test.cts",
    "src/**/*.test.mts",
    "src/tests/mocks/**",
  ]),
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  ...obsidianmd.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx,cts,mts}"],
    plugins: {
      systemsculpt: repositoryPolicy,
    },
    rules: {
      ...nonObsidianRecommendedRules,
      "obsidianmd/ui/sentence-case": "off",
      "systemsculpt/ui/sentence-case": [
        "warn",
        {
          enforceCamelCaseLower: true,
          ignoreRegex: [
            "^(Ask Approval|Full Access)$",
            "^SystemSculpt/Studio$",
            "^SystemSculpt(?: API)?$",
            "^Finding Claude Code or Codex…$",
            "^SystemSculpt settings$",
            "Claude Code",
            "^Show a vim-style line number gutter",
            "^SRT subtitle file",
            "^Keep the Markdown/SRT picker visible",
          ],
          ignoreWords: ["SystemSculpt", "Studio", "OS", "SRT", "Finder", "CEO", "Codex", "API"],
        },
      ],
      "obsidianmd/no-nodejs-modules": "error",
      "obsidianmd/settings-tab/prefer-setting-definitions": "off",
      "systemsculpt/no-restricted-globals": [
        "error",
        ...BROWSER_DIALOGS.map((name) => ({ name, message: BROWSER_DIALOG_MESSAGE })),
      ],
      "systemsculpt/no-restricted-properties": [
        "error",
        ...["window", "globalThis"].flatMap((object) =>
          BROWSER_DIALOGS.map((property) => ({
            object,
            property,
            message: BROWSER_DIALOG_MESSAGE,
          })),
        ),
      ],
    },
  },
  {
    files: ["src/platform/desktopOnly.ts"],
    rules: {
      "obsidianmd/no-nodejs-modules": "off",
    },
  },
  {
    files: ["src/testing/**"],
    rules: {
      "systemsculpt/no-restricted-globals": "off",
      "systemsculpt/no-restricted-properties": "off",
    },
  },
  ...communityScan.map((config) => ({
    ...config,
    ignores: [...(config.ignores ?? []), ...communityScanIgnores],
  })),
);
