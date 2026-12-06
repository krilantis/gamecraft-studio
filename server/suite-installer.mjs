/**
 * Post-install Binary, WASM & Source Archive Fetcher for the Craft Fleet.
 * Downloads GitHub release assets + SHA256SUMS.txt, verifies checksums,
 * blocks zip-slip path traversal before extraction, and maintains a local
 * tools manifest so GameCraft Studio can keep a self-contained in-house copy.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { getCatalogApp, listCatalogApps } from "./craft-catalog.mjs";

const MANIFEST_VERSION = 1;

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const filename = path.basename(m[2].trim());
    map.set(filename, hash);
  }
  return map;
}

function platformTokens(platform = process.platform) {
  if (platform === "win32") return ["windows", "win64", "win32", "win-"];
  if (platform === "darwin") return ["macos", "darwin", "osx", "apple"];
  return ["linux"];
}

function archTokens(arch = process.arch) {
  if (arch === "arm64") return ["arm64", "aarch64", "universal"];
  return ["x86_64", "amd64", "x64", "universal"];
}

function isArchiveAsset(name) {
  const n = name.toLowerCase();
  return n.endsWith(".tar.gz") || n.endsWith(".tgz") || n.endsWith(".zip") || n.endsWith(".appimage") || n.endsWith(".exe");
}

function scoreAsset(asset, { platform, arch, wantCli = false, wantWasm = false }) {
  const name = String(asset?.name || "").toLowerCase();
  if (!name || name.endsWith(".sha256") || name.endsWith(".sig") || name.endsWith(".asc") || name.endsWith(".txt") || name.endsWith(".json")) {
    return -1000;
  }
  const isWasm = name.includes("wasm") || name.includes("-web") || name.includes("_web") || name.includes("browser");
  if (wantWasm) {
    if (!isWasm) return -1000;
    if (!name.endsWith(".zip") && !name.endsWith(".tar.gz") && !name.endsWith(".tgz")) return -500;
    return 100 + (name.endsWith(".tar.gz") || name.endsWith(".zip") ? 10 : 0);
  }
  if (isWasm || name.endsWith(".apk") || name.endsWith(".ipa")) return -1000;

  const pToks = platformTokens(platform);
  const aToks = archTokens(arch);
  const matchesPlatform = pToks.some((t) => name.includes(t));
  if (!matchesPlatform) return -500;

  // Reject wrong architecture explicitly
  if (arch === "x64" && (name.includes("arm64") || name.includes("aarch64") || name.includes("riscv"))) return -500;
  if (arch === "arm64" && (name.includes("x86_64") || name.includes("amd64") || name.includes("x64")) && !name.includes("universal")) return -500;

  let score = 50;
  if (aToks.some((t) => name.includes(t))) score += 25;
  const isCli = name.includes("-cli") || name.includes("_cli");
  if (wantCli) {
    if (!isCli) return -500;
    score += 40;
  } else if (isCli) {
    score -= 10;
  }
  if (name.includes("portable")) score += 15;
  if (name.endsWith(".tar.gz") || name.endsWith(".tgz")) score += 20;
  else if (name.endsWith(".zip")) score += 18;
  else if (name.endsWith(".appimage")) score += 8;
  else if (name.endsWith(".deb") || name.endsWith(".rpm") || name.endsWith(".msi") || name.endsWith(".dmg")) score -= 20;
  if (!isArchiveAsset(name) && !name.endsWith(".deb") && !name.endsWith(".msi") && !name.endsWith(".dmg")) score -= 30;
  return score;
}

export function selectReleaseAssets(assets = [], {
  platform = process.platform,
  arch = process.arch,
  includeCli = true,
  includeDesktop = true,
  includeWasm = true
} = {}) {
  const list = Array.isArray(assets) ? assets : [];
  const checksumAsset = list.find((a) => /^(sha256sums|checksums)(\.txt)?$/i.test(String(a?.name || ""))) || null;

  const pickBest = (opts) => {
    let best = null;
    let bestScore = 0;
    for (const a of list) {
      const s = scoreAsset(a, opts);
      if (s > bestScore) {
        bestScore = s;
        best = a;
      }
    }
    return best;
  };

  const cliAsset = includeCli ? pickBest({ platform, arch, wantCli: true, wantWasm: false }) : null;
  const desktopAsset = includeDesktop ? pickBest({ platform, arch, wantCli: false, wantWasm: false }) : null;
  const wasmAsset = includeWasm ? pickBest({ platform, arch, wantCli: false, wantWasm: true }) : null;

  return { checksumAsset, cliAsset, desktopAsset, wasmAsset };
}

export function assertSafeArchivePaths(entries = [], destDir) {
  const root = path.resolve(destDir);
  for (const raw of entries) {
    const entry = String(raw || "").trim();
    if (!entry) continue;
    const normalized = entry.replace(/\\/g, "/");
    if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
      throw new Error(`Unsafe absolute path in archive: ${entry}`);
    }
    const parts = normalized.split("/");
    if (parts.includes("..")) {
      throw new Error(`Unsafe parent traversal in archive: ${entry}`);
    }
    const target = path.resolve(root, normalized);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Archive entry escapes destination: ${entry}`);
    }
  }
}

/** Resolve the per-archive uncompressed size cap: explicit bytes -> GAMECRAFT_MAX_EXTRACT_MB env -> default 512 MiB. */
export function resolveMaxExtractedBytes(explicitBytes = undefined) {
  const n = Number(explicitBytes);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  const envMb = Number(process.env.GAMECRAFT_MAX_EXTRACT_MB);
  if (Number.isFinite(envMb) && envMb > 0) return Math.floor(envMb * 1024 * 1024);
  return DEFAULT_ARCHIVE_LIMITS.maxExtractedBytes;
}

