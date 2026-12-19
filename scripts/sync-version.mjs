#!/usr/bin/env node
// Sync the version declared in package.json to every other manifest.
//
// Usage:
//   node scripts/sync-version.mjs          # write the synced versions
//   node scripts/sync-version.mjs --check  # fail if any manifest is out of sync
//
// Files kept in sync:
//   src-tauri/tauri.conf.json      (Tauri app version / installer filename)
//   src-tauri/Cargo.toml           (Rust crate version)
//   src-tauri/Cargo.lock           (locked crate version, keeps `cargo --locked` happy)
//   engine/pyproject.toml          (Python engine package version)
//   engine/jm_engine/backend.py    (ENGINE_VERSION reported over JSONL health check)

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = process.argv.includes("--check");

const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`[version] invalid package.json version: ${version}`);
  process.exit(1);
}

function replaceFirst(text, regex, replacement) {
  if (!regex.test(text)) {
    throw new Error(`expected pattern not found: ${regex}`);
  }
  return text.replace(regex, replacement);
}

const targets = [
  {
    file: "src-tauri/tauri.conf.json",
    update(text) {
      // Only touch the top-level version string so the rest of the file keeps its formatting.
      return replaceFirst(text, /(^\s*"version"\s*:\s*")[^"]*(")/m, `$1${version}$2`);
    },
  },
  {
    file: "src-tauri/Cargo.toml",
    update(text) {
      return replaceFirst(
        text,
        /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]*(")/,
        `$1${version}$2`,
      );
    },
  },
  {
    file: "src-tauri/Cargo.lock",
    update(text) {
      return replaceFirst(
        text,
        /(name = "jmcomic-desk"\nversion = ")[^"]*(")/,
        `$1${version}$2`,
      );
    },
  },
  {
    file: "engine/pyproject.toml",
    update(text) {
      return replaceFirst(
        text,
        /(^\[project\][\s\S]*?\nversion\s*=\s*")[^"]*(")/m,
        `$1${version}$2`,
      );
    },
  },
  {
    file: "engine/jm_engine/backend.py",
    update(text) {
      return replaceFirst(
        text,
        /(^ENGINE_VERSION\s*=\s*")[^"]*(")/m,
        `$1${version}$2`,
      );
    },
  },
];

let stale = 0;
for (const target of targets) {
  const filePath = path.join(ROOT, target.file);
  const before = readFileSync(filePath, "utf8");
  let after;
  try {
    after = target.update(before);
  } catch (error) {
    console.error(`[version] ${target.file}: ${error.message}`);
    process.exit(1);
  }
  if (before === after) continue;

  if (CHECK) {
    stale += 1;
    console.error(`[version] out of sync: ${target.file}`);
  } else {
    writeFileSync(filePath, after);
    console.log(`[version] updated ${target.file} -> ${version}`);
  }
}

if (CHECK) {
  if (stale > 0) {
    console.error(
      `[version] ${stale} file(s) out of sync with package.json (${version}). ` +
        "Run: npm run version:sync",
    );
    process.exit(1);
  }
  console.log(`[version] all manifests match package.json (${version})`);
}
