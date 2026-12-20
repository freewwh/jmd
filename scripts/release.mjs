#!/usr/bin/env node
// One-command release: bump version -> sync manifests -> commit -> tag -> push.
// Pushing the `vX.Y.Z` tag triggers .github/workflows/release.yml, which builds
// the Windows installer + portable zip and publishes them as a GitHub Release.
//
// Usage:
//   node scripts/release.mjs <patch|minor|major|X.Y.Z> [--no-push] [--dry-run]
//   npm run release:patch
//   npm run release:minor
//   npm run release:major

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
const bump = argv.find((arg) => !arg.startsWith("--"));
const dryRun = flags.has("--dry-run");
const noPush = flags.has("--no-push");

if (!bump || flags.has("--help")) {
  console.log("Usage: node scripts/release.mjs <patch|minor|major|X.Y.Z> [--no-push] [--dry-run]");
  process.exit(bump ? 0 : 1);
}

function run(command, args, { capture = false } = {}) {
  // On Windows only `npm` is a .cmd shim that needs a shell; git and node are
  // real executables. Running them through cmd.exe would mangle arguments
  // containing parentheses (e.g. the `chore(release): vX.Y.Z` commit message).
  const needsShell = process.platform === "win32" && command === "npm";
  return execFileSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    shell: needsShell,
  });
}

function computeNext(current, requested) {
  if (/^\d+\.\d+\.\d+$/.test(requested)) return requested;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) throw new Error(`current version is not plain semver: ${current}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (requested === "patch") return `${major}.${minor}.${patch + 1}`;
  if (requested === "minor") return `${major}.${minor + 1}.0`;
  if (requested === "major") return `${major + 1}.0.0`;
  throw new Error(`invalid version bump: ${requested} (use patch|minor|major|X.Y.Z)`);
}

const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const current = pkg.version;
let next;
try {
  next = computeNext(current, bump);
} catch (error) {
  console.error(`[release] ${error.message}`);
  process.exit(1);
}
const tag = `v${next}`;

// Pre-flight checks: clean tree, on main, tag does not exist yet.
const status = run("git", ["status", "--porcelain"], { capture: true }).trim();
if (status) {
  console.error("[release] working tree is not clean; commit or stash your changes first.");
  process.exit(1);
}
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { capture: true }).trim();
if (branch !== "main") {
  console.error(`[release] releases must be cut from main (current branch: ${branch}).`);
  process.exit(1);
}
const existing = run("git", ["tag", "--list", tag], { capture: true }).trim();
if (existing) {
  console.error(`[release] tag ${tag} already exists.`);
  process.exit(1);
}

console.log(`[release] ${current} -> ${next} (tag ${tag})`);
if (dryRun) {
  console.log("[release] dry run: nothing written.");
  process.exit(0);
}

run("npm", ["version", next, "--no-git-tag-version"]);
run("node", ["scripts/sync-version.mjs"]);
run("git", [
  "add",
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "engine/pyproject.toml",
  "engine/jm_engine/backend.py",
]);
run("git", ["commit", "-m", `chore(release): ${tag}`]);
run("git", ["tag", "-a", tag, "-m", tag]);

if (noPush) {
  console.log(`[release] committed and tagged locally. Push with: git push origin main --follow-tags`);
} else {
  run("git", ["push", "origin", "main", "--follow-tags"]);
  console.log(`[release] pushed ${tag}; watch the Release workflow on GitHub Actions.`);
}
