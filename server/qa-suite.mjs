/**
 * Independent Gatule-Compatible QA Gate Engine for GameCraft Studio.
 *
 * Governing principles:
 *  - Workers submit artifacts; ONLY this independent gate engine issues verdicts.
 *  - Every receipt conforms to the Gatule v1 JSON contract (schema_version: 1) with
 *    deterministic SHA-256 artifact hashes, rulebook hash, explicit 5-state verdicts
 *    (PASS | FAIL | NOT_RUN | STALE | NOT_APPLICABLE), and HMAC ledger integrity.
 *  - Artifacts are hashed BEFORE and AFTER gate execution; mid-run edits produce STALE.
 *  - Untrusted game scenes run ONLY inside the OS-isolated sandbox (fail-closed NOT_RUN).
 *  - Web responsiveness runs real headless Chromium via raw CDP (fail-closed NOT_RUN).
 *  - 3D meshes validate full STL, OBJ, and GLB v2 binary geometry (watertight + volume).
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { validateScene } from "../src/engine/serialize.mjs";
import { detectOsIsolation, runSandboxedPlaytest } from "./sandbox-sim.mjs";
import { detectBrowserBin, runBrowserResponsiveAudit } from "./cdp-browser.mjs";

const MAX_LOG_CHARS = 8000;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
export const GATE_VERSION = "2.1.0";
export const GATE_RULEBOOK_ID = "gamecraft.gatule.rulebook.v2";
const RULEBOOK_SHA256 = crypto
  .createHash("sha256")
  .update(`${GATE_RULEBOOK_ID}:${GATE_VERSION}:PASS|FAIL|NOT_RUN|STALE|NOT_APPLICABLE`)
  .digest("hex");

function truncate(str, max = MAX_LOG_CHARS) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function findInPath(names = []) {
  const pathEnv = process.env.PATH || "";
  if (!pathEnv) return null;
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === "win32";
  const exts = isWin ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${name}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch {
          // ignore
        }
      }
    }
  }
  return null;
}

function parseCmdSpec(spec) {
  if (!spec) return null;
  if (typeof spec === "object" && !Array.isArray(spec) && typeof spec.cmd === "string") {
    return { cmd: spec.cmd.trim(), args: Array.isArray(spec.args) ? spec.args.map(String) : [] };
  }
  if (Array.isArray(spec)) {
    const clean = spec.map((s) => String(s || "").trim()).filter(Boolean);
    return clean.length ? { cmd: clean[0], args: clean.slice(1) } : null;
  }
  const parts = String(spec).trim().split(/\s+/).filter(Boolean);
  return parts.length ? { cmd: parts[0], args: parts.slice(1) } : null;
}

export function detectQaEngines(options = {}, craftFleet = null) {
  const craftAnythingExplicit = options.craftAnythingBin || process.env.GAMECRAFT_CRAFT_ANYTHING_BIN || "";
  const craftAnythingFleet = craftFleet?.resolveInstalledApp?.("craft-anything")?.cliPath || null;
  const craftAnythingBin = craftAnythingExplicit || craftAnythingFleet || findInPath(["craft-anything-cli", "craft-anything"]);

  const reaExplicit = options.reaBin || process.env.GAMECRAFT_REA_BIN || "";
  const reaBin = reaExplicit || findInPath(["rea", "rea-cli"]);

  const pixelyExplicit = options.pixelyCmd || process.env.GAMECRAFT_PIXELY_CMD || "";
  const pixelySpec = parseCmdSpec(pixelyExplicit) || (findInPath(["pixely"]) ? { cmd: findInPath(["pixely"]), args: [] } : null);

  const rustAnythingExplicit = options.rustAnythingBin || process.env.GAMECRAFT_RUST_ANYTHING_BIN || "";
  const rustAnythingBin = rustAnythingExplicit || findInPath(["rust-anything"]);

  const browserBin = detectBrowserBin(options.chromeBin);

  return {
    craftAnything: craftAnythingBin ? parseCmdSpec(craftAnythingBin) : null,
    rea: reaBin ? parseCmdSpec(reaBin) : null,
    rustAnything: rustAnythingBin ? parseCmdSpec(rustAnythingBin) : null,
    pixely: pixelySpec,
    browser: browserBin
  };
}

function resolveInAllowedRoots(rawPath, roots = []) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const validRoots = roots.filter(Boolean).map((r) => path.resolve(r));
  for (const root of validRoots) {
    const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
    if ((candidate === root || candidate.startsWith(root + path.sep)) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  for (const root of validRoots) {
    const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
    if (candidate === root || candidate.startsWith(root + path.sep)) {
      return candidate;
    }
  }
  throw new CommandError(400, `QA target path outside allowed workspace directories: ${rawPath}`);
}

// --- Pure-JS STL / OBJ / GLB v2 Geometry & Manifold Analyzer ---
function parseAsciiStlTriangles(text) {
  const tris = [];
  let verts = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("vertex ")) {
      const p = line.split(/\s+/);
      if (p.length >= 4) {
        verts.push([Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0]);
        if (verts.length === 3) {
          tris.push(verts);
          verts = [];
        }
      }
    }
  }
  return tris;
}

function parseBinaryStlTriangles(buf) {
  if (buf.length < 84) return [];
  const count = buf.readUInt32LE(80);
  if (84 + count * 50 > buf.length) return [];
  const tris = [];
  let off = 84;
  for (let i = 0; i < count; i++) {
    off += 12;
    const v0 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)];
    off += 12;
    const v1 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)];
    off += 12;
    const v2 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)];
    off += 14;
    tris.push([v0, v1, v2]);
  }
  return tris;
}

function parseObjTriangles(text) {
  const verts = [];
  const tris = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      verts.push([Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0]);
    } else if (line.startsWith("f ")) {
      const idx = line
        .slice(2)
        .trim()
        .split(/\s+/)
        .map((t) => {
          const k = parseInt(t.split("/")[0], 10);
          return k < 0 ? verts.length + k : k - 1;
        })
        .filter((k) => Number.isInteger(k) && k >= 0 && k < verts.length);
      for (let i = 1; i + 1 < idx.length; i++) {
        tris.push([verts[idx[0]], verts[idx[i]], verts[idx[i + 1]]]);
      }
    }
  }
  return tris;
}

/**
 * Full pure-JS GLB v2 binary container + mesh geometry extractor.
 * Rejects 12-byte header stubs, truncated chunks, invalid JSON, missing BIN buffers,
 * out-of-bounds accessors, and empty geometry.
 */
