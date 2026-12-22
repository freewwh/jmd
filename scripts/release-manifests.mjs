#!/usr/bin/env node
// Generate static update manifests for GitHub Releases.
//
//   latest.json         desktop updater manifest (Tauri updater + minisign sig)
//   android-latest.json Android in-app updater manifest (APK + SHA-256)
//
// The app fetches these from:
//   https://github.com/<repo>/releases/latest/download/latest.json
//   https://github.com/<repo>/releases/latest/download/android-latest.json
//
// Usage (from the repository root):
//   node scripts/release-manifests.mjs \
//     --out release-assets \
//     --windows-installer "src-tauri/target/release/bundle/nsis/JMComic Desk_0.1.2_x64-setup.exe" \
//     --android-apk "release/jmd-v0.1.2-arm64.apk"
//
// Options:
//   --out <dir>                  output directory (default: release-assets)
//   --repo <owner/name>          GitHub repository (default: $GITHUB_REPOSITORY or freewwh/jmd)
//   --tag <vX.Y.Z>               release tag (default: v<package.json version>)
//   --notes <text>               release notes (default: CHANGELOG.md section for this version)
//   --notes-file <path>          read release notes from a file
//   --windows-installer <path>   NSIS installer; expects <path>.sig next to it
//   --windows-asset-name <name>  asset filename used in the release (default: installer basename with spaces replaced by dots)
//   --android-apk <path>         signed arm64 release APK
//   --android-asset-name <name>  asset filename used in the release (default: APK basename)

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`[manifests] ERROR: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      options[key] = next;
      index += 1;
    } else {
      options[key] = true;
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`package.json version must be plain X.Y.Z for releases, got: ${version}`);
}

const tag = options.tag ? String(options.tag) : `v${version}`;
if (tag !== `v${version}`) {
  fail(`tag ${tag} does not match package.json version v${version}`);
}
const repo = String(options.repo || process.env.GITHUB_REPOSITORY || "freewwh/jmd");
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  fail(`invalid repository: ${repo}`);
}

const outDir = path.resolve(ROOT, String(options.out || "release-assets"));
mkdirSync(outDir, { recursive: true });

function versionCode(semver) {
  const core = semver.split("-")[0].split("+")[0];
  const [major = 0, minor = 0, patch = 0] = core
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  return major * 1_000_000 + minor * 1_000 + patch;
}

function extractChangelog(semver) {
  const changelogPath = path.join(ROOT, "CHANGELOG.md");
  if (!existsSync(changelogPath)) return "";
  const lines = readFileSync(changelogPath, "utf8").split(/\r?\n/);
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^##\s+\[?v?([0-9][^\s\]]*)\]?/.exec(lines[index]);
    if (match && match[1] === semver) {
      start = index + 1;
      break;
    }
  }
  if (start < 0) return "";
  const collected = [];
  for (let index = start; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) break;
    collected.push(lines[index]);
  }
  return collected.join("\n").trim();
}

function resolveNotes() {
  if (typeof options.notes === "string") return options.notes.trim();
  if (typeof options["notes-file"] === "string") {
    const filePath = path.resolve(ROOT, options["notes-file"]);
    if (!existsSync(filePath)) fail(`notes file not found: ${filePath}`);
    return readFileSync(filePath, "utf8").trim();
  }
  const fromChangelog = extractChangelog(version);
  if (fromChangelog) return fromChangelog;
  return `JMComic Desk v${version}`;
}

function releaseAssetUrl(assetName) {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
}

function writeJson(filePath, payload) {
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`[manifests] wrote ${path.relative(ROOT, filePath)}`);
}

const notes = resolveNotes();
const pubDate = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
let generated = 0;

if (typeof options["windows-installer"] === "string") {
  const installerPath = path.resolve(ROOT, options["windows-installer"]);
  if (!existsSync(installerPath)) fail(`Windows installer not found: ${installerPath}`);
  const signaturePath = `${installerPath}.sig`;
  if (!existsSync(signaturePath)) {
    fail(
      `missing updater signature: ${signaturePath}. ` +
        "Build with TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PASSWORD set.",
    );
  }
  const signature = readFileSync(signaturePath, "utf8").trim();
  if (!signature) fail(`updater signature is empty: ${signaturePath}`);
  // GitHub Releases replaces spaces in asset names with dots when assets are
  // uploaded (e.g. "JMComic Desk_0.2.0_x64-setup.exe" becomes
  // "JMComic.Desk_0.2.0_x64-setup.exe"), so the manifest URL must use the
  // normalized name or the updater will hit a 404.
  const assetName =
    typeof options["windows-asset-name"] === "string"
      ? options["windows-asset-name"]
      : path.basename(installerPath).replace(/ /g, ".");
  const manifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms: {
      "windows-x86_64": {
        signature,
        url: releaseAssetUrl(assetName),
      },
    },
  };
  writeJson(path.join(outDir, "latest.json"), manifest);
  console.log(`[manifests] desktop asset: ${assetName}`);
  generated += 1;
}

if (typeof options["android-apk"] === "string") {
  const apkPath = path.resolve(ROOT, options["android-apk"]);
  if (!existsSync(apkPath)) fail(`Android APK not found: ${apkPath}`);
  const assetName =
    typeof options["android-asset-name"] === "string"
      ? options["android-asset-name"]
      : path.basename(apkPath);
  const bytes = readFileSync(apkPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const size = statSync(apkPath).size;
  const manifest = {
    version,
    versionCode: versionCode(version),
    notes,
    pubDate,
    apkUrl: releaseAssetUrl(assetName),
    sha256,
    size,
  };
  writeJson(path.join(outDir, "android-latest.json"), manifest);
  console.log(`[manifests] android asset: ${assetName} (${size} bytes, sha256 ${sha256})`);
  generated += 1;
}

if (generated === 0) {
  fail("nothing to generate: pass --windows-installer and/or --android-apk");
}
