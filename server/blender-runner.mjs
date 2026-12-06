import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload } from "./storage.mjs";

const MAX_LOG_CHARS = 8000;

function truncate(str, max = MAX_LOG_CHARS) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

export function detectBlenderBin(explicitBin = null) {
  const configured = String(explicitBin || process.env.GAMECRAFT_BLENDER_BIN || "").trim();
  if (configured) return configured;
  const probe = spawnSync("which", ["blender"], { encoding: "utf8" });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

export function resolveBlenderPath(baseDir, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const root = path.resolve(baseDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new CommandError(400, `Blender path outside sandbox directory: ${rawPath}`);
  }
  return resolved;
}

function buildVerifyGlbScript() {
  return `import bpy, json, sys
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
glb_path = argv[0] if argv else ""
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb_path)

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
armatures = [o for o in bpy.data.objects if o.type == "ARMATURE"]
verts = sum(len(o.data.vertices) for o in meshes)
tris = sum(sum(max(0, len(p.vertices) - 2) for p in o.data.polygons) for o in meshes)
bones = sum(len(a.data.bones) for a in armatures)
actions = [a.name for a in bpy.data.actions]

min_v = [float("inf")] * 3
max_v = [float("-inf")] * 3
for o in meshes:
    for corner in o.bound_box:
        wc = o.matrix_world @ Vector(corner)
        for i in range(3):
            min_v[i] = min(min_v[i], wc[i])
            max_v[i] = max(max_v[i], wc[i])

has_bounds = bool(meshes)
bounds = {
    "min": [round(v, 4) for v in min_v] if has_bounds else [0, 0, 0],
    "max": [round(v, 4) for v in max_v] if has_bounds else [0, 0, 0],
    "size": [round(max_v[i] - min_v[i], 4) for i in range(3)] if has_bounds else [0, 0, 0]
}
report = {
    "ok": len(meshes) > 0,
    "path": glb_path,
    "meshes": len(meshes),
    "vertices": verts,
    "triangles": tris,
    "armatures": len(armatures),
    "bones": bones,
    "actions": actions,
    "bounds": bounds
}
print("GAMECRAFT_GLB_REPORT:" + json.dumps(report))
`;
}

function buildBakeSpritesheetScript() {
  return `import bpy, json, math, os, sys
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
cfg = json.loads(argv[0]) if argv else {}
out_path = cfg["output"]
frame_w = int(cfg.get("frameW", 64))
frame_h = int(cfg.get("frameH", 64))
angles = max(1, int(cfg.get("angles", 8)))
frames = max(1, int(cfg.get("frames", 1)))
iso = bool(cfg.get("isometric", True))
input_path = cfg.get("input") or ""
scene_script = cfg.get("sceneScript") or ""

bpy.ops.wm.read_factory_settings(use_empty=True)
if input_path.endswith(".blend"):
    bpy.ops.wm.open_mainfile(filepath=input_path)
elif input_path.endswith(".glb") or input_path.endswith(".gltf"):
    bpy.ops.import_scene.gltf(filepath=input_path)
elif scene_script:
    exec(compile(scene_script, "<sceneScript>", "exec"), {"bpy": bpy, "math": math})
else:
    bpy.ops.mesh.primitive_cube_add(size=1.4, location=(0, 0, 0.7))

scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items else "CYCLES"
scene.render.film_transparent = True
scene.render.resolution_x = frame_w
scene.render.resolution_y = frame_h
scene.render.image_settings.file_format = "PNG"

cam_data = bpy.data.cameras.new("BakeCam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = float(cfg.get("orthoScale", 3.2))
cam_obj = bpy.data.objects.new("BakeCam", cam_data)
scene.collection.objects.link(cam_obj)
scene.camera = cam_obj

light_data = bpy.data.lights.new("Sun", type="SUN")
light_data.energy = 3.0
light_obj = bpy.data.objects.new("Sun", light_data)
light_obj.location = (4, -4, 6)
scene.collection.objects.link(light_obj)

pivot = bpy.data.objects.new("BakePivot", None)
scene.collection.objects.link(pivot)
cam_obj.parent = pivot
cam_obj.location = (0, -6, 4.2 if iso else 0.0)
direction = Vector((0, 0, 0.5)) - cam_obj.location
cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

total = angles * frames
sheet = bpy.data.images.new("Sheet", width=frame_w * total, height=frame_h, alpha=True)
sheet_px = [0.0] * (frame_w * total * frame_h * 4)
tmp_dir = os.path.dirname(out_path)

idx = 0
for a in range(angles):
    pivot.rotation_euler = (0, 0, (2.0 * math.pi * a) / angles)
    for f in range(frames):
        scene.frame_set(f + 1)
        frame_file = os.path.join(tmp_dir, f".bake_tmp_{idx}.png")
        scene.render.filepath = frame_file
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(frame_file)
        px = list(img.pixels)
        for y in range(frame_h):
            src_row = y * frame_w * 4
            dst_row = (y * frame_w * total + idx * frame_w) * 4
            sheet_px[dst_row:dst_row + frame_w * 4] = px[src_row:src_row + frame_w * 4]
        bpy.data.images.remove(img)
        if os.path.exists(frame_file):
            os.remove(frame_file)
        idx += 1

sheet.pixels = sheet_px
sheet.filepath_raw = out_path
sheet.file_format = "PNG"
sheet.save()
print("GAMECRAFT_BAKE_REPORT:" + json.dumps({
    "ok": True,
    "output": out_path,
    "frameW": frame_w,
    "frameH": frame_h,
    "cols": total,
    "rows": 1,
    "totalFrames": total
}))
`;
}

export class BlenderRunner {
  constructor({ blenderBin, outputDir, timeoutMs = 120000 } = {}) {
    this.blenderBin = blenderBin ? String(blenderBin).trim() : null;
    this.outputDir = path.resolve(outputDir);
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 120000);
  }

  get available() {
    return Boolean(this.blenderBin);
  }

  getStatus() {
    if (!this.blenderBin) {
      return { available: false, bin: null, version: null, outputDir: this.outputDir };
    }
    const probe = spawnSync(this.blenderBin, ["--version"], { encoding: "utf8", timeout: 5000 });
    const firstLine = (probe.stdout || "").split(/\r?\n/)[0]?.trim() || null;
    return {
      available: probe.status === 0,
      bin: this.blenderBin,
      version: firstLine,
      outputDir: this.outputDir
    };
  }

  runPythonScript({ script, filename = null, args = [], timeoutMs = this.timeoutMs } = {}) {
    if (!this.blenderBin) {
      throw new CommandError(503, "Headless Blender binary is not configured or installed");
    }
    if (typeof script !== "string" || !script.trim()) {
      throw new CommandError(400, "Provide a non-empty Python script");
    }
    fs.mkdirSync(this.outputDir, { recursive: true });
    const scriptsDir = path.join(this.outputDir, ".scripts");
    fs.mkdirSync(scriptsDir, { recursive: true });
    const safeName = filename
      ? path.basename(filename).replace(/[^a-zA-Z0-9._-]+/g, "_")
      : `script_${crypto.randomBytes(4).toString("hex")}.py`;
    const scriptPath = path.join(scriptsDir, safeName.endsWith(".py") ? safeName : `${safeName}.py`);
    fs.writeFileSync(scriptPath, script, "utf8");

    const cliArgs = [
      "--background",
      "--factory-startup",
      "--python-exit-code",
      "1",
      "--python",
      scriptPath
    ];
    if (Array.isArray(args) && args.length > 0) {
      cliArgs.push("--", ...args.map((a) => String(a)));
    }

    const limit = Math.max(1000, Math.min(300000, Number(timeoutMs) || this.timeoutMs));

    return new Promise((resolve, reject) => {
      const proc = spawn(this.blenderBin, cliArgs, {
        cwd: this.outputDir,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (c) => { if (stdout.length < 2 * 1024 * 1024) stdout += c; });
      proc.stderr.on("data", (c) => { if (stderr.length < 256 * 1024) stderr += c; });

      const timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      }, limit);

      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new CommandError(502, `Failed to start Blender: ${err.message}`));
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new CommandError(504, `Headless Blender timed out after ${limit}ms`));
          return;
        }
        resolve({
          exitCode: Number(code ?? 1),
          ok: code === 0,
          scriptPath,
          stdout: truncate(stdout),
          stderr: truncate(stderr),
          rawStdout: stdout
        });
      });
    });
  }
}

