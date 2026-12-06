/**
 * GameCraft Studio — Headless 3D -> 2D Photoshoot Engine (Dual Backend).
 *
 * Backend 1 (Optional Post-Installed Sidecar):
 *   `gamecraft-photoshoot` built from `sidecars/craft-photoshoot/` on `storytold/craft-libs`
 *   (`craft-mesh`, `craft-mesh-ops`, `craft-pbr`, `craft-raster3d`, MIT OR Apache-2.0, zero unsafe).
 *   Supports STL/OBJ/PLY/glTF/GLB/3MF/FBX/DAE -> CPU PBR IBL RGBA PNGs + depth maps.
 *
 * Backend 2 (Built-in Zero-Dependency Node 22 CPU Rasterizer):
 *   Works out of the box with ZERO compilers, ZERO GPU, and ZERO browser required.
 *   Parses binary/ASCII STL & Wavefront OBJ, computes studio two-point Lambert+specular shading
 *   with z-buffer triangle rasterization, encodes genuine transparent-background RGBA PNGs via
 *   `node:zlib`, rotates across N turntable angles (0..315 deg), saves PNGs + contact sheet +
 *   `timeline.json` + SubRip `captions.srt` into protected `.recordings/`, and can auto-import
 *   the hero shot into Studio's 2D Asset Library.
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload, sanitizeProjectId } from "./storage.mjs";
import { buildSrtFromBeats } from "./studio-recorder.mjs";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function encodeRgbaPng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0))
  ]);
}

/**
 * Parse binary STL, ASCII STL, or Wavefront OBJ into a flat array of triangles:
 * [{ a: [x,y,z], b: [x,y,z], c: [x,y,z] }, ...]
 */
export function parseMeshTriangles(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  const tris = [];

  if (ext === ".stl") {
    const isBinary = buf.length >= 84 && 84 + buf.readUInt32LE(80) * 50 === buf.length;
    if (isBinary) {
      const count = buf.readUInt32LE(80);
      let off = 84;
      for (let i = 0; i < count; i++) {
        const a = [buf.readFloatLE(off + 12), buf.readFloatLE(off + 16), buf.readFloatLE(off + 20)];
        const b = [buf.readFloatLE(off + 24), buf.readFloatLE(off + 28), buf.readFloatLE(off + 32)];
        const c = [buf.readFloatLE(off + 36), buf.readFloatLE(off + 40), buf.readFloatLE(off + 44)];
        tris.push({ a, b, c });
        off += 50;
      }
      return tris;
    }
    // ASCII STL
    const text = buf.toString("utf8");
    const vRe = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
    const verts = [];
    let m;
    while ((m = vRe.exec(text)) !== null) {
      verts.push([Number(m[1]), Number(m[2]), Number(m[3])]);
      if (verts.length === 3) {
        tris.push({ a: verts[0], b: verts[1], c: verts[2] });
        verts.length = 0;
      }
    }
    return tris;
  }

  if (ext === ".obj") {
    const text = buf.toString("utf8");
    const verts = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("v ")) {
        const p = line.split(/\s+/);
        if (p.length >= 4) verts.push([Number(p[1]), Number(p[2]), Number(p[3])]);
      } else if (line.startsWith("f ")) {
        const p = line.split(/\s+/).slice(1).map((tok) => {
          const idx = parseInt(tok.split("/")[0], 10);
          return idx < 0 ? verts.length + idx : idx - 1;
        });
        for (let i = 1; i + 1 < p.length; i++) {
          const a = verts[p[0]], b = verts[p[i]], c = verts[p[i + 1]];
          if (a && b && c) tris.push({ a, b, c });
        }
      }
    }
    return tris;
  }

  throw new CommandError(400, `Built-in CPU rasterizer supports .stl and .obj; install the optional craft-libs photoshoot sidecar for ${ext}`);
}

function parseHexRgb(hex, fallback = [52, 211, 153]) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || "").trim());
  if (!m) return fallback;
  return [
    parseInt(m[1].slice(0, 2), 16),
    parseInt(m[1].slice(2, 4), 16),
    parseInt(m[1].slice(4, 6), 16)
  ];
}

/**
 * Software CPU z-buffered shaded 3D -> 2D orthographic/perspective renderer.
 */
