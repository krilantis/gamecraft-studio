/**
 * GameCraft Studio — Tier B Post-Download Procedural & Specialist Addon Hub + Local SpriteBooth Bridge.
 *
 * Philosophy:
 *  - ZERO external addons or binaries are bundled in Studio's core ZIP.
 *  - Presents verified MIT procedural powerhouses (Gaea 2.0, Dungeon Crawler 3D, Material Maker,
 *    Pixelorama, EZ-Tree, Cosmo Tree Gen) with direct post-download links inside Studio.
 *  - Auto-detects an optional local `SpriteBooth` checkout (`../spritebooth` or `GAMECRAFT_SPRITEBOOTH_DIR`)
 *    so cutout rig frames & sheets can be pulled directly into Studio Assets in 1 click.
 */
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload } from "./storage.mjs";

export const PROCEDURAL_ADDONS_CATALOG = Object.freeze([
  {
    id: "gaea",
    name: "Gaea 2.0 (Godot 4.6+)",
    category: "world-terrain",
    license: "MIT",
    repo: "gaea-godot/gaea",
    url: "https://github.com/gaea-godot/gaea/releases/tag/v2.0.0-beta6",
    targetEngine: "Godot 4.6+",
    notes: "Node-graph 2D & 3D procedural terrain, biome, and cave generator with split Editor/Runtime sub-plugins."
  },
  {
    id: "dungeon-crawler-3d",
    name: "Dungeon Crawler 3D",
    category: "dungeon-3d",
    license: "MIT",
    repo: "p-lorenzo/dungeon-crawler-3d",
    url: "https://github.com/p-lorenzo/dungeon-crawler-3d",
    targetEngine: "Godot 4.6+",
    notes: "Connector-based 3D room snapping, AABB collision checks, BFS/DFS lock-and-key solvability, navmesh baking, and godot --headless tests."
  },
  {
    id: "material-maker",
    name: "Material Maker",
    category: "textures-pbr",
    license: "MIT",
    repo: "RodZill4/material-maker",
    url: "https://github.com/RodZill4/material-maker",
    targetEngine: "Standalone (Godot 4 / Unity / Unreal / Blender export)",
    notes: "Node-based procedural PBR material authoring & 3D model painting tool."
  },
  {
    id: "pixelorama",
    name: "Pixelorama",
    category: "pixel-sprites",
    license: "MIT",
    repo: "Orama-Interactive/Pixelorama",
    url: "https://github.com/Orama-Interactive/Pixelorama",
    targetEngine: "Standalone Desktop + Web/WASM",
    notes: "Open-source pixel art, tileset, and animation multitool built on Godot."
  },
  {
    id: "ez-tree",
    name: "EZ-Tree (3D Procedural Trees)",
    category: "foliage-3d",
    license: "MIT",
    repo: "dgreenheck/ez-tree",
    url: "https://github.com/dgreenheck/ez-tree",
    targetEngine: "JS/Web + GLB/OBJ export",
    notes: "Procedural 3D tree generator with direct GLB/OBJ export for Godot, Unity, Unreal, or Studio 3D->2D photoshoots."
  },
  {
    id: "cosmo-tree-gen",
    name: "Cosmo Tree Gen",
    category: "foliage-3d",
    license: "MIT",
    repo: "cosmo-tree-gen",
    url: "https://store.godotengine.org/",
    targetEngine: "Godot 4.6+",
    notes: "MIT low-poly/PSX procedural 3D tree plugin with batch seeds, LODs, collision meshes, and GLB export."
  },
  {
    id: "spritebooth",
    name: "SpriteBooth Studio (House Cutout Rig Workbench)",
    category: "sprite-rigs",
    license: "In-House Local Sidecar",
    repo: "krilantis/spritebooth",
    url: "https://github.com/krilantis/spritebooth",
    targetEngine: "Local Python + Godot playback export",
    notes: "Offline cutout rig/timeline workbench for idle/walk/run/cast/hurt/defeat cycles, spell presets, and transparent PNG sheets."
  }
]);