export const DEFAULT_ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 5000,
  maxExtractedBytes: 512 * 1024 * 1024, // 512 MiB
  maxCompressionRatio: 100
});

/** True when a link at `entryPath` (archive-relative) pointing at `target` stays inside the archive root. */
export function linkStaysInside(entryPath, target, { hardlink = false } = {}) {
  const t = String(target || "");
  if (!t || t.includes("\0") || path.isAbsolute(t) || /^[a-zA-Z]:[\\/]/.test(t)) return false;
  const base = "/__gc_root__";
  const from = path.posix.join(base, String(entryPath || "").replace(/\\/g, "/"));
  const resolved = hardlink
    ? path.posix.join(base, t.replace(/\\/g, "/"))
    : path.posix.resolve(path.posix.dirname(from), t.replace(/\\/g, "/"));
  return resolved === base || resolved.startsWith(base + "/");
}

function verifyStagingTreeAndPromote(stageDir, destDir, maxExtractedBytes) {
  let actualBytes = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        // In-folder relative links are allowed; anything resolving outside the staging root is refused.
        const target = fs.readlinkSync(full);
        const rel = path.relative(stageDir, full);
        if (!linkStaysInside(rel, target)) {
          throw new Error(`Unsafe symlink detected after extraction: ${rel} -> ${target}`);
        }
        continue;
      }
      if (lst.isDirectory()) {
        walk(full);
      } else if (lst.isFile()) {
        actualBytes += lst.size;
        if (actualBytes > maxExtractedBytes) {
          throw new Error(`Extracted archive size (${actualBytes} bytes) exceeds limit (${maxExtractedBytes} bytes)`);
        }
      } else {
        throw new Error(`Unsafe special file detected in archive: ${path.relative(stageDir, full)}`);
      }
    }
  };
  walk(stageDir);

  fs.mkdirSync(destDir, { recursive: true });
  const copyOver = (src, dst) => {
    for (const entry of fs.readdirSync(src)) {
      const s = path.join(src, entry);
      const d = path.join(dst, entry);
      const lst = fs.lstatSync(s);
      if (lst.isSymbolicLink()) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        try { fs.rmSync(d, { force: true }); } catch { /* ignore */ }
        fs.symlinkSync(fs.readlinkSync(s), d);
      } else if (lst.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        copyOver(s, d);
      } else if (lst.isFile()) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
        try { fs.chmodSync(d, lst.mode & 0o777); } catch { /* ignore */ }
      }
    }
  };
  copyOver(stageDir, destDir);
  return actualBytes;
}