export function rasterizeTrianglesToRgba(tris, {
  width = 256,
  height = 256,
  yawDeg = 0,
  pitchDeg = 22,
  baseColor = "#34d399",
  bgRgba = [0, 0, 0, 0]
} = {}) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = bgRgba[0];
    rgba[i * 4 + 1] = bgRgba[1];
    rgba[i * 4 + 2] = bgRgba[2];
    rgba[i * 4 + 3] = bgRgba[3];
  }
  if (!tris.length) return rgba;

  // Normalize mesh to unit sphere centered at origin
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const t of tris) {
    for (const v of [t.a, t.b, t.c]) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] > maxZ) maxZ = v[2];
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const radius = Math.max(1e-5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.52);

  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);

  const project = (v) => {
    const x0 = (v[0] - cx) / radius;
    const y0 = (v[1] - cy) / radius;
    const z0 = (v[2] - cz) / radius;
    // Rotate around Y (yaw)
    const x1 = x0 * cyaw + z0 * syaw;
    const z1 = -x0 * syaw + z0 * cyaw;
    // Rotate around X (pitch)
    const y2 = y0 * cp - z1 * sp;
    const z2 = y0 * sp + z1 * cp;
    // Gentle perspective
    const camZ = 3.2 - z2;
    const persp = 2.4 / Math.max(0.4, camZ);
    const scale = Math.min(width, height) * 0.46;
    return [
      width * 0.5 + x1 * persp * scale,
      height * 0.5 - y2 * persp * scale,
      z2,
      x1, y2, z2
    ];
  };

  const zBuf = new Float32Array(width * height).fill(-Infinity);
  const [br, bg, bb] = parseHexRgb(baseColor);
  // Key light + cool rim light
  const keyL = [0.48, 0.72, 0.5];
  const rimL = [-0.6, 0.3, -0.74];

  for (const t of tris) {
    const p0 = project(t.a);
    const p1 = project(t.b);
    const p2 = project(t.c);

    // Camera-space normal
    const ux = p1[3] - p0[3], uy = p1[4] - p0[4], uz = p1[5] - p0[5];
    const vx = p2[3] - p0[3], vy = p2[4] - p0[4], vz = p2[5] - p0[5];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nlen = Math.hypot(nx, ny, nz);
    if (nlen < 1e-8) continue;
    nx /= nlen; ny /= nlen; nz /= nlen;

    // Two-sided lighting fallback for any inverted meshes while keeping depth accurate
    if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }

    const diffKey = Math.max(0, nx * keyL[0] + ny * keyL[1] + nz * keyL[2]);
    const diffRim = Math.max(0, nx * rimL[0] + ny * rimL[1] + nz * rimL[2]);
    // Half-vector specular
    const hx = keyL[0], hy = keyL[1], hz = keyL[2] + 1;
    const hlen = Math.hypot(hx, hy, hz) || 1;
    const spec = Math.pow(Math.max(0, (nx * hx + ny * hy + nz * hz) / hlen), 20) * 0.35;

    const shade = 0.22 + diffKey * 0.72;
    const r = Math.min(255, Math.round(br * shade + 48 * diffRim + 255 * spec));
    const g = Math.min(255, Math.round(bg * shade + 160 * diffRim + 255 * spec));
    const b = Math.min(255, Math.round(bb * shade + 240 * diffRim + 255 * spec));

    const minPx = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
    const maxPx = Math.min(width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    const minPy = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
    const maxPy = Math.min(height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    if (Math.abs(area) < 1e-5) continue;
    const invArea = 1 / area;

    for (let py = minPy; py <= maxPy; py++) {
      const y = py + 0.5;
      for (let px = minPx; px <= maxPx; px++) {
        const x = px + 0.5;
        const w0 = ((p1[0] - x) * (p2[1] - y) - (p1[1] - y) * (p2[0] - x)) * invArea;
        const w1 = ((p2[0] - x) * (p0[1] - y) - (p2[1] - y) * (p0[0] - x)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const z = w0 * p0[2] + w1 * p1[2] + w2 * p2[2];
          const idx = py * width + px;
          if (z > zBuf[idx]) {
            zBuf[idx] = z;
            const o = idx * 4;
            rgba[o] = r;
            rgba[o + 1] = g;
            rgba[o + 2] = b;
            rgba[o + 3] = 255;
          }
        }
      }
    }
  }
  return rgba;
}

export class PbrPhotoshootRunner {
  constructor({ projectsDir, toolsDir, photoshootBin = undefined, session = null, importedAssets = [] } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.toolsDir = path.resolve(toolsDir || path.join(process.cwd(), ".gamecraft-tools"));
    this.photoshootBin = photoshootBin;
    this.session = session;
    this.importedAssets = importedAssets;
    this.recordingsDir = path.join(this.projectsDir, ".recordings");
    this.artifactsDir = path.join(this.projectsDir, "_workspace", "artifacts");
  }