export class SpriteBoothBridge {
  constructor({ repoRoot, spriteboothDir = undefined, session = null, importedAssets = [] } = {}) {
    this.repoRoot = path.resolve(repoRoot || process.cwd());
    this.explicitDir = spriteboothDir;
    this.session = session;
    this.importedAssets = importedAssets;
  }

  detectDir() {
    if (this.explicitDir === false) return null;
    const candidates = [
      this.explicitDir,
      process.env.GAMECRAFT_SPRITEBOOTH_DIR,
      path.resolve(this.repoRoot, "..", "spritebooth")
    ].filter(Boolean);
    for (const c of candidates) {
      const resolved = path.resolve(c);
      if (fs.existsSync(path.join(resolved, "spritebooth")) || fs.existsSync(path.join(resolved, "output"))) {
        return resolved;
      }
    }
    return null;
  }

  getStatus() {
    const dir = this.detectDir();
    if (!dir) {
      return {
        detected: false,
        dir: null,
        outputFiles: [],
        serveCommand: "python -m spritebooth serve"
      };
    }
    const outputDir = path.join(dir, "output");
    const outputFiles = [];
    if (fs.existsSync(outputDir)) {
      for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (![".png", ".webp", ".svg", ".json"].includes(ext)) continue;
        const st = fs.statSync(path.join(outputDir, entry.name));
        outputFiles.push({ name: entry.name, bytes: st.size });
      }
    }
    return {
      detected: true,
      dir,
      outputDir: fs.existsSync(outputDir) ? outputDir : null,
      outputFiles,
      serveCommand: "python -m spritebooth serve"
    };
  }

  importOutputFile(filename) {
    const status = this.getStatus();
    if (!status.detected || !status.outputDir) {
      throw new CommandError(404, "Local SpriteBooth output directory not detected");
    }
    const clean = path.basename(String(filename || "").trim());
    if (!clean || clean !== String(filename || "").trim()) {
      throw new CommandError(400, "Filename must be a plain basename inside SpriteBooth output/");
    }
    const full = path.resolve(status.outputDir, clean);
    if (!full.startsWith(status.outputDir + path.sep) || !fs.existsSync(full)) {
      throw new CommandError(404, `SpriteBooth output file "${clean}" not found`);
    }
    const asset = importAssetFromPayload({ path: clean }, { assetsDir: status.outputDir, importedAssets: this.importedAssets });
    if (this.session?.world) {
      this.session.world.addAsset(asset);
      this.session.broadcast?.("asset_imported", { asset, version: this.session.world.version || 1 });
    }
    return {
      ok: true,
      filename: clean,
      asset: { id: asset.id, name: asset.name, kind: asset.kind }
    };
  }
}

export function registerProcgenAddonsActions(registry, spriteBoothBridge) {
  registry.register({
    name: "addons_catalog",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List post-download MIT procedural & game-engine addons (Gaea 2.0, Dungeon Crawler 3D, Material Maker, Pixelorama, EZ-Tree, Cosmo Tree Gen, SpriteBooth) and local SpriteBooth detection status.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      addons: PROCEDURAL_ADDONS_CATALOG,
      spritebooth: spriteBoothBridge ? spriteBoothBridge.getStatus() : { detected: false, outputFiles: [] }
    })
  });

  registry.register({
    name: "spritebooth_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect local SpriteBooth cutout rig workbench detection and available transparent PNG sheets/frames in output/.",
    inputSchema: { type: "object", properties: {} },
    handler: () => (spriteBoothBridge ? spriteBoothBridge.getStatus() : { detected: false, outputFiles: [] })
  });

  registry.register({
    name: "spritebooth_import",
    roles: ["builder", "admin"],
    description: "Import a verified PNG/SVG/JSON export from a local SpriteBooth output/ folder directly into Studio Assets.",
    inputSchema: {
      type: "object",
      required: ["filename"],
      properties: { filename: { type: "string" } }
    },
    handler: (params = {}) => {
      if (!spriteBoothBridge) throw new CommandError(503, "SpriteBooth bridge unavailable");
      return spriteBoothBridge.importOutputFile(params.filename);
    }
  });
}
