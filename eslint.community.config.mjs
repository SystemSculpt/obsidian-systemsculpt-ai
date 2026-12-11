import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export const communityScanIgnores = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/pkg/**",
  "**/test-vault/**",
  "**/.pnpm-store/**",
  "**/.obsidian/**",
  "**/automation/**",
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/testUtils/**",
  "**/e2e-tests/**",
  "**/mocks/**",
  "**/__mocks__/**",
  "**/scripts/**",
  "**/docs/**",
  "**/i18n/**",
  "**/i18next/**",
  "**/locale/**",
  "**/locales/**",
  "**/translations/**",
  "**/l10n/**",
  "**/*.test.*",
  "**/*.tests.*",
  "**/*.spec.*",
  "**/*.specs.*",
  "**/*.cjs",
  "**/*.mjs",
  "**/*.cts",
  "**/*.mts",
];

export const communityScan = [
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "obsidianmd/settings-tab/prefer-setting-definitions": "off",
      "obsidianmd/ui/sentence-case": [
        "warn",
        {
          ignoreRegex: ["^(Ask Approval|Full Access)$", "^Finding Claude Code or Codex…$", "Claude Code"],
          ignoreWords: ["SystemSculpt", "Studio", "OS", "SRT", "Finder", "CEO", "Codex", "API"],
        },
      ],
    },
  },
];

export default defineConfig(globalIgnores(communityScanIgnores), ...communityScan);