export function extractArchiveSafe(archivePath, destDir, limits = {}) {
  const lower = archivePath.toLowerCase();
  const maxEntries = Math.max(1, Number(limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries));
  const maxExtractedBytes = Math.max(1, Number(limits.maxExtractedBytes ?? DEFAULT_ARCHIVE_LIMITS.maxExtractedBytes));
  const maxCompressionRatio = Math.max(1, Number(limits.maxCompressionRatio ?? DEFAULT_ARCHIVE_LIMITS.maxCompressionRatio));
  const archiveSize = Math.max(1, fs.statSync(archivePath).size);

  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    const verboseProbe = spawnSync("tar", ["-tvzf", archivePath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (verboseProbe.status !== 0) {
      throw new Error(`Failed to inspect tar metadata: ${verboseProbe.stderr || verboseProbe.error?.message || "unknown error"}`);
    }
    const vLines = (verboseProbe.stdout || "").split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (vLines.length > maxEntries) {
      throw new Error(`Archive entry count (${vLines.length}) exceeds limit (${maxEntries})`);
    }
    let declaredBytes = 0;
    for (const line of vLines) {
      const typeChar = line[0];
      if (typeChar === "l" || typeChar === "h" || line.includes(" -> ") || line.includes(" link to ")) {
        // Allow links that stay inside the app folder; refuse absolute or escaping targets.
        const sym = /^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+?) -> (.+)$/.exec(line);
        const hard = /^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+?) link to (.+)$/.exec(line);
        const m2 = sym || hard;
        if (!m2 || !linkStaysInside(m2[1], m2[2], { hardlink: Boolean(hard && !sym) })) {
          throw new Error(`Unsafe symlink/hardlink rejected in tar archive: ${line.slice(0, 160)}`);
        }
        continue;
      }
      if (typeChar !== "-" && typeChar !== "d") {
        throw new Error(`Unsupported special tar entry type '${typeChar}' rejected: ${line.slice(0, 160)}`);
      }
      // GNU/BSD tar -tvzf columns: perms owner/group size date time name
      const m = /^[d-][rwxstST-]{9}\s+\S+\s+(\d+)\s+/.exec(line);
      if (m) {
        declaredBytes += Number(m[1]) || 0;
      }
    }
    if (declaredBytes > maxExtractedBytes) {
      throw new Error(`Archive uncompressed size (${declaredBytes} bytes) exceeds limit (${maxExtractedBytes} bytes)`);
    }
    if (declaredBytes > 1024 * 1024 && declaredBytes / archiveSize > maxCompressionRatio) {
      throw new Error(`Archive compression ratio (${Math.round(declaredBytes / archiveSize)}:1) exceeds limit (${maxCompressionRatio}:1)`);
    }

    const listProbe = spawnSync("tar", ["-tzf", archivePath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (listProbe.status !== 0) {
      throw new Error(`Failed to inspect tar archive: ${listProbe.stderr || listProbe.error?.message || "unknown error"}`);
    }
    const entries = (listProbe.stdout || "").split(/\r?\n/).filter(Boolean);
    if (entries.length > maxEntries) {
      throw new Error(`Archive entry count (${entries.length}) exceeds limit (${maxEntries})`);
    }
    assertSafeArchivePaths(entries, destDir);

    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stage-"));
    try {
      const extProbe = spawnSync("tar", ["-xzf", archivePath, "--no-same-owner", "-C", stageDir], { encoding: "utf8" });
      if (extProbe.status !== 0) {
        throw new Error(`Failed to extract tar archive: ${extProbe.stderr || extProbe.error?.message || "unknown error"}`);
      }
      verifyStagingTreeAndPromote(stageDir, destDir, maxExtractedBytes);
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    return entries;
  }

  if (lower.endsWith(".zip")) {
    const infoProbe = spawnSync("unzip", ["-Z", archivePath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (infoProbe.status !== 0) {
      throw new Error(`Failed to inspect zip metadata: ${infoProbe.stderr || infoProbe.error?.message || "unknown error"}`);
    }
    let declaredBytes = 0;
    let entryMetaCount = 0;
    for (const line of (infoProbe.stdout || "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("Archive:") || trimmed.startsWith("Zip file size:") || /^\d+\s+files?,/.test(trimmed)) {
        continue;
      }
      // zipinfo format: -rw-r--r--  3.0 unx      123 tx defN ...
      const m = /^([dlbcps-][rwxstST-]{9})\s+\S+\s+\S+\s+(\d+)\s+/.exec(trimmed);
      if (m) {
        const mode = m[1];
        if (mode[0] === "l") {
          throw new Error(`Unsafe symlink rejected in zip archive: ${trimmed.slice(0, 160)}`);
        }
        if (mode[0] !== "-" && mode[0] !== "d") {
          throw new Error(`Unsupported special zip entry type '${mode[0]}' rejected: ${trimmed.slice(0, 160)}`);
        }
        declaredBytes += Number(m[2]) || 0;
        entryMetaCount += 1;
      }
    }
    if (entryMetaCount > maxEntries) {
      throw new Error(`Archive entry count (${entryMetaCount}) exceeds limit (${maxEntries})`);
    }
    if (declaredBytes > maxExtractedBytes) {
      throw new Error(`Archive uncompressed size (${declaredBytes} bytes) exceeds limit (${maxExtractedBytes} bytes)`);
    }
    if (declaredBytes > 1024 * 1024 && declaredBytes / archiveSize > maxCompressionRatio) {
      throw new Error(`Archive compression ratio (${Math.round(declaredBytes / archiveSize)}:1) exceeds limit (${maxCompressionRatio}:1)`);
    }

    const listProbe = spawnSync("unzip", ["-Z1", archivePath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (listProbe.status !== 0) {
      throw new Error(`Failed to inspect zip archive: ${listProbe.stderr || listProbe.error?.message || "unknown error"}`);
    }
    const entries = (listProbe.stdout || "").split(/\r?\n/).filter(Boolean);
    if (entries.length > maxEntries) {
      throw new Error(`Archive entry count (${entries.length}) exceeds limit (${maxEntries})`);
    }
    assertSafeArchivePaths(entries, destDir);

    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stage-"));
    try {
      const extProbe = spawnSync("unzip", ["-oq", archivePath, "-d", stageDir], { encoding: "utf8" });
      if (extProbe.status !== 0) {
        throw new Error(`Failed to extract zip archive: ${extProbe.stderr || extProbe.error?.message || "unknown error"}`);
      }
      verifyStagingTreeAndPromote(stageDir, destDir, maxExtractedBytes);
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    return entries;
  }

  // Standalone executable / AppImage / single binary
  if (archiveSize > maxExtractedBytes) {
    throw new Error(`Standalone binary size (${archiveSize} bytes) exceeds limit (${maxExtractedBytes} bytes)`);
  }
  fs.mkdirSync(destDir, { recursive: true });
  const destFile = path.join(destDir, path.basename(archivePath));
  fs.copyFileSync(archivePath, destFile);
  try {
    fs.chmodSync(destFile, 0o755);
  } catch {
    // ignore on Windows
  }
  return [path.basename(archivePath)];
}

function findExecutablesInDir(rootDir, preferredNames = []) {
  const found = [];
  if (!rootDir || !fs.existsSync(rootDir)) return found;
  const preferred = new Set(preferredNames.map((n) => n.toLowerCase()));

  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full, depth + 1);
      } else if (item.isFile()) {
        const lower = item.name.toLowerCase();
        const baseNoExe = lower.endsWith(".exe") ? lower.slice(0, -4) : lower;
        if (preferred.has(lower) || preferred.has(baseNoExe)) {
          try { fs.chmodSync(full, 0o755); } catch { /* ignore */ }
          found.push({ path: full, name: item.name, priority: baseNoExe.includes("-cli") ? 2 : 1 });
        }
      }
    }
  };
  walk(rootDir);
  found.sort((a, b) => b.priority - a.priority);
  return found;
}

function findWasmRoot(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  const queue = [{ d: dir, depth: 0 }];
  while (queue.length > 0) {
    const { d, depth } = queue.shift();
    if (depth > 3) continue;
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        const sub = path.join(d, e.name);
        if (fs.existsSync(path.join(sub, "index.html"))) return sub;
        queue.push({ d: sub, depth: depth + 1 });
      }
    }
  }
  return null;
}

export class SuiteInstaller {
  constructor({
    toolsDir,
    fetchImpl = globalThis.fetch,
    githubApiBase = "https://api.github.com",
    githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "",
    platform = process.platform,
    arch = process.arch,
    onProgress = () => {},
    maxExtractedBytes = undefined
  } = {}) {
    this.maxExtractedBytes = resolveMaxExtractedBytes(maxExtractedBytes);
    this.toolsDir = path.resolve(toolsDir || path.join(process.cwd(), ".gamecraft-tools"));
    this.manifestPath = path.join(this.toolsDir, "manifest.json");
    this.fetchImpl = fetchImpl;
    this.githubApiBase = String(githubApiBase || "https://api.github.com").replace(/\/+$/, "");
    this.githubToken = String(githubToken || "").trim();
    this.platform = platform;
    this.arch = arch;
    this.onProgress = onProgress;
  }

  loadManifest() {
    if (!fs.existsSync(this.manifestPath)) {
      return { version: MANIFEST_VERSION, updatedAt: null, apps: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.manifestPath, "utf8"));
      return {
        version: MANIFEST_VERSION,
        updatedAt: parsed.updatedAt || null,
        apps: parsed.apps && typeof parsed.apps === "object" ? parsed.apps : {}
      };
    } catch {
      return { version: MANIFEST_VERSION, updatedAt: null, apps: {} };
    }
  }

  saveManifest(manifest) {
    fs.mkdirSync(this.toolsDir, { recursive: true });
    const next = {
      version: MANIFEST_VERSION,
      updatedAt: new Date().toISOString(),
      apps: manifest.apps || {}
    };
    const tmp = `${this.manifestPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, this.manifestPath);
    return next;
  }

  _headers(extra = {}) {
    const h = {
      "User-Agent": "GameCraft-Studio-Suite-Installer/1.0",
      Accept: "application/vnd.github+json",
      ...extra
    };
    if (this.githubToken) {
      h.Authorization = `Bearer ${this.githubToken}`;
    }
    return h;
  }

  async fetchLatestRelease(repo) {
    const url = `${this.githubApiBase}/repos/${repo}/releases/latest`;
    const res = await this.fetchImpl(url, { headers: this._headers() });
    if (res.status === 404) {
      // Fallback: check tags / pre-releases list
      const allRes = await this.fetchImpl(`${this.githubApiBase}/repos/${repo}/releases?per_page=1`, { headers: this._headers() });
      if (allRes.ok) {
        const arr = await allRes.json();
        if (Array.isArray(arr) && arr.length > 0) return arr[0];
      }
      return null;
    }
    if (!res.ok) {
      throw new Error(`GitHub release lookup failed for ${repo} (HTTP ${res.status})`);
    }
    return res.json();
  }

  async _downloadBuffer(url) {
    const res = await this.fetchImpl(url, { headers: this._headers({ Accept: "application/octet-stream" }), redirect: "follow" });
    if (!res.ok) {
      throw new Error(`Download failed (${res.status}) for ${url}`);
    }
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  }

  async installApp(appOrId, options = {}) {
    const app = typeof appOrId === "string" ? getCatalogApp(appOrId) : appOrId;
    if (!app) {
      throw new Error(`Unknown catalog app: ${appOrId}`);
    }
    const includeCli = options.includeCli !== false;
    const includeDesktop = options.includeDesktop !== false;
    const includeWasm = options.includeWasm !== false;
    const includeSource = Boolean(options.includeSource);
    const dryRun = Boolean(options.dryRun);
    const allowUnverified = Boolean(options.allowUnverified);
    const requireChecksums = options.requireChecksums !== undefined
      ? Boolean(options.requireChecksums)
      : !allowUnverified;
    const archiveLimits = { maxExtractedBytes: this.maxExtractedBytes, ...(options.archiveLimits || {}) };

    this.onProgress({ phase: "lookup", appId: app.id, name: app.name, repo: app.repo });
    const release = await this.fetchLatestRelease(app.repo);
    const tag = release?.tag_name || "main";
    const selection = release
      ? selectReleaseAssets(release.assets || [], {
          platform: this.platform,
          arch: this.arch,
          includeCli,
          includeDesktop,
          includeWasm
        })
      : { checksumAsset: null, cliAsset: null, desktopAsset: null, wasmAsset: null };

    const sourceUrl = release?.tarball_url || `${this.githubApiBase}/repos/${app.repo}/tarball`;
    const plan = {
      id: app.id,
      name: app.name,
      repo: app.repo,
      license: app.license,
      copyleft: app.copyleft,
      tag,
      hasRelease: Boolean(release),
      selected: {
        checksums: selection.checksumAsset?.name || null,
        cli: selection.cliAsset?.name || null,
        desktop: selection.desktopAsset?.name || null,
        wasm: selection.wasmAsset?.name || null,
        source: includeSource ? sourceUrl : null
      },
      estimatedBytes:
        (selection.cliAsset?.size || 0) +
        (selection.desktopAsset && selection.desktopAsset.name !== selection.cliAsset?.name ? (selection.desktopAsset.size || 0) : 0) +
        (selection.wasmAsset?.size || 0)
    };

    const nothingSelected = !plan.selected.cli && !plan.selected.desktop && !plan.selected.wasm && !plan.selected.source;
    if (dryRun) {
      if (nothingSelected) {
        throw new Error(`No installable release asset for ${this.platform}/${this.arch} in ${app.repo}@${tag} (dry run)`);
      }
      return { ok: true, dryRun: true, plan };
    }

    const appDir = path.join(this.toolsDir, "apps", app.id);
    const binDir = path.join(appDir, "bin");
    const wasmExtractDir = path.join(appDir, "wasm");
    const dlDir = path.join(this.toolsDir, "downloads", app.id, tag.replace(/[^a-zA-Z0-9._-]/g, "_"));
    const archiveDir = path.join(this.toolsDir, "archive");
    fs.mkdirSync(dlDir, { recursive: true });

    let sums = new Map();
    if (selection.checksumAsset?.browser_download_url) {
      this.onProgress({ phase: "checksums", appId: app.id, asset: selection.checksumAsset.name });
      const sumBuf = await this._downloadBuffer(selection.checksumAsset.browser_download_url);
      fs.writeFileSync(path.join(dlDir, selection.checksumAsset.name), sumBuf);
      sums = parseSha256Sums(sumBuf.toString("utf8"));
    }

    const verifyAndSave = async (asset) => {
      this.onProgress({ phase: "download", appId: app.id, asset: asset.name, bytes: asset.size || 0 });
      const buf = await this._downloadBuffer(asset.browser_download_url);
      const actual = sha256Buffer(buf);
      const expected = sums.get(asset.name) || null;
      if (expected && expected !== actual) {
        throw new Error(`SHA-256 mismatch for ${asset.name}: expected ${expected}, got ${actual}`);
      }
      if (requireChecksums && !expected) {
        throw new Error(`Missing required SHA-256 entry for ${asset.name}`);
      }
      const outFile = path.join(dlDir, path.basename(asset.name));
      fs.writeFileSync(outFile, buf);
      return { file: outFile, sha256: actual, verified: Boolean(expected), bytes: buf.length };
    };

    const artifacts = {};
    let totalBytes = 0;

    const toInstallBin = [];
    if (selection.cliAsset) toInstallBin.push(["cli", selection.cliAsset]);
    if (selection.desktopAsset && selection.desktopAsset.name !== selection.cliAsset?.name) {
      toInstallBin.push(["desktop", selection.desktopAsset]);
    }

    for (const [kind, asset] of toInstallBin) {
      const saved = await verifyAndSave(asset);
      totalBytes += saved.bytes;
      this.onProgress({ phase: "extract", appId: app.id, kind, asset: asset.name });
      extractArchiveSafe(saved.file, binDir, archiveLimits);
      artifacts[kind] = { name: asset.name, sha256: saved.sha256, verified: saved.verified, bytes: saved.bytes };
    }

    let wasmRoot = null;
    if (selection.wasmAsset) {
      const saved = await verifyAndSave(selection.wasmAsset);
      totalBytes += saved.bytes;
      this.onProgress({ phase: "extract", appId: app.id, kind: "wasm", asset: selection.wasmAsset.name });
      fs.rmSync(wasmExtractDir, { recursive: true, force: true });
      extractArchiveSafe(saved.file, wasmExtractDir, archiveLimits);
      wasmRoot = findWasmRoot(wasmExtractDir);
      artifacts.wasm = { name: selection.wasmAsset.name, sha256: saved.sha256, verified: saved.verified, bytes: saved.bytes, wasmRoot };
    }

    let sourceArchivePath = null;
    if (includeSource && sourceUrl) {
      fs.mkdirSync(archiveDir, { recursive: true });
      this.onProgress({ phase: "archive_source", appId: app.id, tag });
      const srcBuf = await this._downloadBuffer(sourceUrl);
      const srcHash = sha256Buffer(srcBuf);
      sourceArchivePath = path.join(archiveDir, `${app.id}-${tag.replace(/[^a-zA-Z0-9._-]/g, "_")}-source.tar.gz`);
      fs.writeFileSync(sourceArchivePath, srcBuf);
      totalBytes += srcBuf.length;
      artifacts.source = { file: sourceArchivePath, sha256: srcHash, bytes: srcBuf.length };
    }

    const exes = findExecutablesInDir(binDir, app.cliNames || [app.id]);
    const cliExe = exes.find((e) => e.name.toLowerCase().includes("-cli"))?.path || exes[0]?.path || null;

    // Honest result: a release with no installable asset for this platform is NOT an install.
    if (!artifacts.cli && !artifacts.desktop && !artifacts.wasm && !artifacts.source) {
      throw new Error(`No installable release asset for ${this.platform}/${this.arch} in ${app.repo}@${tag} (nothing downloaded; not recorded as installed)`);
    }

    const record = {
      id: app.id,
      name: app.name,
      repo: app.repo,
      license: app.license,
      copyleft: app.copyleft,
      tag,
      installedAt: new Date().toISOString(),
      binDir: fs.existsSync(binDir) ? binDir : null,
      cliPath: cliExe,
      wasmDir: wasmRoot,
      sourceArchive: sourceArchivePath,
      bytes: totalBytes,
      artifacts
    };

    const manifest = this.loadManifest();
    manifest.apps[app.id] = record;
    this.saveManifest(manifest);

    this.onProgress({ phase: "installed", appId: app.id, tag, cliPath: cliExe, wasmDir: wasmRoot });
    return { ok: true, dryRun: false, record, plan };
  }

  async installPack({
    pack = "core",
    apps = null,
    includeCli = true,
    includeDesktop = true,
    includeWasm = true,
    includeSource = false,
    dryRun = false,
    requireChecksums = undefined,
    allowUnverified = false,
    archiveLimits = {}
  } = {}) {
    let targets = [];
    if (Array.isArray(apps) && apps.length > 0) {
      for (const id of apps) {
        const found = getCatalogApp(id);
        if (found) targets.push(found);
      }
    } else {
      targets = listCatalogApps({ pack });
    }

    const results = [];
    let succeeded = 0;
    let failed = 0;
    let totalBytes = 0;

    for (let i = 0; i < targets.length; i++) {
      const app = targets[i];
      this.onProgress({ phase: "batch_item", index: i + 1, total: targets.length, appId: app.id, name: app.name });
      try {
        const out = await this.installApp(app, {
          includeCli,
          includeDesktop,
          includeWasm,
          includeSource,
          dryRun,
          requireChecksums,
          allowUnverified,
          archiveLimits
        });
        results.push(out);
        succeeded += 1;
        totalBytes += dryRun ? (out.plan?.estimatedBytes || 0) : (out.record?.bytes || 0);
      } catch (err) {
        failed += 1;
        results.push({ ok: false, id: app.id, name: app.name, repo: app.repo, error: err.message });
      }
    }

    return {
      ok: failed === 0,
      dryRun,
      pack: Array.isArray(apps) && apps.length ? "custom" : pack,
      requested: targets.length,
      succeeded,
      failed,
      totalBytes,
      toolsDir: this.toolsDir,
      results
    };
  }

  setAppPinned(appId, pinned = true) {
    const app = getCatalogApp(appId);
    if (!app) throw new Error(`Unknown catalog app: ${appId}`);
    const manifest = this.loadManifest();
    if (!manifest.apps[app.id]) {
      throw new Error(`App "${app.id}" is not installed in manifest`);
    }
    manifest.apps[app.id].pinned = Boolean(pinned);
    this.saveManifest(manifest);
    return { id: app.id, pinned: manifest.apps[app.id].pinned };
  }

  async checkUpdates({ apps = null, pack = null } = {}) {
    const manifest = this.loadManifest();
    let targets = [];
    if (Array.isArray(apps) && apps.length > 0) {
      for (const id of apps) {
        const found = getCatalogApp(id);
        if (found) targets.push(found);
      }
    } else if (pack) {
      targets = listCatalogApps({ pack }).filter((a) => Boolean(manifest.apps?.[a.id]));
    } else {
      targets = Object.keys(manifest.apps || {})
        .map((id) => getCatalogApp(id))
        .filter(Boolean);
    }

    const items = [];
    let updatesAvailable = 0;
    for (const app of targets) {
      const rec = manifest.apps?.[app.id] || null;
      const installedTag = rec?.tag || null;
      const pinned = Boolean(rec?.pinned);
      try {
        const release = await this.fetchLatestRelease(app.repo);
        const latestTag = release?.tag_name || null;
        const updateAvailable = Boolean(installedTag && latestTag && latestTag !== installedTag && !pinned);
        if (updateAvailable) updatesAvailable += 1;
        items.push({
          id: app.id,
          name: app.name,
          repo: app.repo,
          installedTag,
          latestTag,
          pinned,
          updateAvailable,
          releaseUrl: release?.html_url || null
        });
      } catch (err) {
        items.push({
          id: app.id,
          name: app.name,
          repo: app.repo,
          installedTag,
          latestTag: null,
          pinned,
          updateAvailable: false,
          error: err.message
        });
      }
    }

    return {
      ok: true,
      checkedAt: new Date().toISOString(),
      checkedCount: items.length,
      updatesAvailable,
      autoApplied: false,
      items
    };
  }

  getDiskSummary() {
    const manifest = this.loadManifest();
    const entries = Object.values(manifest.apps || {});
    let bytes = 0;
    let cliCount = 0;
    let wasmCount = 0;
    let sourceCount = 0;
    for (const rec of entries) {
      bytes += Number(rec.bytes) || 0;
      if (rec.cliPath && fs.existsSync(rec.cliPath)) cliCount += 1;
      if (rec.wasmDir && fs.existsSync(rec.wasmDir)) wasmCount += 1;
      if (rec.sourceArchive && fs.existsSync(rec.sourceArchive)) sourceCount += 1;
    }
    return {
      toolsDir: this.toolsDir,
      manifestPath: this.manifestPath,
      updatedAt: manifest.updatedAt,
      installedCount: entries.length,
      cliCount,
      wasmCount,
      sourceCount,
      totalBytes: bytes,
      totalMb: Math.round((bytes / (1024 * 1024)) * 10) / 10,
      apps: manifest.apps
    };
  }
}

export function detectLocalLauncherDirs() {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "share", "artcraft-launcher", "apps"),
    path.join(home, ".local", "share", "ArtCraft", "mcp", "bin"),
    path.join(home, "Library", "Application Support", "artcraft-launcher", "apps"),
    path.join(home, "AppData", "Local", "artcraft-launcher", "apps")
  ];
  return candidates.filter((d) => fs.existsSync(d));
}