export function parseGlbTriangles(buf) {
  const findings = [];
  if (!Buffer.isBuffer(buf) || buf.length < 20) {
    return { tris: [], findings: ["Invalid GLB: file too small to contain GLB v2 header and JSON chunk (minimum 20 bytes)."] };
  }
  if (buf.subarray(0, 4).toString("ascii") !== "glTF") {
    return { tris: [], findings: ["Invalid GLB magic header (expected 'glTF')."] };
  }
  const version = buf.readUInt32LE(4);
  if (version !== 2) {
    return { tris: [], findings: [`Unsupported GLB version ${version} (expected version 2).`] };
  }
  const declaredLength = buf.readUInt32LE(8);
  if (declaredLength !== buf.length) {
    return { tris: [], findings: [`Corrupt GLB length: header declares ${declaredLength} bytes, actual file is ${buf.length} bytes.`] };
  }

  let off = 12;
  let jsonChunk = null;
  let binChunk = null;
  while (off + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(off);
    const chunkType = buf.readUInt32LE(off + 4);
    const dataStart = off + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd > buf.length) {
      return { tris: [], findings: [`Truncated GLB chunk at offset ${off} (needs ${chunkLen} bytes).`] };
    }
    if (chunkType === 0x4e4f534a && jsonChunk === null) {
      jsonChunk = buf.subarray(dataStart, dataEnd);
    } else if (chunkType === 0x004e4942 && binChunk === null) {
      binChunk = buf.subarray(dataStart, dataEnd);
    }
    off = dataEnd;
  }

  if (!jsonChunk || jsonChunk.length === 0) {
    return { tris: [], findings: ["Invalid GLB: missing JSON chunk (0x4E4F534A)."] };
  }

  let gltf;
  try {
    gltf = JSON.parse(jsonChunk.toString("utf8").replace(/\0+$/, ""));
  } catch (err) {
    return { tris: [], findings: [`Invalid GLB JSON chunk: ${err.message}`] };
  }

  if (!gltf || typeof gltf !== "object" || !String(gltf.asset?.version || "").startsWith("2.")) {
    return { tris: [], findings: ["Invalid GLB schema: missing glTF 2.x asset.version."] };
  }
  if (!Array.isArray(gltf.meshes) || gltf.meshes.length === 0) {
    return { tris: [], findings: ["Invalid GLB: document contains 0 meshes."] };
  }
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
  const buffers = Array.isArray(gltf.buffers) ? gltf.buffers : [];

  const getBufferBytes = (bufferIndex) => {
    if (bufferIndex === 0 && binChunk) return binChunk;
    const b = buffers[bufferIndex];
    if (b?.uri && typeof b.uri === "string" && b.uri.startsWith("data:")) {
      const comma = b.uri.indexOf(",");
      if (comma !== -1) return Buffer.from(b.uri.slice(comma + 1), "base64");
    }
    return null;
  };

  const readPositions = (accIndex) => {
    const acc = accessors[accIndex];
    if (!acc || acc.type !== "VEC3" || acc.componentType !== 5126) {
      findings.push(`GLB POSITION accessor ${accIndex} must be FLOAT VEC3.`);
      return null;
    }
    const bv = bufferViews[acc.bufferView];
    if (!bv) {
      findings.push(`GLB POSITION accessor ${accIndex} references missing bufferView.`);
      return null;
    }
    const rawBuf = getBufferBytes(bv.buffer ?? 0);
    if (!rawBuf) {
      findings.push("GLB missing BIN buffer chunk for geometry data.");
      return null;
    }
    const stride = bv.byteStride || 12;
    const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const count = Number(acc.count) || 0;
    if (count <= 0 || stride < 12 || baseOff + (count - 1) * stride + 12 > rawBuf.length) {
      findings.push(`GLB POSITION accessor ${accIndex} buffer out of bounds.`);
      return null;
    }
    const verts = [];
    for (let i = 0; i < count; i++) {
      const o = baseOff + i * stride;
      const x = rawBuf.readFloatLE(o);
      const y = rawBuf.readFloatLE(o + 4);
      const z = rawBuf.readFloatLE(o + 8);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        findings.push("GLB contains NaN/Infinity vertex coordinates.");
        return null;
      }
      verts.push([x, y, z]);
    }
    return verts;
  };

  const readIndices = (accIndex) => {
    const acc = accessors[accIndex];
    if (!acc || acc.type !== "SCALAR") {
      findings.push(`GLB indices accessor ${accIndex} must be SCALAR.`);
      return null;
    }
    const bv = bufferViews[acc.bufferView];
    if (!bv) {
      findings.push(`GLB indices accessor ${accIndex} references missing bufferView.`);
      return null;
    }
    const rawBuf = getBufferBytes(bv.buffer ?? 0);
    if (!rawBuf) {
      findings.push("GLB missing BIN buffer chunk for index data.");
      return null;
    }
    const elemSize = acc.componentType === 5121 ? 1 : acc.componentType === 5123 ? 2 : acc.componentType === 5125 ? 4 : 0;
    if (!elemSize) {
      findings.push(`Unsupported GLB index componentType: ${acc.componentType}`);
      return null;
    }
    const stride = bv.byteStride || elemSize;
    const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const count = Number(acc.count) || 0;
    if (count <= 0 || baseOff + (count - 1) * stride + elemSize > rawBuf.length) {
      findings.push(`GLB indices accessor ${accIndex} out of bounds.`);
      return null;
    }
    const indices = [];
    for (let i = 0; i < count; i++) {
      const o = baseOff + i * stride;
      if (elemSize === 1) indices.push(rawBuf.readUInt8(o));
      else if (elemSize === 2) indices.push(rawBuf.readUInt16LE(o));
      else indices.push(rawBuf.readUInt32LE(o));
    }
    return indices;
  };

  const tris = [];
  for (const mesh of gltf.meshes) {
    for (const prim of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
      const mode = prim.mode ?? 4; // 4 = TRIANGLES
      if (mode !== 4) {
        findings.push(`GLB primitive uses non-triangle mode ${mode}.`);
        continue;
      }
      if (prim.attributes?.POSITION === undefined) {
        findings.push("GLB primitive missing POSITION attribute.");
        continue;
      }
      const verts = readPositions(prim.attributes.POSITION);
      if (!verts) continue;
      if (prim.indices !== undefined) {
        const idx = readIndices(prim.indices);
        if (!idx) continue;
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const a = verts[idx[i]], b = verts[idx[i + 1]], c = verts[idx[i + 2]];
          if (!a || !b || !c) {
            findings.push("GLB triangle index out of vertex bounds.");
            break;
          }
          tris.push([a, b, c]);
        }
      } else {
        for (let i = 0; i + 2 < verts.length; i += 3) {
          tris.push([verts[i], verts[i + 1], verts[i + 2]]);
        }
      }
    }
  }

  return { tris, findings };
}

