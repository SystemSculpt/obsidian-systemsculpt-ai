import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const source = fs.readFileSync(new URL("./check-plugin.mjs", import.meta.url), "utf8");
const jestRunner = fs.readFileSync(new URL("./jest.mjs", import.meta.url), "utf8");
const packageJson = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

test("package scripts preserve fast edit and exhaustive verification tiers", () => {
  assert.equal(
    packageJson.scripts.check,
    "node scripts/install-git-hooks.mjs && npm run check:plugin:fast",
  );
  assert.equal(
    packageJson.scripts["check:plugin:obsidian"],
    "npm run lint:obsidian && npm run lint:obsidian:meta",
  );
  assert.equal(
    packageJson.scripts["check:ci"],
    "npm run check:plugin && npm run check:knip && npm run test:mobile:ci && npm run test:chatview:critical "
      + "&& npm run test:unit:ci && npm run test:embeddings:ci "
      + "&& npm run test:integration:ci",
  );
  assert.equal(
    packageJson.scripts["check:compat"],
    "npm run check:plugin:fast -- --skip-lint && npm run test:chatview:compat "
      + "&& npm run test:local-agent:compat && npm run test:integration:ci",
  );
  assert.equal(
    packageJson.scripts["release:plugin"],
    "node scripts/release-plugin.mjs --require-clean --require-tag",
  );
  assert.match(packageJson.scripts["check:mobile"], /npm run test:mobile:interactions/);
  assert.match(packageJson.scripts["check:mobile"], /npm run test:mobile:bundle/);
  assert.equal(
    packageJson.scripts["test:unit:ci"],
    "node scripts/jest.mjs --strict-console --config jest.unit-ci.config.cjs --runInBand "
      + "--detectOpenHandles --openHandlesTimeout=1000 --randomize --showSeed",
  );
  assert.equal(
    packageJson.scripts["test:chatview:critical"],
    "node scripts/jest.mjs --strict-console --config jest.chatview-critical-risk.config.cjs "
      + "--detectOpenHandles --openHandlesTimeout=1000 --randomize --showSeed",
  );
  assert.equal(
    packageJson.scripts["test:chatview:compat"],
    "node scripts/jest.mjs --strict-console --config jest.chatview-critical-compat.config.cjs "
      + "--detectOpenHandles --openHandlesTimeout=1000 --randomize --showSeed",
  );
  assert.equal(
    packageJson.scripts["test:embeddings:ci"],
    "node scripts/jest.mjs --strict-console --config jest.embeddings.config.cjs --runInBand "
      + "--detectOpenHandles --openHandlesTimeout=1000 --randomize --showSeed",
  );
  assert.equal(
    packageJson.scripts["test:integration:ci"],
    "node scripts/jest.mjs --strict-console --config jest.integration.config.cjs --runInBand "
      + "--detectOpenHandles --openHandlesTimeout=1000 --randomize --showSeed",
  );
  assert.match(packageJson.scripts["test:leaks"], /--detectOpenHandles/);
});

