/**
 * GameCraft Studio — Post-Download Open-License Stock & CC0 Pack Catalog + Local Filing.
 *
 * Philosophy:
 *  - ZERO third-party stock assets are ever bundled inside GameCraft Studio's core ZIP.
 *  - Users download open-license packs on their own machine into `<toolsDir>/packs/<section>/<pack>/`
 *    (isolated from Studio code and user projects so Studio updates never overwrite packs or work).
 *  - Every downloaded or locally filed asset receives a `LICENSE-RECEIPT.json` provenance card.
 *  - Includes verified open-license section directories:
 *    Open Designer Cloud Stock (opendesignercloud.com/stock/), Kenney.nl (CC0), Poly Haven (CC0 + public API),
 *    ambientCG (CC0), Quaternius (CC0 3D), and OpenGameArt (CC0 / CC-BY).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload, sanitizeProjectId } from "./storage.mjs";

export const STOCK_SECTIONS = Object.freeze([
  { id: "3d", label: "3D Models & Primitives", extensions: [".stl", ".obj", ".glb", ".gltf", ".fbx", ".blend"] },
  { id: "2d-sprites", label: "2D Sprites, Tiles & UI", extensions: [".png", ".webp", ".svg"] },
  { id: "vectors", label: "Vectors, Icons & Mockups", extensions: [".svg", ".eps", ".pdf"] },
  { id: "textures-pbr", label: "PBR Textures & Patterns", extensions: [".png", ".jpg", ".webp"] },
  { id: "hdris", label: "HDRIs & Environments", extensions: [".hdr", ".exr", ".png"] },
  { id: "audio", label: "Audio, SFX & Music", extensions: [".wav", ".ogg", ".mp3", ".flac"] },
  { id: "templates", label: "Editable Templates", extensions: [".svg", ".json", ".html", ".pdf"] },
  { id: "fonts", label: "Open-Source Fonts", extensions: [".ttf", ".otf", ".woff2"] },
  { id: "photos", label: "Stock Photos & Backgrounds", extensions: [".jpg", ".png", ".webp"] },
  { id: "videos", label: "Stock Video & Motion", extensions: [".mp4", ".webm", ".mov"] },
  { id: "brushes-luts", label: "Brushes, Palettes & LUTs", extensions: [".cube", ".gpl", ".abr", ".json"] }
]);

const VALID_SECTION_IDS = new Set(STOCK_SECTIONS.map((s) => s.id));

export const OPEN_STOCK_SOURCES = Object.freeze([
  {
    id: "odc-stock",
    name: "Open Designer Cloud Stock",
    license: "CC0 / Public Domain / CC BY (commercial OK; per-item credit line shown)",
    homepage: "https://opendesignercloud.com/stock/",
    sections: {
      templates: "https://opendesignercloud.com/stock/",
      photos: "https://opendesignercloud.com/stock/",
      vectors: "https://opendesignercloud.com/stock/",
      videos: "https://opendesignercloud.com/stock/",
      audio: "https://opendesignercloud.com/stock/",
      "3d": "https://opendesignercloud.com/stock/",
      fonts: "https://opendesignercloud.com/stock/",
      "textures-pbr": "https://opendesignercloud.com/stock/",
      "brushes-luts": "https://opendesignercloud.com/stock/"
    },
    notes: "142+ editable templates, 518+ 3D models, 302+ open-source fonts, photos, vectors, videos, audio, LUTs, brushes, mockups, and SVG icon sets."
  },
  {
    id: "kenney-cc0",
    name: "Kenney Game Assets (CC0)",
    license: "CC0 1.0 Public Domain",
    homepage: "https://kenney.nl/assets",
    sections: {
      "2d-sprites": "https://kenney.nl/assets/category:2D",
      "3d": "https://kenney.nl/assets/category:3D",
      audio: "https://kenney.nl/assets/category:Audio",
      "textures-pbr": "https://kenney.nl/assets/category:Textures",
      vectors: "https://kenney.nl/assets/category:UI"
    },
    notes: "60,000+ consistent CC0 2D sprites, modular 3D kits, UI packs, audio/SFX, icons, and prototype textures."
  },
  {
    id: "polyhaven-cc0",
    name: "Poly Haven (CC0 + Free Public API)",
    license: "CC0 1.0 Public Domain",
    homepage: "https://polyhaven.com/",
    apiBase: "https://api.polyhaven.com",
    sections: {
      "3d": "https://polyhaven.com/models",
      "textures-pbr": "https://polyhaven.com/textures",
      hdris: "https://polyhaven.com/hdris"
    },
    notes: "850+ PBR textures, 990+ HDRIs, and 520+ glTF/Blend 3D models under CC0 with a free no-key public API."
  },
  {
    id: "ambientcg-cc0",
    name: "ambientCG (CC0 PBR & HDRIs)",
    license: "CC0 1.0 Public Domain",
    homepage: "https://ambientcg.com/",
    sections: {
      "textures-pbr": "https://ambientcg.com/list?type=Material",
      hdris: "https://ambientcg.com/list?type=HDRI",
      "3d": "https://ambientcg.com/list?type=3DModel"
    },
    notes: "2,000+ CC0 PBR materials and 420+ HDRIs."
  },
  {
    id: "quaternius-cc0",
    name: "Quaternius (CC0 Low-Poly 3D)",
    license: "CC0 1.0 Public Domain",
    homepage: "https://quaternius.com/",
    sections: {
      "3d": "https://quaternius.com/index.html"
    },
    notes: "Hundreds of low-poly rigged/animated characters, modular sci-fi, nature, city, mech, and RPG 3D packs (FBX/OBJ/glTF/Blend)."
  },
  {
    id: "opengameart",
    name: "OpenGameArt (CC0 / CC-BY Filter)",
    license: "Mixed — filter by CC0 / CC-BY per item",
    homepage: "https://opengameart.org/",
    sections: {
      "2d-sprites": "https://opengameart.org/art-search-advanced?field_art_type_tid[]=9&field_art_licenses_tid[]=4",
      "3d": "https://opengameart.org/art-search-advanced?field_art_type_tid[]=10&field_art_licenses_tid[]=4",
      audio: "https://opengameart.org/art-search-advanced?field_art_type_tid[]=13&field_art_licenses_tid[]=4",
      "textures-pbr": "https://opengameart.org/art-search-advanced?field_art_type_tid[]=14&field_art_licenses_tid[]=4"
    },
    notes: "Community game sprites, tilesets, 3D models, and SFX/music filtered to CC0."
  }
]);

const ALLOWED_FILE_EXTS = new Set([
  ".png", ".webp", ".jpg", ".jpeg", ".svg",
  ".wav", ".mp3", ".ogg", ".flac",
  ".stl", ".obj", ".glb", ".gltf", ".mtl",
  ".json", ".txt", ".md", ".ttf", ".otf", ".woff2", ".cube", ".gpl", ".zip"
]);

const MAX_PACK_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB cap per downloaded pack file

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === "::1" || ip === "::" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("::ffff:")) return isPrivateIp(ip.slice(7));
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function assertSafeHttpsUrl(rawUrl, allowLocalhostForTest = false) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    throw new CommandError(400, "Invalid download URL");
  }
  if (!allowLocalhostForTest && u.protocol !== "https:") {
    throw new CommandError(400, "Stock downloads require https:// URLs");
  }
  if (allowLocalhostForTest && u.protocol !== "https:" && u.protocol !== "http:") {
    throw new CommandError(400, "Invalid URL protocol");
  }
  if (!allowLocalhostForTest) {
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      throw new CommandError(403, "Refusing download from local/private hostname");
    }
    if (net.isIP(host)) {
      if (isPrivateIp(host)) throw new CommandError(403, "Refusing download from private/loopback IP");
    } else {
      const addrs = await dns.lookup(host, { all: true }).catch(() => []);
      if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
        throw new CommandError(403, "Refusing download from unresolved or private host IP");
      }
    }
  }
  return u;
}

function safeFileName(rawName, fallback = "asset.bin") {
  const base = path.basename(String(rawName || fallback).trim()).replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!base || base.startsWith(".")) throw new CommandError(400, "Invalid filename");
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_FILE_EXTS.has(ext)) {
    throw new CommandError(400, `Unsupported stock file extension "${ext || "(none)"}"`);
  }
  return base;
}

export class StockLibraryManager {
  constructor({ toolsDir, projectsDir, fetchImpl = null, allowLocalhostForTest = false } = {}) {
    this.toolsDir = path.resolve(toolsDir || path.join(process.cwd(), ".gamecraft-tools"));
    this.packsDir = path.join(this.toolsDir, "packs");
    this.projectsDir = projectsDir ? path.resolve(projectsDir) : null;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.allowLocalhostForTest = Boolean(allowLocalhostForTest);
  }

  _resolvePackDir(section, packName) {
    const sec = String(section || "").trim().toLowerCase();
    if (!VALID_SECTION_IDS.has(sec)) {
      throw new CommandError(400, `Invalid stock section "${section}". Valid: ${[...VALID_SECTION_IDS].join(", ")}`);
    }
    const cleanPack = sanitizeProjectId(packName || "default_pack");
    const dir = path.resolve(this.packsDir, sec, cleanPack);
    if (!dir.startsWith(this.packsDir + path.sep)) {
      throw new CommandError(400, "Path escapes packs directory");
    }
    return { section: sec, packName: cleanPack, dir };
  }

  listLocalPacks() {
    if (!fs.existsSync(this.packsDir)) return [];
    const results = [];
    for (const secEntry of fs.readdirSync(this.packsDir, { withFileTypes: true })) {
      if (!secEntry.isDirectory() || !VALID_SECTION_IDS.has(secEntry.name)) continue;
      const secPath = path.join(this.packsDir, secEntry.name);
      for (const packEntry of fs.readdirSync(secPath, { withFileTypes: true })) {
        if (!packEntry.isDirectory()) continue;
        const packPath = path.join(secPath, packEntry.name);
        const files = fs.readdirSync(packPath, { withFileTypes: true })
          .filter((f) => f.isFile() && f.name !== "LICENSE-RECEIPT.json")
          .map((f) => {
            const st = fs.statSync(path.join(packPath, f.name));
            return { name: f.name, bytes: st.size };
          });
        let receipt = null;
        const receiptPath = path.join(packPath, "LICENSE-RECEIPT.json");
        if (fs.existsSync(receiptPath)) {
          try { receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")); } catch { /* ignore */ }
        }
        results.push({
          section: secEntry.name,
          packName: packEntry.name,
          dir: packPath,
          fileCount: files.length,
          files,
          license: receipt?.license || "user-supplied",
          sourceUrl: receipt?.sourceUrl || null,
          credit: receipt?.credit || null
        });
      }
    }
    return results;
  }

  getCatalog() {
    const localPacks = this.listLocalPacks();
    return {
      packsDir: this.packsDir,
      sections: STOCK_SECTIONS,
      sources: OPEN_STOCK_SOURCES,
      localPacks,
      localPackCount: localPacks.length,
      localFileCount: localPacks.reduce((s, p) => s + p.fileCount, 0)
    };
  }

  fileAsset({
    section,
    packName = "custom",
    filename,
    contentBase64 = "",
    contentText = "",
    sourceUrl = "",
    license = "CC0 / User-Supplied",
    credit = ""
  } = {}) {
    const { section: sec, packName: cleanPack, dir } = this._resolvePackDir(section, packName);
    const cleanFile = safeFileName(filename);
    let buf;
    if (contentBase64) {
      const cleanB64 = String(contentBase64).replace(/^data:[^;]+;base64,/, "");
      if (Math.ceil((cleanB64.length * 3) / 4) > MAX_PACK_FILE_BYTES) {
        throw new CommandError(413, `Asset exceeds ${MAX_PACK_FILE_BYTES} byte cap`);
      }
      buf = Buffer.from(cleanB64, "base64");
    } else if (typeof contentText === "string" && contentText.length > 0) {
      buf = Buffer.from(contentText, "utf8");
    } else {
      throw new CommandError(400, "Provide contentBase64 or contentText to file an asset");
    }
    if (buf.length > MAX_PACK_FILE_BYTES) {
      throw new CommandError(413, `Asset exceeds ${MAX_PACK_FILE_BYTES} byte cap`);
    }

    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, cleanFile);
    const tmp = `${outPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, outPath);

    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const receiptPath = path.join(dir, "LICENSE-RECEIPT.json");
    const existing = fs.existsSync(receiptPath)
      ? (() => { try { return JSON.parse(fs.readFileSync(receiptPath, "utf8")); } catch { return {}; } })()
      : {};
    const filesMap = { ...(existing.files || {}), [cleanFile]: { sha256, bytes: buf.length, filedAt: new Date().toISOString() } };
    const receipt = {
      schema_version: 1,
      section: sec,
      packName: cleanPack,
      license: String(license || existing.license || "CC0 / User-Supplied").slice(0, 120),
      sourceUrl: String(sourceUrl || existing.sourceUrl || "").slice(0, 400) || null,
      credit: String(credit || existing.credit || "").slice(0, 240) || null,
      updatedAt: new Date().toISOString(),
      files: filesMap
    };
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), "utf8");

    return {
      ok: true,
      section: sec,
      packName: cleanPack,
      filename: cleanFile,
      path: outPath,
      bytes: buf.length,
      sha256,
      receiptPath
    };
  }

  async downloadUrlToPack({
    url,
    section,
    packName = "downloaded",
    filename = "",
    license = "CC0 / Open Stock",
    credit = "",
    expectedSha256 = ""
  } = {}) {
    let currentUrl = await assertSafeHttpsUrl(url, this.allowLocalhostForTest);
    const maxRedirects = 5;
    let res = null;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      res = await this.fetchImpl(currentUrl.toString(), {
        redirect: "manual",
        headers: { "User-Agent": "GameCraft-Studio-StockFetcher/1.0" }
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.("location");
        if (!loc) {
          throw new CommandError(502, `Redirect (${res.status}) missing Location header`);
        }
        if (hop === maxRedirects) {
          throw new CommandError(502, `Too many redirects (>${maxRedirects})`);
        }
        const resolved = new URL(loc, currentUrl).toString();
        currentUrl = await assertSafeHttpsUrl(resolved, this.allowLocalhostForTest);
        continue;
      }
      break;
    }
    if (!res || !res.ok) {
      throw new CommandError(502, `Download failed with HTTP ${res?.status ?? "unknown"}`);
    }
    const derivedName = filename || path.basename(currentUrl.pathname) || "asset.png";
    const cleanFile = safeFileName(derivedName);
    const contentLen = Number(res.headers?.get?.("content-length") || 0);
    if (contentLen > MAX_PACK_FILE_BYTES) {
      throw new CommandError(413, `Remote file (${contentLen} bytes) exceeds 50 MiB cap`);
    }
    let buf;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_PACK_FILE_BYTES) {
            await reader.cancel().catch(() => {});
            throw new CommandError(413, `Downloaded file (>${MAX_PACK_FILE_BYTES} bytes) exceeds 50 MiB cap`);
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        try { reader.releaseLock?.(); } catch { /* ignore */ }
      }
      buf = Buffer.concat(chunks);
    } else {
      const arr = new Uint8Array(await res.arrayBuffer());
      buf = Buffer.from(arr);
    }
    if (buf.length === 0) throw new CommandError(502, "Downloaded file is empty");
    if (buf.length > MAX_PACK_FILE_BYTES) {
      throw new CommandError(413, `Downloaded file (${buf.length} bytes) exceeds 50 MiB cap`);
    }
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    if (expectedSha256 && sha256.toLowerCase() !== String(expectedSha256).trim().toLowerCase()) {
      throw new CommandError(422, `SHA-256 mismatch: expected ${expectedSha256}, got ${sha256}`);
    }
    return this.fileAsset({
      section,
      packName,
      filename: cleanFile,
      contentBase64: buf.toString("base64"),
      sourceUrl: currentUrl.toString(),
      license,
      credit
    });
  }

  importPackFile({ section, packName, filename, session, workspace, importedAssets }) {
    const { dir } = this._resolvePackDir(section, packName);
    const cleanFile = safeFileName(filename);
    const fullPath = path.resolve(dir, cleanFile);
    if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) {
      throw new CommandError(404, `Pack file "${section}/${packName}/${cleanFile}" not found`);
    }
    const ext = path.extname(cleanFile).toLowerCase();
    // 3D models & non-2D assets copy cleanly into workspace artifacts for 3D viewport / QA gates
    if ([".stl", ".obj", ".glb", ".gltf"].includes(ext)) {
      if (!this.projectsDir) throw new CommandError(500, "projectsDir unavailable");
      const artifactsDir = path.join(this.projectsDir, "_workspace", "artifacts");
      fs.mkdirSync(artifactsDir, { recursive: true });
      const destPath = path.join(artifactsDir, cleanFile);
      fs.copyFileSync(fullPath, destPath);
      const stat = fs.statSync(destPath);
      workspace?.registerArtifact?.({
        name: cleanFile,
        kind: `mesh_${ext.slice(1)}`,
        path: destPath,
        bytes: stat.size
      });
      return { ok: true, target: "workspace_artifact", filename: cleanFile, path: destPath, bytes: stat.size };
    }

    // 2D images, SVG, audio, JSON import directly into Studio's live Scene Asset Library
    const asset = importAssetFromPayload({ path: cleanFile }, { assetsDir: dir, importedAssets });
    if (session?.world) {
      session.world.addAsset(asset);
      session.audio?.syncAssets?.(session.world.assets);
      session.broadcast?.("asset_imported", { asset, version: session.world.version || 1 });
    }
    return {
      ok: true,
      target: "scene_asset",
      asset: { id: asset.id, name: asset.name, kind: asset.kind }
    };
  }
}

export function registerStockLibraryActions(registry, stockManager, { session, workspace, importedAssets }) {
  if (!stockManager) return;

  registry.register({
    name: "stock_catalog",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List post-download open-license stock sections (Open Designer Cloud Stock, Kenney CC0, Poly Haven CC0, ambientCG, Quaternius, OpenGameArt) and locally filed packs in .gamecraft-tools/packs/.",
    inputSchema: { type: "object", properties: {} },
    handler: () => stockManager.getCatalog()
  });

  registry.register({
    name: "stock_file_asset",
    roles: ["builder", "admin"],
    description: "File a generated or user-supplied asset (SVG, PNG, OBJ, STL, GLB, WAV, JSON, etc.) into .gamecraft-tools/packs/<section>/<packName>/ with a LICENSE-RECEIPT.json provenance card.",
    inputSchema: {
      type: "object",
      required: ["section", "filename"],
      properties: {
        section: { type: "string" },
        packName: { type: "string" },
        filename: { type: "string" },
        contentBase64: { type: "string" },
        contentText: { type: "string" },
        sourceUrl: { type: "string" },
        license: { type: "string" },
        credit: { type: "string" }
      }
    },
    handler: (params = {}) => stockManager.fileAsset(params)
  });

  registry.register({
    name: "stock_download",
    roles: ["admin"],
    description: "Post-download an open-license asset URL (HTTPS, SSRF-blocked, optional SHA-256) on the user's machine into .gamecraft-tools/packs/<section>/<packName>/ with LICENSE-RECEIPT.json.",
    inputSchema: {
      type: "object",
      required: ["url", "section"],
      properties: {
        url: { type: "string" },
        section: { type: "string" },
        packName: { type: "string" },
        filename: { type: "string" },
        license: { type: "string" },
        credit: { type: "string" },
        expectedSha256: { type: "string" }
      }
    },
    handler: (params = {}) => stockManager.downloadUrlToPack(params)
  });

  registry.register({
    name: "stock_import",
    roles: ["builder", "admin"],
    description: "Import a locally filed pack asset from .gamecraft-tools/packs/<section>/<packName>/<filename> directly into the active Studio scene or 3D workspace artifacts.",
    inputSchema: {
      type: "object",
      required: ["section", "packName", "filename"],
      properties: {
        section: { type: "string" },
        packName: { type: "string" },
        filename: { type: "string" }
      }
    },
    handler: (params = {}) => stockManager.importPackFile({ ...params, session, workspace, importedAssets })
  });
}
