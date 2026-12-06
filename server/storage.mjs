import fs from "node:fs";
import path from "node:path";
import { normalizeScene } from "../src/engine/serialize.mjs";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED_PROJECT_IDS = new Set([
  "_qa_ledger",
  "_workspace",
  "_webapp",
  "_cutscenes",
  ".gatekeeper",
  ".data-factory",
  ".recordings"
]);

function makeSvgDataUrl(svgBody) {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svgBody)}`;
}

export const BUILTIN_ASSETS = [
  {
    id: "preset_hero_gem",
    name: "Hero Gem.svg",
    kind: "svg",
    src: makeSvgDataUrl(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><polygon points="32,4 58,24 48,58 16,58 6,24" fill="#38bdf8" stroke="#e0f2fe" stroke-width="3"/><polygon points="32,12 46,26 32,50 18,26" fill="#0284c7"/></svg>'
    )
  },
  {
    id: "preset_slime_mob",
    name: "Slime Mob.svg",
    kind: "svg",
    src: makeSvgDataUrl(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M10 46 C10 22, 54 22, 54 46 C54 54, 10 54, 10 46 Z" fill="#4ade80" stroke="#166534" stroke-width="3"/><circle cx="24" cy="36" r="4" fill="#0f172a"/><circle cx="40" cy="36" r="4" fill="#0f172a"/></svg>'
    )
  },
  {
    id: "preset_crate_tile",
    name: "Crate Tile.svg",
    kind: "svg",
    src: makeSvgDataUrl(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="6" fill="#b45309" stroke="#fde68a" stroke-width="3"/><line x1="8" y1="8" x2="56" y2="56" stroke="#78350f" stroke-width="4"/><line x1="56" y1="8" x2="8" y2="56" stroke="#78350f" stroke-width="4"/></svg>'
    )
  },
  {
    id: "preset_portal_orb",
    name: "Portal Orb.svg",
    kind: "svg",
    src: makeSvgDataUrl(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#7c3aed" stroke="#ddd6fe" stroke-width="3"/><circle cx="32" cy="32" r="14" fill="#c4b5fd"/></svg>'
    )
  }
];

export function isValidProjectId(id) {
  if (typeof id !== "string" || !SAFE_ID_RE.test(id)) return false;
  if (id.startsWith("_") || id.startsWith(".")) return false;
  if (RESERVED_PROJECT_IDS.has(id.toLowerCase())) return false;
  return true;
}

export function sanitizeProjectId(name) {
  const cleaned = String(name || "project")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  return cleaned && isValidProjectId(cleaned) ? cleaned : `proj_${Date.now()}`;
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function listProjects(projectsDir) {
  if (!projectsDir || !fs.existsSync(projectsDir)) return [];
  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    if (!isValidProjectId(id)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(projectsDir, entry.name), "utf8"));
      results.push({
        id,
        name: raw.name || id,
        updatedAt: fs.statSync(path.join(projectsDir, entry.name)).mtime.toISOString()
      });
    } catch {
      // Skip malformed JSON files
    }
  }
  return results;
}

export function getProject(projectsDir, id) {
  if (!isValidProjectId(id)) return null;
  const filePath = path.join(projectsDir, `${id}.json`);
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return { id, scene: normalizeScene(raw) };
}

export function saveProject(projectsDir, id, sceneInput) {
  if (!isValidProjectId(id)) {
    throw new Error("Invalid project id");
  }
  ensureDir(projectsDir);
  const scene = normalizeScene(sceneInput);
  const filePath = path.join(projectsDir, `${id}.json`);
  fs.writeFileSync(filePath, JSON.stringify(scene, null, 2), "utf8");
  return { id, scene };
}

function fileToAsset(filePath, name) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".svg") {
    const svg = fs.readFileSync(filePath, "utf8");
    return {
      id: `disk_${sanitizeProjectId(name)}`,
      name,
      kind: "svg",
      src: makeSvgDataUrl(svg)
    };
  }
  if (ext === ".png" || ext === ".webp") {
    const mime = ext === ".png" ? "image/png" : "image/webp";
    const b64 = fs.readFileSync(filePath).toString("base64");
    return {
      id: `disk_${sanitizeProjectId(name)}`,
      name,
      kind: "image",
      src: `data:${mime};base64,${b64}`
    };
  }
  if (ext === ".wav" || ext === ".mp3" || ext === ".ogg") {
    const mime = ext === ".wav" ? "audio/wav" : ext === ".mp3" ? "audio/mpeg" : "audio/ogg";
    const b64 = fs.readFileSync(filePath).toString("base64");
    return {
      id: `disk_${sanitizeProjectId(name)}`,
      name,
      kind: "audio",
      src: `data:${mime};base64,${b64}`
    };
  }
  if (ext === ".json") {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return {
      id: `disk_${sanitizeProjectId(name)}`,
      name,
      kind: "json",
      data: raw,
      src: ""
    };
  }
  return null;
}

export function scanAssetsDir(assetsDir) {
  if (!assetsDir || !fs.existsSync(assetsDir)) return [];
  const entries = fs.readdirSync(assetsDir, { withFileTypes: true });
  const assets = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (![".png", ".svg", ".webp", ".wav", ".mp3", ".ogg", ".json"].includes(ext)) continue;
    try {
      const asset = fileToAsset(path.join(assetsDir, entry.name), entry.name);
      if (asset) assets.push(asset);
    } catch {
      // Skip unreadable asset
    }
  }
  return assets;
}

export function importAssetFromPayload(payload, { assetsDir, importedAssets = [] } = {}) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid asset payload");
  }

  if (typeof payload.path === "string" && payload.path.trim()) {
    if (!assetsDir) {
      throw new Error("Importing by path requires --assets-dir");
    }
    const baseDir = path.resolve(assetsDir);
    const resolved = path.resolve(baseDir, payload.path.trim());
    if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
      throw new Error("Asset path outside assets directory");
    }
    if (!fs.existsSync(resolved)) {
      throw new Error("Asset file not found");
    }
    const asset = fileToAsset(resolved, path.basename(resolved));
    if (!asset) {
      throw new Error("Unsupported asset file extension");
    }
    importedAssets.push(asset);
    return asset;
  }

  if (typeof payload.src === "string" && payload.src.trim()) {
    const name = typeof payload.name === "string" && payload.name.trim()
      ? payload.name.trim().slice(0, 80)
      : `imported_${Date.now()}.svg`;
    let src = payload.src.trim();
    if (src.startsWith("<svg")) {
      src = makeSvgDataUrl(src);
    }
    const isImage = src.startsWith("data:image/");
    const isAudio = src.startsWith("data:audio/");
    if (!isImage && !isAudio) {
      throw new Error("Asset src must be a data:image/ or data:audio/ URL or raw <svg>");
    }
    const kind = isAudio ? "audio" : (payload.kind === "image" ? "image" : "svg");
    const asset = {
      id: `imp_${sanitizeProjectId(name)}_${Date.now().toString(36)}`,
      name,
      kind,
      src
    };
    importedAssets.push(asset);
    return asset;
  }

  throw new Error("Provide { name, kind, src } or { path }");
}