  detectSidecarBin() {
    if (this.photoshootBin === false) return null;
    const candidates = [
      this.photoshootBin,
      process.env.GAMECRAFT_PHOTOSHOOT_BIN,
      path.join(this.toolsDir, "bin", process.platform === "win32" ? "gamecraft-photoshoot.exe" : "gamecraft-photoshoot")
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return path.resolve(c);
    }
    return null;
  }

  getStatus() {
    const sidecarBin = this.detectSidecarBin();
    return {
      sidecarInstalled: Boolean(sidecarBin),
      sidecarBin,
      activeBackend: sidecarBin ? "craft-libs-pbr" : "builtin-cpu-rasterizer",
      supportedFormats: sidecarBin
        ? [".stl", ".obj", ".ply", ".glb", ".gltf", ".3mf", ".fbx", ".dae"]
        : [".stl", ".obj"],
      installCommand: "npm run install-suite -- --build-photoshoot"
    };
  }

  _resolveModelPath(artifact) {
    const raw = String(artifact || "").trim();
    if (!raw) throw new CommandError(400, "Specify artifact filename (e.g. gear.stl) inside workspace artifacts");
    const base = path.basename(raw);
    const full = path.resolve(this.artifactsDir, base);
    if (!full.startsWith(this.artifactsDir + path.sep) || !fs.existsSync(full)) {
      throw new CommandError(404, `3D artifact "${base}" not found in workspace artifacts`);
    }
    return full;
  }

