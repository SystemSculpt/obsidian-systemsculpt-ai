#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalizeLineEndings } from "./platform-portability.mjs";
import { createRepositoryScopedGitEnvironment } from "./repository-git.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const sourceDir = path.join(__dirname, "git-hooks");
let targetDir = null;
try {
  const resolved = execFileSync("git", ["rev-parse", "--git-path", "hooks"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: createRepositoryScopedGitEnvironment(),
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  targetDir = path.isAbsolute(resolved) ? resolved : path.resolve(repoRoot, resolved);
} catch {
}

if (!targetDir || !fs.existsSync(targetDir)) {
  process.exit(0);
}

const SENTINEL = "# installed-by: install-git-hooks.mjs";

for (const entry of fs.readdirSync(sourceDir)) {
  const src = path.join(sourceDir, entry);
  const dest = path.join(targetDir, entry);

  if (!fs.statSync(src).isFile()) continue;

  if (fs.existsSync(dest)) {
    const existing = fs.readFileSync(dest, "utf8");
    if (!existing.includes(SENTINEL)) {
      console.warn(`[git-hooks] Skipping ${entry} - custom hook already exists`);
      continue;
    }
  }

  const raw = normalizeLineEndings(fs.readFileSync(src, "utf8"));
  const shebangMatch = raw.match(/^(#!.*\n)/);
  const content = shebangMatch
    ? shebangMatch[1] + SENTINEL + "\n" + raw.slice(shebangMatch[0].length)
    : SENTINEL + "\n" + raw;
  fs.writeFileSync(dest, content, { mode: 0o755 });
  console.log(`[git-hooks] Installed ${entry}`);
}

for (const entry of fs.readdirSync(targetDir)) {
  const dest = path.join(targetDir, entry);
  try {
    if (fs.existsSync(path.join(sourceDir, entry)) || !fs.lstatSync(dest).isFile()) continue;
    if (!fs.readFileSync(dest, "utf8").includes(SENTINEL)) continue;
    fs.unlinkSync(dest);
    console.log(`[git-hooks] Removed obsolete ${entry}`);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
  }
}