function maybeImportBlenderAsset(filePath, { outputDir, session, importedAssets }) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (![".png", ".svg", ".webp"].includes(ext)) return null;
  const rel = path.relative(outputDir, filePath);
  const asset = importAssetFromPayload({ path: rel }, { assetsDir: outputDir, importedAssets });
  session.world.addAsset(asset);
  const version = session.bumpVersion();
  session.broadcast("asset_imported", { asset, version });
  session.broadcast("scene_changed", { version, source: "agent", scene: session.world.toJSON() });
  return asset;
}

export function registerBlenderActions(registry, runner) {
  if (!runner || !runner.available) return;

  registry.register({
    name: "blender_status",
    description: "Check headless Blender availability, version, and sandboxed output directory.",
    inputSchema: { type: "object", properties: {} },
    handler: () => runner.getStatus()
  });

  registry.register({
    name: "blender_run_script",
    description: "Run a deterministic Blender Python script headlessly (--background --factory-startup) inside the sandboxed output directory. Suitable for anymachine props/rigs and blueprint 3D scenes.",
    inputSchema: {
      type: "object",
      required: ["script"],
      properties: {
        script: { type: "string" },
        filename: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        output: { type: "string" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      const outputPath = params.output ? resolveBlenderPath(runner.outputDir, params.output) : null;
      if (outputPath) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      }
      const safeArgs = Array.isArray(params.args) ? params.args.map((a) => String(a)) : [];
      for (const arg of safeArgs) {
        if (arg.includes("..") || (path.isAbsolute(arg) && !arg.startsWith(runner.outputDir))) {
          throw new CommandError(400, `Blender script arg outside sandbox: ${arg}`);
        }
      }
      const res = await runner.runPythonScript({
        script: params.script,
        filename: params.filename,
        args: safeArgs,
        timeoutMs: params.timeoutMs
      });
      const autoImport = params.autoImport !== false;
      const importedAsset = res.ok && autoImport && outputPath
        ? maybeImportBlenderAsset(outputPath, { outputDir: runner.outputDir, session, importedAssets })
        : null;
      return {
        ok: res.ok,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        outputPath,
        importedAsset
      };
    }
  });

  registry.register({
    name: "blender_bake_spritesheet",
    description: "Render a 3D model (.glb/.blend) or Python sceneScript from multiple orthographic/isometric angles into a PNG spritesheet and auto-import it into GameCraft.",
    inputSchema: {
      type: "object",
      required: ["output"],
      properties: {
        output: { type: "string" },
        input: { type: "string" },
        sceneScript: { type: "string" },
        frameW: { type: "number", default: 64 },
        frameH: { type: "number", default: 64 },
        angles: { type: "number", default: 8 },
        frames: { type: "number", default: 1 },
        isometric: { type: "boolean", default: true },
        orthoScale: { type: "number", default: 3.2 },
        autoImport: { type: "boolean", default: true },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!params.output || typeof params.output !== "string") {
        throw new CommandError(400, "Provide sandboxed output PNG filename");
      }
      const outputPath = resolveBlenderPath(runner.outputDir, params.output);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      const inputPath = params.input ? resolveBlenderPath(runner.outputDir, params.input) : "";

      const cfg = {
        output: outputPath,
        input: inputPath,
        sceneScript: typeof params.sceneScript === "string" ? params.sceneScript : "",
        frameW: Math.max(16, Math.min(512, Number(params.frameW) || 64)),
        frameH: Math.max(16, Math.min(512, Number(params.frameH) || 64)),
        angles: Math.max(1, Math.min(16, Number(params.angles) || 8)),
        frames: Math.max(1, Math.min(32, Number(params.frames) || 1)),
        isometric: params.isometric !== false,
        orthoScale: Number(params.orthoScale) || 3.2
      };

      const res = await runner.runPythonScript({
        script: buildBakeSpritesheetScript(),
        filename: "gamecraft_bake_spritesheet.py",
        args: [JSON.stringify(cfg)],
        timeoutMs: params.timeoutMs
      });

      const marker = res.rawStdout.split(/\r?\n/).find((l) => l.startsWith("GAMECRAFT_BAKE_REPORT:"));
      let report = null;
      if (marker) {
        try { report = JSON.parse(marker.slice("GAMECRAFT_BAKE_REPORT:".length)); } catch { report = null; }
      }

      const autoImport = params.autoImport !== false;
      const importedAsset = res.ok && autoImport
        ? maybeImportBlenderAsset(outputPath, { outputDir: runner.outputDir, session, importedAssets })
        : null;

      return {
        ok: res.ok,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        report,
        outputPath,
        importedAsset,
        spritePatch: importedAsset
          ? {
              kind: "image",
              src: importedAsset.src,
              frameW: cfg.frameW,
              frameH: cfg.frameH,
              frame: 0
            }
          : null
      };
    }
  });

  registry.register({
    name: "blender_verify_glb",
    description: "Re-import a .glb model into a fresh headless Blender scene and verify meshes, triangles, bones, animations, and bounding box.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params) => {
      if (!params.path || typeof params.path !== "string") {
        throw new CommandError(400, "Provide sandboxed .glb path");
      }
      const glbPath = resolveBlenderPath(runner.outputDir, params.path);
      if (!fs.existsSync(glbPath)) {
        throw new CommandError(404, `GLB file not found in sandbox: ${params.path}`);
      }
      const res = await runner.runPythonScript({
        script: buildVerifyGlbScript(),
        filename: "gamecraft_verify_glb.py",
        args: [glbPath],
        timeoutMs: params.timeoutMs
      });
      const marker = res.rawStdout.split(/\r?\n/).find((l) => l.startsWith("GAMECRAFT_GLB_REPORT:"));
      let report = null;
      if (marker) {
        try { report = JSON.parse(marker.slice("GAMECRAFT_GLB_REPORT:".length)); } catch { report = null; }
      }
      return {
        ok: res.ok && Boolean(report?.ok),
        exitCode: res.exitCode,
        report,
        stdout: res.stdout,
        stderr: res.stderr
      };
    }
  });
}