  async renderTurntable({
    artifact,
    angles = 8,
    width = 256,
    height = 256,
    pitchDeg = 22,
    baseColor = "#34d399",
    makeSpriteSheet = true,
    importHeroToAssets = true
  } = {}) {
    const modelPath = this._resolveModelPath(artifact);
    const nAngles = Math.max(1, Math.min(36, Math.round(Number(angles) || 8)));
    const w = Math.max(32, Math.min(1024, Math.round(Number(width) || 256)));
    const h = Math.max(32, Math.min(1024, Math.round(Number(height) || 256)));
    const pitch = Math.max(-85, Math.min(85, Number(pitchDeg) || 22));

    const stem = sanitizeProjectId(path.basename(modelPath, path.extname(modelPath)));
    const id = `shoot_${stem}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const outDir = path.join(this.recordingsDir, id);
    const framesDir = path.join(outDir, "frames");
    fs.mkdirSync(framesDir, { recursive: true });

    const sidecarBin = this.detectSidecarBin();
    let backend = "builtin-cpu-rasterizer";
    const frames = [];
    const beats = [];
    let heroPngBuf = null;
    let spriteSheetPath = null;

    if (sidecarBin) {
      backend = "craft-libs-pbr";
      const run = await new Promise((resolve, reject) => {
        const proc = spawn(sidecarBin, [
          "--input", modelPath,
          "--out-dir", framesDir,
          "--angles", String(nAngles),
          "--width", String(w),
          "--height", String(h),
          "--pitch", String(pitch)
        ], { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        const timer = setTimeout(() => {
          try { proc.kill("SIGKILL"); } catch { /* ignore */ }
          reject(new CommandError(504, "craft-libs photoshoot sidecar timed out"));
        }, 60000);
        proc.stderr.setEncoding("utf8");
        proc.stderr.on("data", (d) => { if (stderr.length < 8192) stderr += d; });
        proc.on("error", (e) => { clearTimeout(timer); reject(new CommandError(500, e.message)); });
        proc.on("close", (code) => { clearTimeout(timer); resolve({ code, stderr }); });
      });
      if (run.code !== 0) {
        throw new CommandError(500, `craft-libs photoshoot sidecar failed (${run.code}): ${run.stderr.slice(-240)}`);
      }
      for (let i = 0; i < nAngles; i++) {
        const deg = Math.round((360 / nAngles) * i);
        const fname = `${String(i + 1).padStart(4, "0")}.png`;
        const fpath = path.join(framesDir, fname);
        if (!fs.existsSync(fpath)) continue;
        const pngBuf = fs.readFileSync(fpath);
        if (i === 0) heroPngBuf = pngBuf;
        frames.push({ index: i + 1, file: `frames/${fname}`, angleDeg: deg, bytes: pngBuf.length, width: w, height: h });
        beats.push({ kind: "frame", offsetMs: i * 500, label: `angle_${deg}deg`, caption: `PBR 3D -> 2D: ${stem} (${deg} deg)` });
      }
    } else {
      const tris = parseMeshTriangles(modelPath);
      if (tris.length === 0) throw new CommandError(400, "3D model contains zero triangles");
      const rawFrames = [];
      for (let i = 0; i < nAngles; i++) {
        const deg = Math.round((360 / nAngles) * i);
        const rgba = rasterizeTrianglesToRgba(tris, {
          width: w,
          height: h,
          yawDeg: deg,
          pitchDeg: pitch,
          baseColor
        });
        rawFrames.push(rgba);
        const pngBuf = encodeRgbaPng(w, h, rgba);
        if (i === 0) heroPngBuf = pngBuf;
        const fname = `${String(i + 1).padStart(4, "0")}.png`;
        fs.writeFileSync(path.join(framesDir, fname), pngBuf);
        frames.push({ index: i + 1, file: `frames/${fname}`, angleDeg: deg, bytes: pngBuf.length, width: w, height: h });
        beats.push({ kind: "frame", offsetMs: i * 500, label: `angle_${deg}deg`, caption: `3D -> 2D Photoshoot: ${stem} (${deg} deg)` });
      }
      if (makeSpriteSheet && rawFrames.length > 0) {
        const sheetW = w * rawFrames.length;
        const sheetRgba = Buffer.alloc(sheetW * h * 4);
        for (let i = 0; i < rawFrames.length; i++) {
          const src = rawFrames[i];
          for (let y = 0; y < h; y++) {
            src.copy(sheetRgba, (y * sheetW + i * w) * 4, y * w * 4, (y + 1) * w * 4);
          }
        }
        spriteSheetPath = path.join(outDir, `${stem}_spritesheet.png`);
        fs.writeFileSync(spriteSheetPath, encodeRgbaPng(sheetW, h, sheetRgba));
      }
    }

    const captionsPath = path.join(outDir, "captions.srt");
    fs.writeFileSync(captionsPath, buildSrtFromBeats(beats, 500), "utf8");
    const timelinePath = path.join(outDir, "timeline.json");
    const timeline = {
      schema_version: 1,
      id,
      title: `3D -> 2D Photoshoot: ${stem}`,
      backend,
      sourceModel: path.basename(modelPath),
      width: w,
      height: h,
      angles: nAngles,
      frameCount: frames.length,
      frames,
      beats,
      spriteSheetFile: spriteSheetPath ? path.basename(spriteSheetPath) : null,
      captionsFile: "captions.srt",
      completedAt: new Date().toISOString()
    };
    fs.writeFileSync(timelinePath, JSON.stringify(timeline, null, 2), "utf8");

    let importedHero = null;
    if (importHeroToAssets && heroPngBuf && this.session?.world) {
      const heroName = `${stem}_hero.png`;
      importedHero = importAssetFromPayload(
        { name: heroName, kind: "image", src: `data:image/png;base64,${heroPngBuf.toString("base64")}` },
        { importedAssets: this.importedAssets }
      );
      this.session.world.addAsset(importedHero);
      this.session.broadcast?.("asset_imported", { asset: importedHero, version: this.session.world.version || 1 });
    }

    return {
      ok: true,
      id,
      backend,
      dir: outDir,
      frameCount: frames.length,
      spriteSheetPath,
      timelinePath,
      captionsPath,
      heroAsset: importedHero ? { id: importedHero.id, name: importedHero.name, kind: importedHero.kind } : null
    };
  }
}

export function registerPhotoshootActions(registry, runner) {
  if (!runner) return;

  registry.register({
    name: "photoshoot_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect Headless 3D -> 2D Photoshoot backend status (optional craft-libs PBR sidecar vs built-in zero-dep CPU rasterizer).",
    inputSchema: { type: "object", properties: {} },
    handler: () => runner.getStatus()
  });

  registry.register({
    name: "photoshoot_render",
    roles: ["builder", "admin"],
    description: "Headlessly render a 3D model artifact across N turntable angles into transparent RGBA PNGs, a stitched sprite sheet, timeline.json, and captions.srt, and optionally import the hero shot as a 2D game sprite.",
    inputSchema: {
      type: "object",
      required: ["artifact"],
      properties: {
        artifact: { type: "string" },
        angles: { type: "number" },
        width: { type: "number" },
        height: { type: "number" },
        pitchDeg: { type: "number" },
        baseColor: { type: "string" },
        makeSpriteSheet: { type: "boolean" },
        importHeroToAssets: { type: "boolean" }
      }
    },
    handler: (params = {}) => runner.renderTurntable(params)
  });
}