export function analyzeMeshFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  let tris = [];
  let format = ext.slice(1);
  const preFindings = [];

  if (ext === ".obj") {
    tris = parseObjTriangles(buf.toString("utf8"));
  } else if (ext === ".stl") {
    const head = buf.subarray(0, 80).toString("utf8").trim();
    if (head.startsWith("solid")) {
      tris = parseAsciiStlTriangles(buf.toString("utf8"));
      format = "stl-ascii";
    }
    if (tris.length === 0) {
      tris = parseBinaryStlTriangles(buf);
      format = "stl-binary";
    }
  } else if (ext === ".glb") {
    format = "glb-v2";
    const parsed = parseGlbTriangles(buf);
    tris = parsed.tris;
    preFindings.push(...parsed.findings);
  } else {
    throw new CommandError(400, `Unsupported 3D mesh format for manifold QA: ${ext}`);
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let degenerateTris = 0;
  let signedVol6 = 0;
  const edgeCounts = new Map();
  const keyOf = (v) => `${Math.round(v[0] * 1000)},${Math.round(v[1] * 1000)},${Math.round(v[2] * 1000)}`;

  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] > maxZ) maxZ = v[2];
    }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const area2 = Math.hypot(cx, cy, cz);
    if (area2 < 1e-8) degenerateTris += 1;

    signedVol6 += a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);

    const ks = [keyOf(a), keyOf(b), keyOf(c)];
    for (const [u, w] of [[ks[0], ks[1]], [ks[1], ks[2]], [ks[2], ks[0]]]) {
      if (u === w) continue;
      const ek = u < w ? `${u}|${w}` : `${w}|${u}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdges += 1;
    else if (count > 2) nonManifoldEdges += 1;
  }

  const size = Number.isFinite(minX)
    ? [Math.round((maxX - minX) * 1000) / 1000, Math.round((maxY - minY) * 1000) / 1000, Math.round((maxZ - minZ) * 1000) / 1000]
    : [0, 0, 0];
  const volumeMm3 = Math.round(Math.abs(signedVol6 / 6) * 1000) / 1000;
  const watertight = tris.length > 0 && openEdges === 0 && nonManifoldEdges === 0;

  const findings = [...preFindings];
  if (tris.length === 0 && preFindings.length === 0) findings.push("Mesh contains 0 triangles.");
  if (openEdges > 0) findings.push(`Mesh is not watertight: ${openEdges} open boundary edge(s).`);
  if (nonManifoldEdges > 0) findings.push(`Mesh has ${nonManifoldEdges} non-manifold edge(s) shared by >2 faces.`);
  if (degenerateTris > 0) findings.push(`Mesh has ${degenerateTris} zero-area degenerate triangle(s).`);
  if (volumeMm3 <= 0 && tris.length > 0) findings.push("Mesh encloses zero volume.");

  const passed = preFindings.length === 0 && watertight && degenerateTris === 0 && volumeMm3 > 0;
  return {
    format,
    bytes: buf.length,
    triangles: tris.length,
    sizeMm: size,
    volumeMm3,
    openEdges,
    nonManifoldEdges,
    degenerateTris,
    watertight,
    passed,
    findings
  };
}

function inspectPngOrSvg(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  const findings = [];
  if (ext === ".png") {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
      return { format: "png", passed: false, findings: ["Invalid PNG header signature"] };
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    if (width <= 0 || height <= 0) findings.push("PNG has zero width or height.");
    if (width > 8192 || height > 8192) findings.push(`PNG dimensions exceed 8192px (${width}x${height}).`);
    return {
      format: "png",
      width,
      height,
      bitDepth,
      colorType,
      bytes: buf.length,
      passed: findings.length === 0,
      findings
    };
  }
  if (ext === ".svg") {
    const text = buf.toString("utf8");
    if (!/<svg[\s>]/i.test(text) || !/<\/svg>/i.test(text)) findings.push("Malformed SVG: missing <svg>...</svg> root.");
    if (!/viewBox\s*=/i.test(text)) findings.push("SVG is missing viewBox attribute (may scale unpredictably).");
    if (/<script[\s>]/i.test(text)) findings.push("Security fail: SVG contains embedded <script> tag.");
    return {
      format: "svg",
      bytes: buf.length,
      passed: findings.length === 0,
      findings
    };
  }
  return { format: ext.slice(1), bytes: buf.length, passed: buf.length > 0, findings: buf.length > 0 ? [] : ["Empty file"] };
}

function inspectAudioBuffer(buf, label = "audio") {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return { valid: false, format: "unknown", bytes: buf?.length || 0, reason: `Audio "${label}" is empty or truncated (<4 bytes).` };
  }
  // WAV: RIFF....WAVE
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") {
    return { valid: true, format: "wav", bytes: buf.length };
  }
  // OGG: OggS
  if (buf.subarray(0, 4).toString("ascii") === "OggS") {
    return { valid: true, format: "ogg", bytes: buf.length };
  }
  // FLAC: fLaC
  if (buf.subarray(0, 4).toString("ascii") === "fLaC") {
    return { valid: true, format: "flac", bytes: buf.length };
  }
  // MP3: ID3 tag or MPEG frame sync (0xFF 0xE0+)
  if (buf.subarray(0, 3).toString("ascii") === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
    return { valid: true, format: "mp3", bytes: buf.length };
  }
  return { valid: false, format: "unknown", bytes: buf.length, reason: `Audio "${label}" has unrecognized or corrupt header signature.` };
}

function inspectSceneSpriteAsset(asset) {
  const findings = [];
  const label = asset.name || asset.id || "sprite";
  if (!asset.src || typeof asset.src !== "string") {
    findings.push(`Asset "${label}" has empty src.`);
    return findings;
  }
  let decoded = asset.src;
  try { decoded = decodeURIComponent(asset.src); } catch { /* keep raw */ }
  if (/<script[\s>]/i.test(decoded)) {
    findings.push(`Security fail: asset "${label}" contains <script>.`);
  }
  if (/^data:image\/png;base64,/i.test(asset.src)) {
    const b64 = asset.src.slice(asset.src.indexOf(",") + 1);
    const buf = Buffer.from(b64, "base64");
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
      findings.push(`Asset "${label}" has invalid PNG header.`);
    } else {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w <= 0 || h <= 0 || w > 8192 || h > 8192) {
        findings.push(`Asset "${label}" has invalid PNG dimensions (${w}x${h}).`);
      }
    }
  } else if (/^data:image\/svg\+xml/i.test(asset.src)) {
    const comma = asset.src.indexOf(",");
    const rawSvg = comma !== -1 ? asset.src.slice(comma + 1) : "";
    const svgText = /;base64,/i.test(asset.src)
      ? Buffer.from(rawSvg, "base64").toString("utf8")
      : (() => { try { return decodeURIComponent(rawSvg); } catch { return rawSvg; } })();
    if (!/<svg[\s>]/i.test(svgText) || !/<\/svg>/i.test(svgText)) {
      findings.push(`Asset "${label}" has malformed SVG root.`);
    } else if (!/viewBox\s*=/i.test(svgText)) {
      findings.push(`Asset "${label}" SVG is missing viewBox attribute.`);
    }
    if (/<script[\s>]/i.test(svgText)) {
      findings.push(`Security fail: asset "${label}" SVG contains <script>.`);
    }
  }
  return findings;
}

export class QaGateSuite {
  constructor({
    projectsDir,
    assetsDir = null,
    cutscenesDir = null,
    session = null,
    workspace = null,
    craftFleet = null,
    blenderRunner = null,
    asepriteRunner = null,
    qaEngineOptions = {},
    timeoutMs = 60000
  } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.assetsDir = assetsDir ? path.resolve(assetsDir) : null;
    this.cutscenesDir = cutscenesDir ? path.resolve(cutscenesDir) : path.join(this.projectsDir, "_cutscenes");
    this.session = session || null;
    this.workspace = workspace || null;
    this.craftFleet = craftFleet || null;
    this.blenderRunner = blenderRunner || null;
    this.asepriteRunner = asepriteRunner || null;
    this.qaEngineOptions = qaEngineOptions || {};
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 60000);

    // Protected gatekeeper directory (inaccessible via project/web/db worker APIs)
    this.gatekeeperDir = path.join(this.projectsDir, ".gatekeeper");
    this.ledgerPath = path.join(this.gatekeeperDir, "qa_ledger.json");
    this._ledgerSecret = crypto.randomBytes(32);
    this._authorityToken = workspace ? workspace.claimGateAuthority() : null;
    this.receiptObservers = new Set();
    this.engines = detectQaEngines(this.qaEngineOptions, craftFleet);
  }

  addReceiptObserver(fn) {
    if (typeof fn === "function") this.receiptObservers.add(fn);
    return () => this.receiptObservers.delete(fn);
  }

  _allowedRoots() {
    return [
      this.assetsDir,
      this.workspace?.webAppDir,
      this.cutscenesDir,
      this.projectsDir,
      this.blenderRunner?.outputDir,
      this.asepriteRunner?.outputDir,
      this.craftFleet?.outputDir
    ].filter(Boolean);
  }

  loadLedger() {
    if (!fs.existsSync(this.ledgerPath)) {
      return {
        schema_version: 1,
        totalRuns: 0,
        passedRuns: 0,
        failedRuns: 0,
        notRunRuns: 0,
        staleRuns: 0,
        notApplicableRuns: 0,
        entries: []
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.ledgerPath, "utf8"));
      return {
        schema_version: 1,
        totalRuns: Number(parsed.totalRuns) || 0,
        passedRuns: Number(parsed.passedRuns) || 0,
        failedRuns: Number(parsed.failedRuns) || 0,
        notRunRuns: Number(parsed.notRunRuns) || 0,
        staleRuns: Number(parsed.staleRuns) || 0,
        notApplicableRuns: Number(parsed.notApplicableRuns) || 0,
        entries: Array.isArray(parsed.entries) ? parsed.entries : []
      };
    } catch {
      return {
        schema_version: 1,
        totalRuns: 0,
        passedRuns: 0,
        failedRuns: 0,
        notRunRuns: 0,
        staleRuns: 0,
        notApplicableRuns: 0,
        entries: []
      };
    }
  }

  _signReceipt(payload) {
    return crypto
      .createHmac("sha256", this._ledgerSecret)
      .update(JSON.stringify(payload))
      .digest("hex");
  }

  _recordReceipt(receipt) {
    fs.mkdirSync(this.gatekeeperDir, { recursive: true });
    const ledger = this.loadLedger();
    ledger.totalRuns += 1;
    if (receipt.verdict === "PASS") ledger.passedRuns += 1;
    else if (receipt.verdict === "FAIL") ledger.failedRuns += 1;
    else if (receipt.verdict === "NOT_RUN") ledger.notRunRuns += 1;
    else if (receipt.verdict === "STALE") ledger.staleRuns += 1;
    else if (receipt.verdict === "NOT_APPLICABLE") ledger.notApplicableRuns += 1;
    ledger.entries.unshift(receipt);
    if (ledger.entries.length > 200) ledger.entries = ledger.entries.slice(0, 200);
    const tmpPath = `${this.ledgerPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(ledger, null, 2), "utf8");
    fs.renameSync(tmpPath, this.ledgerPath);
    this.session?.broadcast?.("qa_result", receipt);
    for (const fn of this.receiptObservers) {
      try { fn(receipt); } catch { /* never break gatekeeper */ }
    }
    return receipt;
  }

  _snapshotGateHashes(cleanGate, resolvedTarget = null) {
    const hashes = {};
    if (!this.workspace) return hashes;
    if (cleanGate === "game_playtest" || cleanGate === "scene_integrity" || cleanGate === "export_html") {
      hashes.scene = this.workspace.computeHashForKey("scene");
    } else if (cleanGate === "web_bundle" || cleanGate === "web_responsive") {
      hashes.web_tree = this.workspace.computeHashForKey("web_tree");
    } else if (cleanGate === "db_schema") {
      hashes.db = this.workspace.computeHashForKey("db");
    } else if (cleanGate === "design_tokens") {
      hashes.design_md = this.workspace.computeHashForKey("design_md");
    } else if (cleanGate === "cutscene_ready") {
      hashes.cutscenes_tree = this.workspace.computeHashForKey("cutscenes_tree");
    } else if (cleanGate === "stl_manifold" || cleanGate === "mesh_bounds" || cleanGate === "sprite_hygiene" || cleanGate === "border_clean") {
      if (resolvedTarget) {
        hashes[`file:${resolvedTarget}`] = this.workspace.computeHashForKey(`file:${resolvedTarget}`);
      } else {
        hashes.scene = this.workspace.computeHashForKey("scene");
      }
    } else if (cleanGate === "artifact_exists") {
      if (resolvedTarget) {
        hashes[`file:${resolvedTarget}`] = this.workspace.computeHashForKey(`file:${resolvedTarget}`);
      } else {
        hashes.artifacts_tree = this.workspace.computeHashForKey("artifacts_tree");
      }
    } else if (cleanGate === "audio_assets") {
      hashes.scene = this.workspace.computeHashForKey("scene");
      hashes.artifacts_tree = this.workspace.computeHashForKey("artifacts_tree");
    }
    return hashes;
  }

  getStatus() {
    this.engines = detectQaEngines(this.qaEngineOptions, this.craftFleet);
    const iso = detectOsIsolation({ forceUnavailable: Boolean(this.qaEngineOptions.forceIsolationUnavailable) });
    const ledger = this.loadLedger();
    return {
      schema_version: 1,
      gate_version: GATE_VERSION,
      rulebook_sha256: RULEBOOK_SHA256,
      isolation: iso,
      builtinGates: [
        { id: "game_playtest", name: "Game OS-Isolated Playtest & Export", available: iso.available },
        { id: "stl_manifold", name: "3D STL/OBJ/GLB v2 Watertight Manifold & Volume", available: true },
        { id: "web_bundle", name: "Web Workspace Bundle & Layout Audit", available: true },
        { id: "web_responsive", name: "Real Headless CDP Browser Responsive QA (360/720/1280)", available: Boolean(this.engines.browser) },
        { id: "db_schema", name: "SQLite Integrity & Schema Audit", available: true },
        { id: "design_tokens", name: "DESIGN.md Palette & Spec Check", available: true },
        { id: "sprite_hygiene", name: "Sprite PNG/SVG (+ Aseprite Lua / pixely)", available: true },
        { id: "artifact_exists", name: "Required Output Artifact Verification", available: true },
        { id: "cutscene_ready", name: "Generated Cutscene Verification", available: true }
      ],
      externalEngines: {
        browserCdp: { available: Boolean(this.engines.browser), cmd: this.engines.browser || null },
        craftAnything: { available: Boolean(this.engines.craftAnything), cmd: this.engines.craftAnything?.cmd || null },
        rea: { available: Boolean(this.engines.rea), cmd: this.engines.rea?.cmd || null },
        rustAnything: {
          available: Boolean(this.engines.rustAnything),
          cmd: this.engines.rustAnything?.cmd || null,
          repo: "https://github.com/erkamyaman/rust-anything",
          sandboxPolicy: "outside-tool-only; setup/enable/disable blocked"
        },
        pixely: { available: Boolean(this.engines.pixely), cmd: this.engines.pixely?.cmd || null },
        blenderManifold: { available: Boolean(this.blenderRunner?.available) },
        asepriteLua: { available: Boolean(this.asepriteRunner?.available) }
      },
      ledger: {
        totalRuns: ledger.totalRuns,
        passedRuns: ledger.passedRuns,
        failedRuns: ledger.failedRuns,
        notRunRuns: ledger.notRunRuns,
        staleRuns: ledger.staleRuns,
        notApplicableRuns: ledger.notApplicableRuns,
        recent: ledger.entries.slice(0, 12)
      }
    };
  }

  _execExternal(spec, args = [], cwd = this.projectsDir, timeoutMs = this.timeoutMs) {
    if (!spec?.cmd) {
      throw new CommandError(503, "External QA engine is not configured or installed");
    }
    fs.mkdirSync(cwd, { recursive: true });
    const limit = Math.max(1000, Math.min(180000, Number(timeoutMs) || this.timeoutMs));
    return new Promise((resolve, reject) => {
      const proc = spawn(spec.cmd, [...spec.args, ...args.map(String)], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (c) => { if (stdout.length < MAX_CAPTURE_BYTES) stdout += c; });
      proc.stderr.on("data", (c) => { if (stderr.length < MAX_STDERR_BYTES) stderr += c; });
      const timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      }, limit);
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new CommandError(502, `Failed to start QA engine (${spec.cmd}): ${err.message}`));
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new CommandError(504, `QA engine timed out after ${limit}ms`));
          return;
        }
        let parsed = null;
        const trimmed = stdout.trim();
        if (trimmed) {
          try { parsed = JSON.parse(trimmed); } catch { parsed = null; }
        }
        resolve({
          ok: code === 0,
          exitCode: Number(code ?? 1),
          data: parsed,
          stdout: parsed ? null : truncate(stdout),
          stderr: truncate(stderr)
        });
      });
    });
  }

  _buildReceipt({
    receiptId,
    checkedAt,
    gateId,
    projectId,
    artifactId,
    targetPath,
    stepId,
    verdict,
    summary,
    findings,
    checks,
    evidence,
    metrics,
    artifactHashes
  }) {
    const cleanVerdict = ["PASS", "FAIL", "NOT_RUN", "STALE", "NOT_APPLICABLE"].includes(verdict) ? verdict : "FAIL";
    const combinedHash = sha256Text(JSON.stringify(artifactHashes || {}));
    const iso = detectOsIsolation({ forceUnavailable: Boolean(this.qaEngineOptions.forceIsolationUnavailable) });
    const core = {
      schema_version: 1,
      receipt_id: receiptId,
      project_id: projectId || this.session?.world?.name || "active_workspace",
      artifact_id: artifactId || targetPath || gateId,
      gate_id: gateId,
      gate_version: GATE_VERSION,
      rulebook_sha256: RULEBOOK_SHA256,
      artifact_sha256: combinedHash,
      artifact_hashes: artifactHashes || {},
      verdict: cleanVerdict,
      passed: cleanVerdict === "PASS",
      checks: checks || [],
      evidence: evidence || [],
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        isolation: iso.mechanism,
        browser: this.engines.browser || null
      },
      checked_at: checkedAt
    };
    const ledgerHmac = this._signReceipt(core);
    return {
      ...core,
      ledger_hmac: ledgerHmac,
      // Backward-compatible aliases for Studio UI
      id: receiptId,
      ts: checkedAt,
      gate: gateId,
      targetPath: targetPath || null,
      stepId: stepId || null,
      summary,
      findings: findings || [],
      metrics: metrics || {}
    };
  }

  async runExternalTool({ engine, args = [], targetPath = null, timeoutMs = this.timeoutMs } = {}) {
    this.engines = detectQaEngines(this.qaEngineOptions, this.craftFleet);
    const keyMap = {
      craft_anything: "craftAnything",
      craftAnything: "craftAnything",
      rea: "rea",
      rust_anything: "rustAnything",
      rustAnything: "rustAnything",
      pixely: "pixely"
    };
    const key = keyMap[String(engine || "")];
    if (!key) {
      throw new CommandError(400, `Unknown external QA engine: ${engine}. Use craft_anything, rea, rust_anything, or pixely.`);
    }
    const spec = this.engines[key];
    if (!spec) {
      throw new CommandError(503, `QA engine "${engine}" is not installed or configured.`);
    }
    const allowed = this._allowedRoots();
    const safeArgs = [];
    for (const a of Array.isArray(args) ? args : []) {
      const s = String(a);
      if (s.includes("..") || (path.isAbsolute(s) && !allowed.some((r) => s.startsWith(r + path.sep) || s === r))) {
        throw new CommandError(400, `QA arg outside sandbox: ${s}`);
      }
      safeArgs.push(s);
    }
    if (key === "rustAnything") {
      // Hard safety policy: rust-anything runs strictly as an outside verification tool;
      // NEVER run `setup` (which rewrites external agent configs) or mutating `enable`/`disable`/`go`.
      const blocked = new Set(["setup", "enable", "disable", "install", "uninstall", "go", "mcp"]);
      const allowedSubcmds = new Set(["analyze", "profile", "record", "diff", "bench", "fuzz", "gate", "report", "map", "log", "doctor", "--version", "--help", "-V", "-h"]);
      const firstSub = (safeArgs.find((t) => !t.startsWith("-")) || safeArgs[0] || "").toLowerCase();
      if (safeArgs.some((t) => blocked.has(t.toLowerCase()))) {
        throw new CommandError(403, "rust-anything setup/enable/disable/go is blocked by Studio sandbox policy so external agent configs are never modified.");
      }
      if (!firstSub || !allowedSubcmds.has(firstSub)) {
        throw new CommandError(403, `rust-anything subcommand "${firstSub || "(none)"}" is not permitted in Studio sandbox. Allowed: analyze, profile, record, diff, bench, fuzz, gate, report, map, log, doctor.`);
      }
    }
    let resolvedTarget = null;
    if (targetPath) {
      resolvedTarget = resolveInAllowedRoots(targetPath, allowed);
      safeArgs.push(resolvedTarget);
    }
    const artifactHashes = resolvedTarget && this.workspace
      ? { [`file:${resolvedTarget}`]: this.workspace.computeHashForKey(`file:${resolvedTarget}`) }
      : {};
    const out = await this._execExternal(spec, safeArgs, this.assetsDir || this.projectsDir, timeoutMs);
    const verdict = out.ok ? "PASS" : "FAIL";
    const receipt = this._recordReceipt(this._buildReceipt({
      receiptId: `qa_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      checkedAt: new Date().toISOString(),
      gateId: `external:${key}`,
      artifactId: targetPath || `external:${key}`,
      targetPath,
      stepId: null,
      verdict,
      summary: out.ok ? `${engine} exited 0` : `${engine} exited ${out.exitCode}`,
      findings: out.ok ? [] : [out.stderr || out.stdout || `Exit code ${out.exitCode}`],
      checks: [{ id: `external:${key}`, status: verdict, detail: `exitCode=${out.exitCode}` }],
      evidence: [out.data || { exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }],
      metrics: out.data || { exitCode: out.exitCode },
      artifactHashes
    }));
    return receipt;
  }

  async runGate({
    gate = "game_playtest",
    targetPath = null,
    stepId = null,
    paletteHex = null,
    notApplicableReason = null,
    onMidRunHook = null,
    forceIsolationUnavailable = undefined,
    chromeBin = undefined,
    simTimeoutMs = undefined,
    simCpuLimitSec = undefined
  } = {}) {
    this.engines = detectQaEngines(
      { ...this.qaEngineOptions, ...(chromeBin !== undefined ? { chromeBin } : {}) },
      this.craftFleet
    );
    const cleanGate = String(gate || "game_playtest").trim();
    if (cleanGate === "full_pass") {
      return this.runLaneSuite({ lane: this.workspace?.state?.lane || "game", targetPath });
    }

    const checkedAt = new Date().toISOString();
    const receiptId = `qa_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;

    let resolvedTarget = null;
    if (targetPath) {
      resolvedTarget = resolveInAllowedRoots(targetPath, this._allowedRoots());
    }

    // TOCTOU Step 1: snapshot artifact hashes BEFORE gate execution
    const beforeHashes = this._snapshotGateHashes(cleanGate, resolvedTarget);

    let verdict = "FAIL";
    let summary = "";
    let findings = [];
    let checks = [];
    let evidence = [];
    let metrics = {};

    if (cleanGate === "game_playtest" || cleanGate === "scene_integrity" || cleanGate === "export_html") {
      const sceneJson = this.session?.world?.toJSON?.() || { name: "Empty", entities: [] };
      const forceUnavail = forceIsolationUnavailable !== undefined
        ? Boolean(forceIsolationUnavailable)
        : Boolean(this.qaEngineOptions.forceIsolationUnavailable);

      const schemaValidation = validateScene(sceneJson);
      if (cleanGate === "scene_integrity" && !schemaValidation.valid) {
        for (const err of schemaValidation.errors) findings.push(`Scene schema error: ${err}`);
      }
      if (cleanGate === "scene_integrity") {
        for (const ent of sceneJson.entities || []) {
          if (ent.sprite?.src && /<script[\s>]/i.test(String(ent.sprite.src))) {
            findings.push(`Security fail: entity "${ent.name || ent.id}" sprite contains <script>.`);
          }
        }
      }

      const sim = await runSandboxedPlaytest({
        scene: sceneJson,
        frames: 60,
        timeoutMs: simTimeoutMs ?? 5000,
        cpuLimitSec: simCpuLimitSec ?? 4,
        forceUnavailable: forceUnavail
      });

      if (typeof onMidRunHook === "function") await onMidRunHook();

      if (sim.unavailable) {
        verdict = "NOT_RUN";
        findings.push(sim.error || "OS isolation unavailable; refusing unsandboxed playtest.");
        checks.push({ id: "os_isolation", status: "NOT_RUN", detail: sim.error });
        metrics = { entities: (sceneJson.entities || []).length, simulatedFrames: 0, isolated: false, mechanism: sim.mechanism };
        summary = "Game playtest NOT RUN: required OS isolation unavailable";
      } else {
        let htmlBytes = 0;
        let uninlinedAssets = 0;
        try {
          const html = buildStandaloneHtml(sceneJson);
          htmlBytes = Buffer.byteLength(html, "utf8");
          if (!html.includes("<canvas")) findings.push("Standalone HTML export missing <canvas>.");
          if (cleanGate === "export_html") {
            if (/<script[^>]+src=/i.test(html)) findings.push("Standalone HTML export references external <script src>.");
            if (/<link[^>]+href=["']https?:\/\//i.test(html)) findings.push("Standalone HTML export references remote stylesheet.");
            for (const ent of sceneJson.entities || []) {
              const s = String(ent.sprite?.src || "");
              if (s && !s.startsWith("data:")) {
                uninlinedAssets += 1;
                findings.push(`Export self-containment fail: entity "${ent.name || ent.id}" sprite src is not an inlined data: URL (${s.slice(0, 60)}).`);
              }
            }
          }
        } catch (err) {
          findings.push(`Standalone HTML export failed: ${err.message}`);
        }
        if ((sceneJson.entities || []).length === 0) findings.push("Scene has 0 entities.");
        if (!sim.ok) {
          findings.push(sim.error || "Isolated playtest terminated abnormally.");
        }
        for (const err of sim.errors || []) {
          if (!findings.includes(err)) findings.push(`Script error during isolated playtest: ${err}`);
        }
        verdict = findings.length === 0 ? "PASS" : "FAIL";
        checks = [
          { id: "os_isolation", status: "PASS", detail: sim.mechanism },
          ...(cleanGate === "scene_integrity"
            ? [{ id: "scene_schema_valid", status: schemaValidation.valid ? "PASS" : "FAIL", detail: schemaValidation.valid ? "valid v1" : schemaValidation.errors[0] }]
            : []),
          { id: "headless_sim_60f", status: sim.ok && (sim.errors || []).length === 0 ? "PASS" : "FAIL", detail: `frames=${sim.simulatedFrames}, errors=${(sim.errors || []).length}` },
          { id: "standalone_html_export", status: htmlBytes > 0 && uninlinedAssets === 0 ? "PASS" : "FAIL", detail: `${htmlBytes} bytes${cleanGate === "export_html" ? `, uninlined=${uninlinedAssets}` : ""}` }
        ];
        metrics = {
          entities: (sceneJson.entities || []).length,
          simulatedFrames: sim.simulatedFrames || 0,
          scriptErrors: (sim.errors || []).length,
          terminated: Boolean(sim.terminated),
          isolated: true,
          mechanism: sim.mechanism,
          exportHtmlBytes: htmlBytes,
          ...(cleanGate === "export_html" ? { uninlinedAssets } : {}),
          ...(cleanGate === "scene_integrity" ? { schemaValid: schemaValidation.valid } : {})
        };
        summary = verdict === "PASS"
          ? `${cleanGate}: 60-frame OS-isolated playtest + HTML export clean (${metrics.entities} entities, ${Math.round(htmlBytes / 1024)} KB)`
          : `${findings.length} issue(s) found in ${cleanGate}`;
      }
    } else if (cleanGate === "stl_manifold" || cleanGate === "mesh_bounds") {
      if (!targetPath) {
        verdict = "NOT_RUN";
        findings.push("No targetPath provided for 3D mesh check (.stl, .obj, or .glb).");
        checks.push({ id: "mesh_target", status: "NOT_RUN", detail: "Missing targetPath" });
        summary = "3D Mesh QA NOT RUN: missing targetPath";
      } else if (!fs.existsSync(resolvedTarget)) {
        verdict = "FAIL";
        findings.push(`3D mesh file not found: ${targetPath}`);
        checks.push({ id: "mesh_exists", status: "FAIL", detail: targetPath });
        summary = `Mesh QA failed: file not found (${targetPath})`;
      } else {
        const analysis = analyzeMeshFile(resolvedTarget);
        if (typeof onMidRunHook === "function") await onMidRunHook();
        metrics = analysis;
        findings = analysis.findings || [];
        if (cleanGate === "mesh_bounds") {
          const [sx, sy, sz] = analysis.sizeMm || [0, 0, 0];
          if (sx <= 0 || sy <= 0 || sz <= 0) {
            findings.push(`Mesh has zero-extent bounding box (${sx}x${sy}x${sz} mm).`);
          }
          if (Math.max(sx, sy, sz) > 5000) {
            findings.push(`Mesh exceeds 5000mm print/stage bound (${sx}x${sy}x${sz} mm).`);
          }
        }
        verdict = analysis.passed && findings.length === 0 ? "PASS" : "FAIL";
        checks = [
          { id: "mesh_parse", status: analysis.triangles > 0 ? "PASS" : "FAIL", detail: `${analysis.format}, ${analysis.triangles} tris` },
          { id: "watertight_manifold", status: analysis.watertight ? "PASS" : "FAIL", detail: `open=${analysis.openEdges}, nonManifold=${analysis.nonManifoldEdges}` },
          { id: "positive_volume", status: analysis.volumeMm3 > 0 ? "PASS" : "FAIL", detail: `${analysis.volumeMm3} mm3` },
          ...(cleanGate === "mesh_bounds"
            ? [{ id: "bounding_box_mm", status: findings.every((f) => !f.includes("bounding box") && !f.includes("5000mm")) ? "PASS" : "FAIL", detail: `${(analysis.sizeMm || []).join("x")} mm` }]
            : [])
        ];
        summary = verdict === "PASS"
          ? `Watertight ${analysis.format} (${analysis.triangles} tris, ${analysis.sizeMm.join("×")} mm, ${analysis.volumeMm3} mm³)`
          : `Mesh QA failed: ${findings[0] || "invalid or non-manifold geometry"}`;
      }
    } else if (cleanGate === "web_bundle" || cleanGate === "web_responsive") {
      const webDir = this.workspace?.webAppDir;
      const idxPath = webDir ? path.join(webDir, "index.html") : null;
      if (!idxPath || !fs.existsSync(idxPath)) {
        verdict = "FAIL";
        findings.push("Web workspace missing index.html");
        checks.push({ id: "index_exists", status: "FAIL", detail: "Missing index.html" });
      } else {
        const html = fs.readFileSync(idxPath, "utf8");
        if (!/<!doctype html>/i.test(html)) findings.push("index.html missing <!doctype html>.");
        if (!/name=["']viewport["']/i.test(html)) findings.push("index.html missing responsive <meta name=\"viewport\"> tag.");
        const refs = [...html.matchAll(/(?:src|href)=["']([^"'#?]+)["']/gi)].map((m) => m[1]);
        let localRefsChecked = 0;
        for (const ref of refs) {
          if (/^(https?:|data:|mailto:|javascript:|\/api\/|\/public\/|\/src\/|\/workspace-preview\/|\/preview-box\/)/i.test(ref)) continue;
          localRefsChecked += 1;
          const cleanRef = ref.replace(/^\/+/, "");
          const target = path.resolve(webDir, cleanRef);
          if (!target.startsWith(webDir + path.sep) || !fs.existsSync(target)) {
            findings.push(`Broken local web asset reference: ${ref}`);
          }
        }
        checks.push({
          id: "static_bundle",
          status: findings.length === 0 ? "PASS" : "FAIL",
          detail: `${localRefsChecked} local refs verified`
        });

        if (cleanGate === "web_bundle") {
          // Pure static bundle & local asset-link gate (works offline without Chromium)
          if (typeof onMidRunHook === "function") await onMidRunHook();
          metrics = {
            files: this.workspace.listWebFiles().length,
            indexBytes: Buffer.byteLength(html, "utf8"),
            localRefsChecked
          };
          verdict = findings.length === 0 ? "PASS" : "FAIL";
        } else {
          // Real headless browser responsive check via zero-dep raw CDP
          const effectiveChrome = chromeBin !== undefined ? chromeBin : this.qaEngineOptions.chromeBin;
          const browserAudit = await runBrowserResponsiveAudit({
            webDir,
            entryPath: "index.html",
            chromeBin: effectiveChrome
          });

          if (typeof onMidRunHook === "function") await onMidRunHook();

          metrics = {
            files: this.workspace.listWebFiles().length,
            indexBytes: Buffer.byteLength(html, "utf8"),
            localRefsChecked,
            browserAvailable: browserAudit.available,
            browser: browserAudit.browser,
            viewports: browserAudit.viewports,
            consoleErrors: browserAudit.consoleErrors.length,
            pageErrors: browserAudit.pageErrors.length,
            failedRequests: browserAudit.failedRequests.length
          };
          evidence = browserAudit.viewports || [];

          if (!browserAudit.available) {
            checks.push({ id: "cdp_browser_responsive", status: "NOT_RUN", detail: "Chromium binary unavailable" });
            if (findings.length > 0) {
              verdict = "FAIL";
            } else {
              verdict = "NOT_RUN";
              findings.push("Headless Chromium unavailable; real browser layout/overflow QA could not be executed.");
            }
          } else {
            checks.push({
              id: "cdp_browser_responsive",
              status: browserAudit.passed ? "PASS" : "FAIL",
              detail: browserAudit.viewports.map((v) => `${v.name}:+${v.overflowPx}px`).join(", ")
            });
            findings.push(...(browserAudit.findings || []));
            verdict = findings.length === 0 ? "PASS" : "FAIL";
          }
        }
      }
      summary = cleanGate === "web_bundle"
        ? (verdict === "PASS"
            ? `Web static bundle clean (${metrics.files || 0} file(s), ${metrics.localRefsChecked || 0} local refs verified)`
            : `Web bundle QA failed (${findings.length} issue(s)): ${findings[0]}`)
        : (verdict === "PASS"
            ? `Web bundle + real 360/720/1280px CDP browser audit clean (${metrics.files} file(s), 0 overflow, 0 errors)`
            : verdict === "NOT_RUN"
              ? "Web responsive QA NOT RUN: Chromium unavailable"
              : `Web QA failed (${findings.length} issue(s)): ${findings[0]}`);
    } else if (cleanGate === "db_schema") {
      if (!this.workspace) {
        verdict = "NOT_RUN";
        findings.push("Workspace manager unavailable.");
      } else {
        const tablesInfo = await this.workspace.listDbTables();
        if (typeof onMidRunHook === "function") await onMidRunHook();
        if (!tablesInfo.available) {
          verdict = "NOT_RUN";
          findings.push("Built-in node:sqlite unavailable.");
          checks.push({ id: "sqlite_runtime", status: "NOT_RUN", detail: "node:sqlite unavailable" });
          summary = "SQLite QA NOT RUN: node:sqlite unavailable";
        } else if (tablesInfo.tables.length === 0) {
          verdict = "NOT_RUN";
          findings.push("Database has 0 user tables; create schema before db_schema QA can pass.");
          checks.push({ id: "schema_tables_exist", status: "NOT_RUN", detail: "0 user tables" });
          metrics = { tables: 0, integrity: "uninitialized" };
          summary = "SQLite QA NOT RUN: 0 user tables created yet";
        } else {
          const integrity = await this.workspace.queryDatabase("PRAGMA integrity_check");
          const fk = await this.workspace.queryDatabase("PRAGMA foreign_key_check");
          const okInt = integrity.rows?.[0]?.integrity_check === "ok";
          if (!okInt) findings.push(`SQLite integrity_check failed: ${JSON.stringify(integrity.rows)}`);
          if ((fk.rows || []).length > 0) findings.push(`Foreign key violations: ${fk.rows.length}`);
          metrics = {
            tables: tablesInfo.tables.length,
            tableList: tablesInfo.tables,
            integrity: okInt ? "ok" : "failed",
            fkViolations: (fk.rows || []).length
          };
          verdict = findings.length === 0 ? "PASS" : "FAIL";
          checks = [
            { id: "schema_tables_exist", status: "PASS", detail: `${tablesInfo.tables.length} table(s)` },
            { id: "integrity_check", status: okInt ? "PASS" : "FAIL", detail: okInt ? "ok" : "failed" },
            { id: "foreign_key_check", status: (fk.rows || []).length === 0 ? "PASS" : "FAIL", detail: `${(fk.rows || []).length} violations` }
          ];
          summary = verdict === "PASS"
            ? `SQLite integrity OK (${tablesInfo.tables.length} table(s), 0 FK violations)`
            : `SQLite QA failed (${findings.length} issue(s))`;
        }
      }
    } else if (cleanGate === "design_tokens") {
      const md = this.session?.designMd || "";
      if (typeof onMidRunHook === "function") await onMidRunHook();
      const hexes = [...new Set(md.match(/#[0-9a-fA-F]{6}\b/g) || [])];
      if (!md.trim()) {
        findings.push("DESIGN.md is empty — define palette, typography, and layout rules first.");
      } else if (hexes.length < 2) {
        findings.push("DESIGN.md has fewer than 2 #RRGGBB hex palette tokens.");
      }
      metrics = { chars: md.length, paletteColors: hexes };
      verdict = findings.length === 0 ? "PASS" : "FAIL";
      checks = [{ id: "design_hex_tokens", status: verdict, detail: `${hexes.length} hex color tokens` }];
      summary = verdict === "PASS"
        ? `DESIGN.md locked (${md.length} chars, ${hexes.length} palette colors)`
        : findings[0];
    } else if (cleanGate === "sprite_hygiene" || cleanGate === "border_clean") {
      let spriteReport = null;
      if (targetPath) {
        if (!fs.existsSync(resolvedTarget)) {
          verdict = "FAIL";
          findings.push(`Sprite file not found: ${targetPath}`);
        } else {
          spriteReport = inspectPngOrSvg(resolvedTarget);
          findings.push(...(spriteReport.findings || []));
          if (this.engines.pixely && resolvedTarget.toLowerCase().endsWith(".png")) {
            const pix = await this._execExternal(this.engines.pixely, [resolvedTarget], path.dirname(resolvedTarget), 30000);
            spriteReport.pixely = pix.data || { ok: pix.ok, stdout: pix.stdout };
            if (!pix.ok || pix.data?.passed === false) {
              findings.push(`pixely critic flagged sprite defects: ${pix.data?.summary || pix.stderr || pix.stdout || "failed"}`);
            }
          }
          if (this.asepriteRunner?.available && /\.(aseprite|ase|png)$/i.test(resolvedTarget)) {
            const luaParams = { input: resolvedTarget };
            if (paletteHex) luaParams.palette = paletteHex;
            const bc = await this.asepriteRunner.runLibraryScript("border_check", luaParams);
            spriteReport.asepriteBorderCheck = bc.report || { ok: bc.ok };
            if (bc.report && bc.report.clean === false) {
              findings.push(`Aseprite border_check failed: partialAlpha=${bc.report.partialAlphaPixels}, borderOpaque=${bc.report.borderOpaquePixels}`);
            }
          }
          if (typeof onMidRunHook === "function") await onMidRunHook();
          verdict = findings.length === 0 ? "PASS" : "FAIL";
        }
      } else {
        const assets = (this.session?.world?.assets || []).filter((a) => a.kind !== "audio");
        if (typeof onMidRunHook === "function") await onMidRunHook();
        metrics.sceneAssets = assets.length;
        if (assets.length === 0) {
          verdict = "NOT_RUN";
          findings.push("No sprite or visual assets present in scene to inspect.");
        } else {
          for (const a of assets) {
            findings.push(...inspectSceneSpriteAsset(a));
          }
          verdict = findings.length === 0 ? "PASS" : "FAIL";
        }
      }
      metrics = { ...metrics, ...(spriteReport || {}) };
      checks = [{ id: cleanGate === "border_clean" ? "border_clean_inspect" : "sprite_inspect", status: verdict, detail: targetPath || `${metrics.sceneAssets || 0} scene assets` }];
      summary = verdict === "PASS"
        ? (targetPath ? `Sprite "${path.basename(targetPath)}" passed ${cleanGate} checks` : `All ${metrics.sceneAssets} scene visual asset(s) clean`)
        : verdict === "NOT_RUN"
          ? "Sprite QA NOT RUN: no visual assets present"
          : `Sprite QA failed (${findings.length} issue(s))`;
    } else if (cleanGate === "artifact_exists") {
      if (typeof onMidRunHook === "function") await onMidRunHook();
      if (targetPath) {
        if (!fs.existsSync(resolvedTarget)) {
          verdict = "FAIL";
          findings.push(`Required artifact not found: ${targetPath}`);
          metrics = { exists: false, bytes: 0 };
        } else {
          const st = fs.statSync(resolvedTarget);
          metrics = { exists: true, bytes: st.size, path: path.basename(resolvedTarget) };
          if (st.size <= 0) {
            verdict = "FAIL";
            findings.push(`Required artifact is empty (0 bytes): ${targetPath}`);
          } else {
            verdict = "PASS";
          }
        }
      } else {
        const diskArtifacts = this.workspace?.listArtifacts?.() || [];
        metrics = { artifacts: diskArtifacts.length, names: diskArtifacts.map((a) => a.name) };
        if (diskArtifacts.length === 0) {
          verdict = "FAIL";
          findings.push("Required output artifacts missing: 0 artifacts found in workspace.");
        } else {
          verdict = "PASS";
        }
      }
      checks = [{ id: "artifact_presence", status: verdict, detail: JSON.stringify(metrics) }];
      summary = verdict === "PASS"
        ? `Required artifact(s) verified (${metrics.artifacts ?? 1} present)`
        : findings[0];
    } else if (cleanGate === "cutscene_ready") {
      if (typeof onMidRunHook === "function") await onMidRunHook();
      const files = fs.existsSync(this.cutscenesDir)
        ? fs.readdirSync(this.cutscenesDir).filter((f) => f.endsWith(".html"))
        : [];
      metrics = { cutscenes: files.length, files };
      if (files.length === 0) {
        verdict = "FAIL";
        findings.push("No generated cutscene HTML files found.");
      } else {
        for (const f of files) {
          const html = fs.readFileSync(path.join(this.cutscenesDir, f), "utf8");
          if (!html.includes("<canvas") || !html.includes("const SPEC")) {
            findings.push(`Malformed cutscene HTML: ${f}`);
          }
        }
        verdict = findings.length === 0 ? "PASS" : "FAIL";
      }
      checks = [{ id: "cutscene_html_valid", status: verdict, detail: `${files.length} cutscene(s)` }];
      summary = verdict === "PASS" ? `Cutscene ready (${files.length} verified HTML file(s))` : findings[0];
    } else if (cleanGate === "audio_assets") {
      if (typeof onMidRunHook === "function") await onMidRunHook();
      const sceneAudio = (this.session?.world?.assets || []).filter((a) => a.kind === "audio");
      const diskAudio = (this.workspace?.listArtifacts?.() || []).filter((a) => a.kind === "audio");
      const total = sceneAudio.length + diskAudio.length;
      const verifiedClips = [];
      if (notApplicableReason) {
        verdict = "NOT_APPLICABLE";
        checks = [{ id: "audio_assets", status: "NOT_APPLICABLE", detail: String(notApplicableReason) }];
        summary = `Audio assets NOT APPLICABLE: ${notApplicableReason}`;
      } else if (total === 0) {
        verdict = "NOT_RUN";
        findings.push("No audio assets found to verify (import WAV/MP3/OGG or explicitly waive as NOT_APPLICABLE).");
        checks = [{ id: "audio_assets", status: "NOT_RUN", detail: "0 audio files" }];
        summary = "Audio QA NOT RUN: 0 audio assets present";
      } else {
        for (const a of sceneAudio) {
          const label = a.name || a.id || "scene_audio";
          if (!a.src || typeof a.src !== "string") {
            findings.push(`Audio "${label}" has empty src.`);
          } else if (/^data:audio\/[^;]+;base64,/i.test(a.src)) {
            const buf = Buffer.from(a.src.slice(a.src.indexOf(",") + 1), "base64");
            const check = inspectAudioBuffer(buf, label);
            if (!check.valid) findings.push(check.reason);
            else verifiedClips.push({ name: label, format: check.format, bytes: check.bytes });
          } else {
            findings.push(`Audio "${label}" is not a base64 data:audio/ clip.`);
          }
        }
        for (const a of diskAudio) {
          if (this.assetsDir) {
            const full = path.join(this.assetsDir, a.name);
            if (!fs.existsSync(full)) {
              findings.push(`Disk audio "${a.name}" not found.`);
            } else {
              const check = inspectAudioBuffer(fs.readFileSync(full), a.name);
              if (!check.valid) findings.push(check.reason);
              else verifiedClips.push({ name: a.name, format: check.format, bytes: check.bytes });
            }
          }
        }
        verdict = findings.length === 0 ? "PASS" : "FAIL";
        checks = [{ id: "audio_header_magic", status: verdict, detail: `${verifiedClips.length}/${total} valid audio clip(s)` }];
        summary = verdict === "PASS"
          ? `Audio assets verified (${verifiedClips.length} valid WAV/MP3/OGG/FLAC clip(s))`
          : `Audio QA failed (${findings.length} issue(s)): ${findings[0]}`;
      }
      metrics = { sceneAudio: sceneAudio.length, diskAudio: diskAudio.length, totalAudioAssets: total, verifiedAudioClips: verifiedClips.length };
    } else {
      throw new CommandError(400, `Unknown QA gate: ${cleanGate}`);
    }

    // TOCTOU Step 2: verify artifacts did NOT mutate during QA execution
    const afterHashes = this._snapshotGateHashes(cleanGate, resolvedTarget);
    if (JSON.stringify(beforeHashes) !== JSON.stringify(afterHashes)) {
      verdict = "STALE";
      findings.unshift("Artifact changed while QA gate was executing (TOCTOU hash mismatch); previous check invalidated.");
      checks.push({ id: "toctou_immutable_snapshot", status: "STALE", detail: "Hash changed mid-run" });
      summary = `QA invalidated (STALE): artifact mutated during ${cleanGate} execution`;
    }

    const receipt = this._recordReceipt(this._buildReceipt({
      receiptId,
      checkedAt,
      gateId: cleanGate,
      artifactId: targetPath || cleanGate,
      targetPath,
      stepId,
      verdict,
      summary,
      findings,
      checks,
      evidence,
      metrics,
      artifactHashes: afterHashes
    }));

    if (stepId && this.workspace && this._authorityToken) {
      try {
        this.workspace.applyGateVerdict(this._authorityToken, stepId, receipt);
      } catch {
        // Ignore if stepId is not in current lane
      }
    }

    return receipt;
  }

  async runLaneSuite({ lane = null, targetPath = null, chromeBin = undefined } = {}) {
    const activeLane = lane || this.workspace?.state?.lane || "game";
    const laneGates = {
      game: ["game_playtest", "sprite_hygiene"],
      "web-db": ["web_responsive", "db_schema"],
      "fab-3d": targetPath ? ["stl_manifold"] : ["artifact_exists"],
      "print-pod": ["sprite_hygiene", "artifact_exists"],
      media: ["audio_assets", "cutscene_ready"],
      "all-in-one": ["game_playtest", "web_responsive", "db_schema"]
    };
    const gates = laneGates[activeLane] || ["game_playtest"];
    const results = [];
    for (const g of gates) {
      results.push(await this.runGate({ gate: g, targetPath, chromeBin }));
    }
    const allPassed = results.every((r) => r.verdict === "PASS");
    const verdict = allPassed
      ? "PASS"
      : (results.some((r) => r.verdict === "FAIL") ? "FAIL" : results.some((r) => r.verdict === "STALE") ? "STALE" : "NOT_RUN");
    const combinedHashes = {};
    for (const r of results) {
      Object.assign(combinedHashes, r.artifact_hashes || {});
    }
    const aggregateReceipt = this._recordReceipt(this._buildReceipt({
      receiptId: `qa_suite_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      checkedAt: new Date().toISOString(),
      gateId: "full_pass",
      artifactId: `lane:${activeLane}`,
      targetPath,
      stepId: null,
      verdict,
      summary: allPassed
        ? `Lane "${activeLane}" full_pass verified (${results.length}/${results.length} gates PASS)`
        : `Lane "${activeLane}" full_pass ${verdict} (${results.filter((r) => r.verdict === "PASS").length}/${results.length} PASS)`,
      findings: results.flatMap((r) => r.findings || []),
      checks: results.map((r) => ({ id: r.gate_id, status: r.verdict, detail: r.summary || r.verdict })),
      evidence: results.map((r) => ({ receipt_id: r.receipt_id, gate_id: r.gate_id, verdict: r.verdict })),
      metrics: {
        lane: activeLane,
        passedCount: results.filter((r) => r.verdict === "PASS").length,
        failedCount: results.filter((r) => r.verdict === "FAIL").length,
        notRunCount: results.filter((r) => r.verdict === "NOT_RUN").length,
        staleCount: results.filter((r) => r.verdict === "STALE").length
      },
      artifactHashes: combinedHashes
    }));

    return {
      ...aggregateReceipt,
      ok: true,
      lane: activeLane,
      allPassed,
      passedCount: results.filter((r) => r.verdict === "PASS").length,
      failedCount: results.filter((r) => r.verdict === "FAIL").length,
      notRunCount: results.filter((r) => r.verdict === "NOT_RUN").length,
      staleCount: results.filter((r) => r.verdict === "STALE").length,
      results
    };
  }
}

export function registerQaActions(registry, qaSuite) {
  if (!qaSuite) return;

  registry.register({
    name: "qa_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect all built-in QA gates, isolation status, external QA engines, and the auditable QA ledger summary.",
    inputSchema: { type: "object", properties: {} },
    handler: () => qaSuite.getStatus()
  });

  registry.register({
    name: "qa_run_gate",
    roles: ["gatekeeper", "admin"],
    description: "Run an independent Gatule-compatible QA gate (game_playtest, stl_manifold, web_bundle, web_responsive, db_schema, design_tokens, sprite_hygiene, artifact_exists, cutscene_ready, audio_assets, full_pass) and record a hash-bound verdict receipt.",
    inputSchema: {
      type: "object",
      required: ["gate"],
      properties: {
        gate: { type: "string" },
        targetPath: { type: "string" },
        stepId: { type: "string" },
        paletteHex: { type: "string" },
        notApplicableReason: { type: "string" }
      }
    },
    handler: (params) => qaSuite.runGate(params)
  });

  registry.register({
    name: "qa_run_lane_suite",
    roles: ["gatekeeper", "admin"],
    description: "Run the full independent QA gate suite for the active (or specified) workspace lane and return a structured verdict.",
    inputSchema: {
      type: "object",
      properties: {
        lane: { type: "string" },
        targetPath: { type: "string" }
      }
    },
    handler: (params) => qaSuite.runLaneSuite(params || {})
  });

  registry.register({
    name: "qa_ledger",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Read the persisted, gatekeeper-protected auditable QA Gate receipts ledger.",
    inputSchema: { type: "object", properties: {} },
    handler: () => qaSuite.loadLedger()
  });

  registry.register({
    name: "qa_external_run",
    roles: ["gatekeeper", "admin"],
    description: "Execute a sandboxed external QA tool (craft_anything, rea, rust_anything, or pixely; rust_anything setup is blocked) against a workspace target and log the signed receipt to the QA ledger.",
    inputSchema: {
      type: "object",
      required: ["engine"],
      properties: {
        engine: { type: "string", enum: ["craft_anything", "rea", "rust_anything", "pixely"] },
        args: { type: "array", items: { type: "string" } },
        targetPath: { type: "string" },
        timeoutMs: { type: "number" }
      }
    },
    handler: (params) => qaSuite.runExternalTool(params)
  });
}
