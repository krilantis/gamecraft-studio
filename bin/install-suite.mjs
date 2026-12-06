#!/usr/bin/env node
/**
 * Post-install CLI fetcher for the AI Conglomerate / GameCraft All-in-One Craft Fleet.
 *
 * Examples:
 *   node bin/install-suite.mjs --pack core
 *   node bin/install-suite.mjs --pack all --include-wasm --include-source
 *   node bin/install-suite.mjs --apps solidcraft,pixelcraft,fieldcraft,camcraft --dry-run
 *   node bin/install-suite.mjs --status
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUITE_PACKS, getCatalogSummary } from "../server/craft-catalog.mjs";
import { OPEN_STOCK_SOURCES, STOCK_SECTIONS } from "../server/open-stock-catalog.mjs";
import { SuiteInstaller } from "../server/suite-installer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    pack: "core",
    apps: null,
    toolsDir: process.env.GAMECRAFT_TOOLS_DIR || path.resolve(process.cwd(), ".gamecraft-tools"),
    includeCli: true,
    includeDesktop: true,
    includeWasm: true,
    includeSource: false,
    dryRun: false,
    requireChecksums: true,
    allowUnverified: false,
    status: false,
    listPacks: false,
    listStock: false,
    buildPhotoshoot: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pack" && argv[i + 1]) opts.pack = argv[++i];
    else if (a === "--apps" && argv[i + 1]) opts.apps = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--tools-dir" && argv[i + 1]) opts.toolsDir = path.resolve(argv[++i]);
    else if (a === "--no-cli") opts.includeCli = false;
    else if (a === "--no-desktop") opts.includeDesktop = false;
    else if (a === "--no-wasm") opts.includeWasm = false;
    else if (a === "--include-wasm") opts.includeWasm = true;
    else if (a === "--include-source") opts.includeSource = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--require-checksums") opts.requireChecksums = true;
    else if (a === "--allow-unverified") {
      opts.allowUnverified = true;
      opts.requireChecksums = false;
    }
    else if (a === "--status") opts.status = true;
    else if (a === "--list-packs") opts.listPacks = true;
    else if (a === "--list-stock") opts.listStock = true;
    else if (a === "--build-photoshoot") opts.buildPhotoshoot = true;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const installer = new SuiteInstaller({
  toolsDir: opts.toolsDir,
  onProgress: (ev) => {
    if (ev.phase === "batch_item") {
      console.log(`[${ev.index}/${ev.total}] ${ev.name} (${ev.appId})`);
    } else if (ev.phase === "download") {
      const mb = ev.bytes ? ` (${(ev.bytes / 1048576).toFixed(1)} MB)` : "";
      console.log(`  ↓ downloading ${ev.asset}${mb}`);
    } else if (ev.phase === "archive_source") {
      console.log(`  📦 archiving upstream source tarball (${ev.tag})`);
    } else if (ev.phase === "installed") {
      console.log(`  ✓ ready: cli=${ev.cliPath || "-"} wasm=${ev.wasmDir || "-"}`);
    }
  }
});

if (opts.listStock) {
  console.log("GameCraft Post-Download Open-License Stock & CC0 Packs (filed into .gamecraft-tools/packs/<section>/):");
  console.log(`Sections: ${STOCK_SECTIONS.map((s) => s.id).join(", ")}\n`);
  for (const src of OPEN_STOCK_SOURCES) {
    console.log(`- ${src.name} [${src.license}]`);
    console.log(`  Home: ${src.homepage}`);
    console.log(`  ${src.notes}`);
  }
  process.exit(0);
}

if (opts.buildPhotoshoot) {
  const sidecarDir = path.join(REPO_ROOT, "sidecars", "craft-photoshoot");
  const binName = process.platform === "win32" ? "gamecraft-photoshoot.exe" : "gamecraft-photoshoot";
  const destDir = path.join(opts.toolsDir, "bin");
  const destBin = path.join(destDir, binName);
  if (opts.dryRun) {
    console.log(JSON.stringify({ ok: true, dryRun: true, sidecarDir, destBin, requires: "cargo (Rust 1.95+)" }, null, 2));
    process.exit(0);
  }
  console.log(`Building optional craft-libs PBR photoshoot sidecar from ${sidecarDir}...`);
  const build = spawnSync("cargo", ["build", "--release"], { cwd: sidecarDir, stdio: "inherit" });
  if (build.status !== 0) {
    console.error("Failed building craft-photoshoot sidecar (ensure Rust 1.95+ and internet access for storytold/craft-libs).");
    process.exit(build.status || 1);
  }
  const builtBin = path.join(sidecarDir, "target", "release", binName);
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(builtBin, destBin);
  console.log(`Installed optional craft-libs PBR photoshoot sidecar -> ${destBin}`);
  process.exit(0);
}

if (opts.listPacks) {
  const summary = getCatalogSummary();
  console.log(`GameCraft Craft Fleet Catalog: ${summary.total} apps (${summary.permissiveCount} permissive, ${summary.copyleftCount} copyleft)`);
  for (const p of Object.values(SUITE_PACKS)) {
    console.log(`  - ${p.id}: ${p.name}\n    ${p.description}`);
  }
  process.exit(0);
}

if (opts.status) {
  console.log(JSON.stringify(installer.getDiskSummary(), null, 2));
  process.exit(0);
}

const res = await installer.installPack(opts);
console.log("\n=== Suite Install Summary ===");
console.log(JSON.stringify({
  ok: res.ok,
  dryRun: res.dryRun,
  pack: res.pack,
  requested: res.requested,
  succeeded: res.succeeded,
  failed: res.failed,
  totalMb: Math.round((res.totalBytes / 1048576) * 10) / 10,
  toolsDir: res.toolsDir
}, null, 2));

if (!res.ok) {
  for (const r of res.results.filter((x) => !x.ok)) {
    console.error(`  ✗ ${r.id} (${r.repo}): ${r.error}`);
  }
  process.exitCode = 1;
}
