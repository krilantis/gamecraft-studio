/**
 * GameCraft Studio — "Here, Use This" External Game Engine Bridge (Godot 4 MIT + Unity).
 *
 * Philosophy:
 *  - ZERO external engine binaries are bundled in GameCraft Studio's core ZIP.
 *  - Studio ships direct official post-download links (Godot 4 MIT & Unity Hub), auto-detects
 *    locally installed editors, and provides 1-click "Here, Use This" project exporters that turn
 *    any GameCraft scene + sprites + audio + 3D models into a ready-to-open Godot 4 project or
 *    Unity `Assets/GameCraftImport/` handoff package (with drop-in C# importer script).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { sanitizeProjectId } from "./storage.mjs";

export const EXTERNAL_ENGINES = Object.freeze([
  {
    id: "godot",
    name: "Godot Engine 4",
    license: "MIT (100% Free & Open Source, zero royalties)",
    downloadUrl: "https://godotengine.org/download/",
    releasesUrl: "https://github.com/godotengine/godot/releases",
    headlessCapable: true,
    notes: "Single standalone binary (~50 MB), plain-text .tscn / project.godot files, full CLI headless export.",
    recommendedAddons: [
      {
        id: "dungeon-crawler-3d",
        name: "Dungeon Crawler 3D",
        license: "MIT",
        repo: "p-lorenzo/dungeon-crawler-3d",
        url: "https://github.com/p-lorenzo/dungeon-crawler-3d",
        addonPath: "addons/dungeon_crawler_3d",
        notes: "Procedural 3D room-connector dungeon generator with AABB validation, BFS/DFS lock-and-key solvability, navmesh baking, FPC demo, and godot --headless tests."
      }
    ]
  },
  {
    id: "unity",
    name: "Unity (Unity Hub)",
    license: "Proprietary (Unity Personal free tier subject to Unity terms)",
    downloadUrl: "https://unity.com/download",
    releasesUrl: "https://unity.com/releases/editor/archive",
    headlessCapable: true,
    notes: "One-click Unity Hub download. Drop exported GameCraftImport/ folder into Assets/ and click GameCraft -> Import Scene."
  }
]);

function detectBinary(candidates) {
  for (const c of candidates) {
    if (!c) continue;
    if (path.isAbsolute(c)) {
      if (fs.existsSync(c)) return c;
      continue;
    }
    const probe = spawnSync("which", [c], { encoding: "utf8", timeout: 2000 });
    if (probe.status === 0) {
      const found = String(probe.stdout || "").trim().split(/\r?\n/)[0];
      if (found && fs.existsSync(found)) return found;
    }
  }
  return null;
}

function hexToRgbaFloats(hex, fallback = [0.2, 0.83, 0.6, 1.0]) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || "").trim());
  if (!m) return fallback;
  return [
    Math.round((parseInt(m[1].slice(0, 2), 16) / 255) * 1000) / 1000,
    Math.round((parseInt(m[1].slice(2, 4), 16) / 255) * 1000) / 1000,
    Math.round((parseInt(m[1].slice(4, 6), 16) / 255) * 1000) / 1000,
    1.0
  ];
}

function decodeAssetDataUrl(src) {
  const s = String(src || "").trim();
  const b64Match = /^data:([^;]+);base64,(.+)$/s.exec(s);
  if (b64Match) {
    return { mime: b64Match[1], buf: Buffer.from(b64Match[2], "base64") };
  }
  const utf8Svg = /^data:image\/svg\+xml(?:;(?:charset=)?utf-?8)?,(.+)$/is.exec(s);
  if (utf8Svg) {
    return { mime: "image/svg+xml", buf: Buffer.from(decodeURIComponent(utf8Svg[1]), "utf8") };
  }
  if (s.startsWith("<svg")) {
    return { mime: "image/svg+xml", buf: Buffer.from(s, "utf8") };
  }
  return null;
}

function safeExtForAsset(asset, mime = "") {
  const existing = path.extname(String(asset.name || "")).toLowerCase();
  if ([".png", ".svg", ".webp", ".wav", ".mp3", ".ogg", ".json"].includes(existing)) return existing;
  if (mime.includes("svg")) return ".svg";
  if (mime.includes("png")) return ".png";
  if (mime.includes("webp")) return ".webp";
  if (mime.includes("wav")) return ".wav";
  if (mime.includes("ogg")) return ".ogg";
  if (mime.includes("mpeg") || mime.includes("mp3")) return ".mp3";
  return ".bin";
}

function writeSceneAssets(scene, artifactsDir, dirs) {
  const exported = { sprites: [], audio: [], models: [] };
  const assets = Array.isArray(scene.assets) ? scene.assets : [];

  for (const a of assets) {
    const decoded = decodeAssetDataUrl(a.src);
    if (!decoded) continue;
    const ext = safeExtForAsset(a, decoded.mime);
    const stem = sanitizeProjectId(path.basename(a.name || a.id || "asset", ext));
    const fname = `${stem}${ext}`;
    const isAudio = a.kind === "audio" || decoded.mime.startsWith("audio/");
    const targetDir = isAudio ? dirs.audio : dirs.sprites;
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, fname), decoded.buf);
    (isAudio ? exported.audio : exported.sprites).push(fname);
  }

  // Also include any 3D STL/OBJ/GLB artifacts currently in _workspace/artifacts/
  if (artifactsDir && fs.existsSync(artifactsDir)) {
    for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (![".stl", ".obj", ".glb", ".gltf"].includes(ext)) continue;
      fs.mkdirSync(dirs.models, { recursive: true });
      fs.copyFileSync(path.join(artifactsDir, entry.name), path.join(dirs.models, entry.name));
      exported.models.push(entry.name);
    }
  }
  return exported;
}

export class ExternalEngineBridge {
  constructor({ projectsDir, toolsDir, workspace = null, session = null } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.toolsDir = path.resolve(toolsDir || path.join(process.cwd(), ".gamecraft-tools"));
    this.workspace = workspace;
    this.session = session;
    this.artifactsDir = path.join(this.projectsDir, "_workspace", "artifacts");
    this.exportsDir = path.join(this.artifactsDir, "exports");
  }

  getStatus() {
    const godotBin = detectBinary([
      process.env.GAMECRAFT_GODOT_BIN,
      path.join(this.toolsDir, "engines", "godot", "godot"),
      path.join(this.toolsDir, "engines", "godot", "godot4"),
      "godot4",
      "godot"
    ]);
    const unityBin = detectBinary([
      process.env.GAMECRAFT_UNITY_BIN,
      "unity-editor",
      "unityhub"
    ]);
    return {
      engines: EXTERNAL_ENGINES.map((e) => ({
        ...e,
        installed: e.id === "godot" ? Boolean(godotBin) : Boolean(unityBin),
        binaryPath: e.id === "godot" ? godotBin : unityBin
      })),
      exportsDir: this.exportsDir
    };
  }

  exportGodotProject({ name = "" } = {}) {
    const scene = this.session?.world?.toJSON?.();
    if (!scene) throw new CommandError(400, "No active Studio scene to export");
    const slug = sanitizeProjectId(name || scene.name || "gamecraft_godot");
    const outDir = path.join(this.exportsDir, `godot_${slug}`);
    const scenesDir = path.join(outDir, "scenes");
    const scriptsDir = path.join(outDir, "scripts");
    const spritesDir = path.join(outDir, "assets", "sprites");
    const audioDir = path.join(outDir, "assets", "audio");
    const modelsDir = path.join(outDir, "assets", "models");
    fs.mkdirSync(scenesDir, { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });

    const copied = writeSceneAssets(scene, this.artifactsDir, {
      sprites: spritesDir,
      audio: audioDir,
      models: modelsDir
    });

    const width = Math.max(320, Math.round(Number(scene.width) || 960));
    const height = Math.max(240, Math.round(Number(scene.height) || 540));
    const projectGodot = [
      "; Engine configuration file generated by GameCraft Studio",
      "config_version=5",
      "",
      "[application]",
      `config/name="${String(scene.name || slug).replace(/"/g, "'")}"`,
      'run/main_scene="res://scenes/Main.tscn"',
      'config/features=PackedStringArray("4.3", "GL Compatibility")',
      "",
      "[display]",
      `window/size/viewport_width=${width}`,
      `window/size/viewport_height=${height}`,
      "",
      "[rendering]",
      'renderer/rendering_method="gl_compatibility"',
      ""
    ].join("\n");
    fs.writeFileSync(path.join(outDir, "project.godot"), projectGodot, "utf8");

    const entities = Array.isArray(scene.entities) ? scene.entities : [];
    const extResources = [];
    const subResources = [];
    const nodes = ['[node name="Main" type="Node2D"]', "", '[node name="Camera2D" type="Camera2D" parent="."]', `position = Vector2(${width / 2}, ${height / 2})`, ""];

    let subIdx = 1;
    let extIdx = 1;
    const generatedScripts = [];

    for (const ent of entities) {
      const nodeName = sanitizeProjectId(ent.name || ent.id || "Entity").replace(/^(\d)/, "E_$1");
      const tr = ent.transform || ent;
      const x = Math.round(Number(tr.x) || 0);
      const y = Math.round(Number(tr.y) || 0);
      const w = Math.max(4, Math.round(Number(tr.w ?? tr.width) || 32));
      const h = Math.max(4, Math.round(Number(tr.h ?? tr.height) || 32));
      const tag = String(ent.collider?.tag || "").toLowerCase();
      const isPlayer = tag === "player" || (ent.tags || []).includes("player") || ent.name?.toLowerCase() === "player";
      const isSolid = Boolean(ent.collider?.solid);
      const nodeType = isPlayer ? "CharacterBody2D" : isSolid ? "StaticBody2D" : "Area2D";

      const shapeId = `RectShape_${subIdx++}`;
      subResources.push(
        `[sub_resource type="RectangleShape2D" id="${shapeId}"]`,
        `size = Vector2(${w}, ${h})`,
        ""
      );

      const scriptCode = typeof ent.script === "string"
        ? ent.script.trim()
        : (typeof ent.script?.code === "string" ? ent.script.code.trim() : "");
      const sceneGravity = Number.isFinite(Number(scene.gravityY))
        ? Number(scene.gravityY)
        : (Number.isFinite(Number(scene.gravity)) ? Number(scene.gravity) : 980);

      let scriptExtId = null;
      if (isPlayer || scriptCode) {
        const scriptFile = `${nodeName}.gd`;
        scriptExtId = `Script_${extIdx++}`;
        extResources.push(`[ext_resource type="Script" path="res://scripts/${scriptFile}" id="${scriptExtId}"]`);
        const playerLines = sceneGravity === 0
          ? [
              "const SPEED := 220.0",
              "",
              "func _physics_process(_delta: float) -> void:",
              '\tvar vec := Vector2(Input.get_axis("ui_left", "ui_right"), Input.get_axis("ui_up", "ui_down"))',
              "\tvelocity = vec.normalized() * SPEED",
              "\tmove_and_slide()"
            ]
          : [
              "const SPEED := 240.0",
              "const JUMP_VELOCITY := -420.0",
              `const GRAVITY := ${sceneGravity}.0`,
              "",
              "func _physics_process(delta: float) -> void:",
              "\tif not is_on_floor():",
              "\t\tvelocity.y += GRAVITY * delta",
              '\tif Input.is_action_just_pressed("ui_accept") and is_on_floor():',
              "\t\tvelocity.y = JUMP_VELOCITY",
              '\tvar dir := Input.get_axis("ui_left", "ui_right")',
              "\tvelocity.x = dir * SPEED",
              "\tmove_and_slide()"
            ];
        const gdBody = [
          `extends ${nodeType}`,
          `# Exported from GameCraft Studio entity "${ent.name || nodeName}"`,
          ...(isPlayer ? playerLines : ["func _ready() -> void:", "\tpass"]),
          ...(scriptCode
            ? ["", "# --- Original GameCraft JS reference ---", ...scriptCode.split(/\r?\n/).map((l) => `# ${l}`)]
            : []),
          ""
        ].join("\n");
        fs.writeFileSync(path.join(scriptsDir, scriptFile), gdBody, "utf8");
        generatedScripts.push(`scripts/${scriptFile}`);
      }

      const [r, g, b, a] = hexToRgbaFloats(ent.sprite?.color || "#34d399");
      nodes.push(`[node name="${nodeName}" type="${nodeType}" parent="."]`);
      nodes.push(`position = Vector2(${x + w / 2}, ${y + h / 2})`);
      if (scriptExtId) nodes.push(`script = ExtResource("${scriptExtId}")`);
      nodes.push("");
      nodes.push(`[node name="Visual" type="ColorRect" parent="${nodeName}"]`);
      nodes.push(`offset_left = ${-w / 2}`);
      nodes.push(`offset_top = ${-h / 2}`);
      nodes.push(`offset_right = ${w / 2}`);
      nodes.push(`offset_bottom = ${h / 2}`);
      nodes.push(`color = Color(${r}, ${g}, ${b}, ${a})`);
      nodes.push("");
      nodes.push(`[node name="Collision" type="CollisionShape2D" parent="${nodeName}"]`);
      nodes.push(`shape = SubResource("${shapeId}")`);
      nodes.push("");
    }

    const tscn = [
      `[gd_scene load_steps=${extResources.length + subResources.length / 3 + 1} format=3]`,
      "",
      ...extResources,
      ...(extResources.length ? [""] : []),
      ...subResources,
      ...nodes
    ].join("\n");
    const mainScenePath = path.join(scenesDir, "Main.tscn");
    fs.writeFileSync(mainScenePath, tscn, "utf8");

    const readme = [
      `GameCraft Studio -> Godot 4 Export (${slug})`,
      "===========================================",
      "1. Download Godot 4 (MIT, free & open source): https://godotengine.org/download/",
      "2. Open Godot Project Manager -> Import -> select project.godot in this folder.",
      "3. Open scenes/Main.tscn and press F5 to play.",
      `Entities exported: ${entities.length}`,
      `Scripts generated: ${generatedScripts.length}`,
      `Assets copied: ${copied.sprites.length} sprites, ${copied.audio.length} audio, ${copied.models.length} 3D models`,
      ""
    ].join("\n");
    fs.writeFileSync(path.join(outDir, "README-OPEN-IN-GODOT.txt"), readme, "utf8");

    this.workspace?.registerArtifact?.({
      name: `exports/godot_${slug}/project.godot`,
      kind: "godot_project",
      path: path.join(outDir, "project.godot"),
      bytes: fs.statSync(path.join(outDir, "project.godot")).size
    });

    return {
      ok: true,
      engine: "godot",
      dir: outDir,
      projectFile: path.join(outDir, "project.godot"),
      mainScene: mainScenePath,
      entityCount: entities.length,
      scripts: generatedScripts,
      assets: copied
    };
  }

  exportUnityPackage({ name = "" } = {}) {
    const scene = this.session?.world?.toJSON?.();
    if (!scene) throw new CommandError(400, "No active Studio scene to export");
    const slug = sanitizeProjectId(name || scene.name || "gamecraft_unity");
    const outDir = path.join(this.exportsDir, `unity_${slug}`);
    const editorDir = path.join(outDir, "Editor");
    const spritesDir = path.join(outDir, "Sprites");
    const audioDir = path.join(outDir, "Audio");
    const modelsDir = path.join(outDir, "Models");
    fs.mkdirSync(editorDir, { recursive: true });

    const copied = writeSceneAssets(scene, this.artifactsDir, {
      sprites: spritesDir,
      audio: audioDir,
      models: modelsDir
    });

    const gravityVal = Number.isFinite(Number(scene.gravityY))
      ? Number(scene.gravityY)
      : (Number.isFinite(Number(scene.gravity)) ? Number(scene.gravity) : 980);

    const manifest = {
      schema_version: 1,
      exportedBy: "GameCraft Studio",
      sceneName: scene.name || slug,
      width: Number(scene.width) || 960,
      height: Number(scene.height) || 540,
      gravity: gravityVal,
      entities: (scene.entities || []).map((e) => {
        const tr = e.transform || e;
        const scriptCode = typeof e.script === "string"
          ? e.script.trim()
          : (typeof e.script?.code === "string" ? e.script.code.trim() : "");
        return {
          id: e.id,
          name: e.name || e.id,
          x: Number(tr.x) || 0,
          y: Number(tr.y) || 0,
          width: Number(tr.w ?? tr.width) || 32,
          height: Number(tr.h ?? tr.height) || 32,
          color: e.sprite?.color || "#34d399",
          solid: Boolean(e.collider?.solid),
          tag: e.collider?.tag || "",
          hasScript: Boolean(scriptCode)
        };
      }),
      assets: copied
    };
    const manifestPath = path.join(outDir, "SceneManifest.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    const importerCs = `// Drop this folder into Assets/GameCraftImport/ inside any Unity project,
// then click: GameCraft -> Import Scene in the Unity menu bar.
#if UNITY_EDITOR
using System;
using System.IO;
using UnityEditor;
using UnityEngine;

public static class GameCraftSceneImporter
{
    [Serializable] private class EntityDef { public string name; public float x, y, width, height; public string color; public bool solid; }
    [Serializable] private class Manifest { public string sceneName; public float width, height; public EntityDef[] entities; }

    [MenuItem("GameCraft/Import Scene")]
    public static void ImportScene()
    {
        var guids = AssetDatabase.FindAssets("SceneManifest");
        if (guids.Length == 0) { Debug.LogError("SceneManifest.json not found in Assets."); return; }
        var manifestPath = AssetDatabase.GUIDToAssetPath(guids[0]);
        var data = JsonUtility.FromJson<Manifest>(File.ReadAllText(manifestPath));
        var root = new GameObject(string.IsNullOrEmpty(data.sceneName) ? "GameCraftScene" : data.sceneName);
        const float ppu = 64f;
        foreach (var e in data.entities)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Quad);
            go.name = string.IsNullOrEmpty(e.name) ? "Entity" : e.name;
            go.transform.SetParent(root.transform, false);
            go.transform.position = new Vector3((e.x + e.width * 0.5f) / ppu, (data.height - (e.y + e.height * 0.5f)) / ppu, 0f);
            go.transform.localScale = new Vector3(e.width / ppu, e.height / ppu, 1f);
            if (ColorUtility.TryParseHtmlString(e.color, out var col))
            {
                var r = go.GetComponent<Renderer>();
                if (r != null) r.sharedMaterial.color = col;
            }
            var col2d = go.AddComponent<BoxCollider2D>();
            col2d.isTrigger = !e.solid;
        }
        Debug.Log($"GameCraft imported {data.entities.Length} entities into '{root.name}'.");
    }
}
#endif
`;
    const importerPath = path.join(editorDir, "GameCraftSceneImporter.cs");
    fs.writeFileSync(importerPath, importerCs, "utf8");

    const readme = [
      `GameCraft Studio -> Unity Handoff Package (${slug})`,
      "==================================================",
      "1. Download Unity Hub: https://unity.com/download",
      "2. Copy this entire folder into your Unity project's Assets/GameCraftImport/ directory.",
      "3. In Unity's top menu bar, click: GameCraft -> Import Scene.",
      `Entities exported: ${manifest.entities.length}`,
      `Assets copied: ${copied.sprites.length} sprites, ${copied.audio.length} audio, ${copied.models.length} 3D models`,
      ""
    ].join("\n");
    fs.writeFileSync(path.join(outDir, "README-OPEN-IN-UNITY.txt"), readme, "utf8");

    this.workspace?.registerArtifact?.({
      name: `exports/unity_${slug}/SceneManifest.json`,
      kind: "unity_export",
      path: manifestPath,
      bytes: fs.statSync(manifestPath).size
    });

    return {
      ok: true,
      engine: "unity",
      dir: outDir,
      manifestPath,
      importerPath,
      entityCount: manifest.entities.length,
      assets: copied
    };
  }
}

export function registerEngineBridgeActions(registry, bridge) {
  if (!bridge) return;

  registry.register({
    name: "engine_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect External Game Engine bridges (Godot 4 MIT + Unity Hub download links, local install detection, and exports folder).",
    inputSchema: { type: "object", properties: {} },
    handler: () => bridge.getStatus()
  });

  registry.register({
    name: "engine_export_godot",
    roles: ["builder", "admin"],
    description: "Export the active Studio scene, sprites, audio, and 3D models as a ready-to-open Godot 4 project (project.godot, scenes/Main.tscn, GDScript stubs, assets/).",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
    handler: (params = {}) => bridge.exportGodotProject(params)
  });

  registry.register({
    name: "engine_export_unity",
    roles: ["builder", "admin"],
    description: "Export the active Studio scene, sprites, audio, and 3D models as a ready-to-drop Unity Assets/GameCraftImport/ package (SceneManifest.json + Editor/GameCraftSceneImporter.cs).",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
    handler: (params = {}) => bridge.exportUnityPackage(params)
  });
}