test("fast plugin checks stay on the measured Obsidian-native tier", () => {
  assert.match(source, /const FAST_SCRIPT_TESTS = \[/);
  assert.match(source, /scripts\/test-changed\.test\.mjs/);
  assert.match(source, /scripts\/github-workflows\.test\.mjs/);
  assert.match(source, /scripts\/plugin-release-metadata\.test\.mjs/);
  assert.match(source, /scripts\/git-hooks\.test\.mjs/);
  assert.match(source, /scripts\/lint-css\.test\.mjs/);
  assert.match(source, /scripts\/module-ownership\.test\.mjs/);
  assert.match(source, /scripts\/eslint-config\.test\.mjs/);
  assert.match(source, /fast \? "check:plugin:obsidian" : "check:plugin:obsidian:ci"/);
  assert.match(source, /buildProductionPlugin/);
  assert.match(source, /if \(!fast\) \{/);

  const fullOnly = source.slice(source.indexOf("if (!fast)"));
  assert.match(fullOnly, /npm run check:types/);
  // check:ci no longer repeats test:release-script, so the release-script
  // contracts must run in the default plugin tier.
  for (const guard of [
    "scripts/mobile-compatibility.test.mjs",
    "scripts/build-provenance.test.mjs",
    "scripts/plugin-build-options.test.mjs",
    "scripts/plugin-artifacts.test.mjs",
    "scripts/release-plugin.test.mjs",
  ]) {
    assert.ok(source.includes(guard), `${guard} must run inside check:plugin`);
  }
  for (const guard of [
    "scripts/mobile-compatibility.test.mjs",
    "scripts/build-provenance.test.mjs",
    "scripts/plugin-artifacts.test.mjs",
    "scripts/release-plugin.test.mjs",
  ]) {
    assert.ok(
      source.indexOf(guard) > source.indexOf("const NORMAL_SCRIPT_TESTS"),
      `${guard} belongs to the default plugin tier`,
    );
  }
});

test("plugin check children never inherit Git repository routing", () => {
  assert.match(source, /const childEnvironment = createRepositoryScopedGitEnvironment\(\);/);
  assert.equal(source.match(/env: childEnvironment,/g)?.length, 2);
  assert.ok(
    source.indexOf("scripts/repository-git.test.mjs") > source.indexOf("const NORMAL_SCRIPT_TESTS"),
    "the inherited GIT_DIR regression runs in the default plugin tier",
  );
});

test("fast plugin checks include the live managed policy and exclude unbounded Jest work", () => {
  assert.match(source, /scripts\/check\/managed-only-policy\.test\.mjs/);
  assert.doesNotMatch(source, /scripts\/live-chat-smoke\.test\.mjs/);
  assert.doesNotMatch(source, /testing\/native/);
  assert.doesNotMatch(source, /jest\.config\.cjs --passWithNoTests/);
  assert.doesNotMatch(source, /findRelatedTests/);
  assert.doesNotMatch(source, /test:ui:focused/);

  const normalOnly = source.slice(source.indexOf("if (!fast)"));
  assert.match(normalOnly, /NORMAL_SCRIPT_TESTS/);
});

test("randomized Jest gates print a replayable seed before the child starts", () => {
  assert.match(jestRunner, /SYSTEMSCULPT_TEST_SEED/);
  assert.match(jestRunner, /randomInt\(-2147483648, 2147483648\)/);
  assert.ok(
    jestRunner.indexOf("console.log(`[tests] Jest seed:")
      < jestRunner.indexOf("const child = spawn"),
  );
  assert.doesNotMatch(jestRunner, /SYSTEMSCULPT_TEST_EVIDENCE_DIR|writeJsonEvidence/);
  assert.match(jestRunner, /nodeRequireInvocation\(preload, \[jestBin, \.\.\.jestArgs\]\)/);
  assert.doesNotMatch(jestRunner, /requireFlag|nextNodeOptions/);
});

test("failing plugin subgates always emit their captured diagnostic output", () => {
  assert.match(
    source,
    /console\.error\(failure\.stderr \|\| failure\.stdout \|\| "No diagnostic output\."\)/,
  );
  assert.doesNotMatch(source, /if \(verbose \|\| failure\.name === "css"\)/);
});

test("bundle checks always emit structured inspection and provenance sidecars", () => {
  assert.match(source, /writeArtifactInspectionEvidence/);
  assert.match(source, /writeBuildProvenance/);
  assert.match(source, /inspectPluginArtifacts/);
  assert.match(source, /kind: "ci-build"/);
  assert.match(source, /kind: "ci-build-failure"/);
});

test("focused Jest gates point at test files that exist", () => {
  // Jest silently skips a testMatch entry that matches nothing, so a renamed
  // or deleted suite would otherwise drop out of the gate without failing it.
  for (const configFile of [
    "jest.chatview-critical-risk.config.cjs",
    "jest.mobile-interactions.config.cjs",
  ]) {
    const config = require(path.join(root, configFile));
    for (const testPath of config.testMatch) {
      const relative = testPath.replace(/^<rootDir>\//, "");
      assert.equal(
        fs.existsSync(path.join(root, relative)),
        true,
        `${configFile} names a missing suite: ${testPath}`,
      );
    }
  }
});

test("source CI partitions cover every suite exactly once", () => {
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const escapedRoot = normalizedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const selected = (file) => {
    const config = require(path.join(root, file));
    const ignored = (config.testPathIgnorePatterns ?? []).map((pattern) =>
      new RegExp(pattern.replace(/<rootDir>/g, escapedRoot)));
    const paths = config.testMatch.flatMap((pattern) => [...fs.globSync(
      pattern.startsWith("<rootDir>/") ? pattern.slice("<rootDir>/".length) : `src/${pattern}`,
      { cwd: root },
    )]);
    return new Set(paths.map((filePath) => filePath.replace(/\\/g, "/"))
      .filter((filePath) => !ignored.some((pattern) => pattern.test(`${normalizedRoot}/${filePath}`))));
  };
  const configs = [
    "jest.unit-ci.config.cjs",
    "jest.embeddings.config.cjs",
    "jest.mobile-ci.config.cjs",
    "jest.chatview-critical-risk.config.cjs",
  ];
  const covered = new Set();
  for (const config of configs) {
    const suites = selected(config);
    assert.ok(suites.size > 0, `${config} must select tests`);
    for (const suite of suites) {
      assert.ok(!covered.has(suite), `${suite} is repeated by ${config}`);
      covered.add(suite);
    }
  }
  const ordinary = selected("jest.config.cjs");
  const embeddings = selected("jest.embeddings.config.cjs");
  assert.deepEqual([...ordinary].filter((file) => embeddings.has(file)), []);
  assert.deepEqual([...new Set([...ordinary, ...embeddings])].sort(), [...covered].sort());
  const expected = new Set([...fs.globSync("src/**/__tests__/**/*.test.ts", { cwd: root })]
    .map((filePath) => filePath.replace(/\\/g, "/")));
  assert.deepEqual([...covered].sort(), [...expected].sort());
});

test("Jest configs share transforms and setup without changing the bundle host", () => {
  const base = require(path.join(root, "jest.base.config.cjs"));
  for (const file of ["jest.config.cjs", "jest.embeddings.config.cjs"]) {
    const config = require(path.join(root, file));
    assert.equal(config.transform, base.transform);
    assert.equal(config.setupFilesAfterEnv, base.setupFilesAfterEnv);
    assert.equal(config.moduleNameMapper["^@/(.*)$"], base.moduleNameMapper["^@/(.*)$"]);
  }
  const integration = require(path.join(root, "jest.integration.config.cjs"));
  assert.equal(integration.transform, base.transform);
  assert.equal(integration.moduleNameMapper["^@/(.*)$"], base.moduleNameMapper["^@/(.*)$"]);
  // The built bundle's host takes the shared setup minus its Node module loader.
  assert.deepEqual(integration.setupFilesAfterEnv, [...base.setupFilesAfterEnv, "<rootDir>/testing/integration/host-setup.ts"]);
  assert.equal(integration.moduleNameMapper["^obsidian$"], "<rootDir>/testing/integration/mocks/obsidian-host.js");
  assert.ok(integration.transformIgnorePatterns.includes("<rootDir>/main\\.js$"));
  assert.match(packageJson.scripts["lint:community"], /--cache --cache-location \.cache\/eslint\/community\.cache/);
  assert.match(source, /if \(!skipLint\) \{/);
  // lint:obsidian runs the community scan in the same type-aware pass.
  assert.equal(packageJson.scripts["check:plugin:obsidian:ci"],
    "npm run lint:obsidian -- --no-cache && npm run lint:obsidian:meta -- --no-cache");
});

test("TypeScript and Jest resolve the source alias to the same tree", () => {
  const ts = require("typescript");
  const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const result = ts.resolveModuleName("@/constants/api", path.join(root, "src/main.ts"), parsed.options, ts.sys);
  assert.equal(path.normalize(result.resolvedModule.resolvedFileName), path.join(root, "src/constants/api.ts"));
  assert.equal(require(path.join(root, "jest.config.cjs")).moduleNameMapper["^@/(.*)$"], "<rootDir>/src/$1");
});

test("tests type-check against the declaration of the Obsidian mock Jest loads", () => {
  assert.match(packageJson.scripts["check:types"], /&& npm run check:types:tests$/);
  assert.match(packageJson.scripts["check:types:tests"], /^tsc -p tsconfig\.test\.json --noEmit /);
  const ts = require("typescript");
  const config = ts.readConfigFile(path.join(root, "tsconfig.test.json"), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  assert.ok(parsed.fileNames.some((file) => file.endsWith("/src/views/chatview/__tests__/agent-composer.test.ts")));
  assert.ok(parsed.fileNames.some((file) => file.endsWith("/testing/integration/bundle-load.test.ts")));
  const testFile = path.join(root, "src/__tests__/main-startup-phases.test.ts");
  const result = ts.resolveModuleName("obsidian", testFile, parsed.options, ts.sys);
  assert.equal(path.normalize(result.resolvedModule.resolvedFileName), path.join(root, "src/tests/mocks/obsidian.d.ts"));
  assert.equal(require(path.join(root, "jest.config.cjs")).moduleNameMapper["^obsidian$"], "<rootDir>/src/tests/mocks/obsidian.js");
});

test("dependency install scripts stay off and check installs the git hooks", () => {
  const npmrc = fs.readFileSync(new URL("../.npmrc", import.meta.url), "utf8");
  assert.match(npmrc, /^ignore-scripts=true$/m);
  assert.match(packageJson.scripts.check, /^node scripts\/install-git-hooks\.mjs && /);
});
