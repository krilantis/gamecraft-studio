/**
 * GameCraft Studio — Zero-Dependency Parametric 3D & 2D Shape Kit.
 *
 * Generates:
 *  - Watertight manifold 3D meshes (Binary STL & Wavefront OBJ) verified closed with outward normals:
 *    box, cylinder, cone, pyramid, sphere, torus, gear, column, pedestal, wall_panel
 *  - Crisp 2D vector SVG shapes & UI primitives:
 *    shield, star, hex_tile, badge, arrow, speech_bubble, card_frame, button_pill,
 *    crosshair, gear_2d, diamond, banner
 *
 * Designed so any LLM / agent (even ones that cannot author raw meshes or SVG paths reliably)
 * can generate clean, QA-passing 3D models and 2D vector assets via simple JSON parameters.
 */
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload, sanitizeProjectId } from "./storage.mjs";

export const SHAPES_3D = Object.freeze([
  { id: "box", name: "Box / Crate", defaults: { width: 20, height: 20, depth: 20 } },
  { id: "cylinder", name: "Cylinder / Drum", defaults: { radius: 10, height: 24, segments: 24 } },
  { id: "cone", name: "Cone / Spire", defaults: { radius: 12, height: 26, segments: 24 } },
  { id: "pyramid", name: "Pyramid / Obelisk", defaults: { width: 24, depth: 24, height: 26 } },
  { id: "sphere", name: "UV Sphere / Orb", defaults: { radius: 12, latSegments: 12, lonSegments: 20 } },
  { id: "torus", name: "Torus / Ring", defaults: { majorRadius: 14, minorRadius: 4, majorSegs: 24, minorSegs: 12 } },
  { id: "gear", name: "Spur Gear", defaults: { teeth: 10, outerRadius: 16, innerRadius: 12, height: 5 } },
  { id: "column", name: "Fluted Column", defaults: { radius: 8, height: 32, flutes: 12 } },
  { id: "pedestal", name: "Stepped Pedestal", defaults: { baseWidth: 26, topWidth: 16, height: 14 } },
  { id: "wall_panel", name: "Beveled Wall Panel", defaults: { width: 32, height: 28, depth: 4 } }
]);

export const SHAPES_2D = Object.freeze([
  { id: "shield", name: "Heraldic Shield", defaults: { width: 128, height: 128, fill: "#10b981", stroke: "#d7f7e6" } },
  { id: "star", name: "Star / Emblem", defaults: { width: 128, height: 128, points: 5, fill: "#f59e0b", stroke: "#fef3c7" } },
  { id: "hex_tile", name: "Hex Map Tile", defaults: { width: 128, height: 128, fill: "#065f46", stroke: "#34d399" } },
  { id: "badge", name: "Seal Badge", defaults: { width: 128, height: 128, teeth: 12, fill: "#0284c7", stroke: "#bae6fd" } },
  { id: "arrow", name: "Directional Arrow", defaults: { width: 128, height: 128, fill: "#38bdf8", stroke: "#e0f2fe" } },
  { id: "speech_bubble", name: "Dialogue Bubble", defaults: { width: 160, height: 112, fill: "#0c1310", stroke: "#34d399" } },
  { id: "card_frame", name: "RPG / TCG Card Frame", defaults: { width: 140, height: 196, fill: "#0c1310", stroke: "#34d399" } },
  { id: "button_pill", name: "UI Pill Button", defaults: { width: 180, height: 56, fill: "#065f46", stroke: "#34d399", label: "PLAY" } },
  { id: "crosshair", name: "Reticle / Crosshair", defaults: { width: 128, height: 128, fill: "none", stroke: "#fb7185" } },
  { id: "gear_2d", name: "2D Cog Icon", defaults: { width: 128, height: 128, teeth: 8, fill: "#94a3b8", stroke: "#e2e8f0" } },
  { id: "diamond", name: "Gem / Diamond", defaults: { width: 128, height: 128, fill: "#38bdf8", stroke: "#e0f2fe" } },
  { id: "banner", name: "Ribbon Banner", defaults: { width: 192, height: 64, fill: "#991b1b", stroke: "#fecaca", label: "QUEST" } }
]);

function clampNum(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeColor(c, fallback) {
  const s = String(c || "").trim();
  if (s === "none") return "none";
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  return fallback;
}

/**
 * Watertight mesh builder: stores shared vertices and outward-wound triangle index triples.
 * Guarantees exact shared vertex coordinates across adjacent faces (zero cracks).
 */
class IndexedMesh {
  constructor() {
    this.verts = [];
    this.tris = [];
  }

  addVertex(x, y, z) {
    // Round to 6 decimal places for exact float32 stability
    const idx = this.verts.length;
    this.verts.push([Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5, Math.round(z * 1e5) / 1e5]);
    return idx;
  }

  addTri(a, b, c) {
    if (a === b || b === c || a === c) return;
    this.tris.push([a, b, c]);
  }

  addQuad(a, b, c, d) {
    this.addTri(a, b, c);
    this.addTri(a, c, d);
  }

  /**
   * Ensure net signed volume is positive (outward normals); if negative, flip all triangle windings.
   */
  ensureOutwardWinding() {
    let vol6 = 0;
    for (const [ia, ib, ic] of this.tris) {
      const a = this.verts[ia];
      const b = this.verts[ib];
      const c = this.verts[ic];
      vol6 +=
        a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    if (vol6 < 0) {
      for (const t of this.tris) {
        const tmp = t[1];
        t[1] = t[2];
        t[2] = tmp;
      }
    }
    return Math.abs(vol6) / 6;
  }

  getBounds() {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const [x, y, z] of this.verts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      size: [
        Math.round((maxX - minX) * 1000) / 1000,
        Math.round((maxY - minY) * 1000) / 1000,
        Math.round((maxZ - minZ) * 1000) / 1000
      ]
    };
  }

  toBinaryStl(headerText = "GameCraft Parametric Shape") {
    const triCount = this.tris.length;
    const buf = Buffer.alloc(84 + triCount * 50);
    buf.write(String(headerText).slice(0, 79), 0, "ascii");
    buf.writeUInt32LE(triCount, 80);
    let offset = 84;
    for (const [ia, ib, ic] of this.tris) {
      const a = this.verts[ia];
      const b = this.verts[ib];
      const c = this.verts[ic];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      buf.writeFloatLE(nx, offset);
      buf.writeFloatLE(ny, offset + 4);
      buf.writeFloatLE(nz, offset + 8);
      buf.writeFloatLE(a[0], offset + 12);
      buf.writeFloatLE(a[1], offset + 16);
      buf.writeFloatLE(a[2], offset + 20);
      buf.writeFloatLE(b[0], offset + 24);
      buf.writeFloatLE(b[1], offset + 28);
      buf.writeFloatLE(b[2], offset + 32);
      buf.writeFloatLE(c[0], offset + 36);
      buf.writeFloatLE(c[1], offset + 40);
      buf.writeFloatLE(c[2], offset + 44);
      buf.writeUInt16LE(0, offset + 48);
      offset += 50;
    }
    return buf;
  }

  toObj(name = "shape") {
    const lines = [`# GameCraft Parametric Shape: ${name}`, `o ${sanitizeProjectId(name)}`];
    for (const [x, y, z] of this.verts) {
      lines.push(`v ${x} ${y} ${z}`);
    }
    for (const [a, b, c] of this.tris) {
      lines.push(`f ${a + 1} ${b + 1} ${c + 1}`);
    }
    return `${lines.join("\n")}\n`;
  }
}

/**
 * Extrude a closed 2D CCW ring (x, z) along Y from y0 to y1 with clean center-fan caps.
 * Produces a strictly watertight manifold prism (zero open/non-manifold edges).
 */
function buildStarExtrusion(ring2d, y0, y1) {
  const m = new IndexedMesh();
  const n = ring2d.length;
  const botCenter = m.addVertex(0, y0, 0);
  const topCenter = m.addVertex(0, y1, 0);
  const botIdx = [];
  const topIdx = [];
  for (let i = 0; i < n; i++) {
    botIdx.push(m.addVertex(ring2d[i][0], y0, ring2d[i][1]));
    topIdx.push(m.addVertex(ring2d[i][0], y1, ring2d[i][1]));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    // Bottom cap (normal -Y)
    m.addTri(botCenter, botIdx[i], botIdx[j]);
    // Top cap (normal +Y)
    m.addTri(topCenter, topIdx[j], topIdx[i]);
    // Side quad
    m.addQuad(botIdx[i], topIdx[i], topIdx[j], botIdx[j]);
  }
  m.ensureOutwardWinding();
  return m;
}

/**
 * Loft multiple closed 2D rings stacked along Y (each ring has the same vertex count)
 * with closed bottom and top center-fan caps.
 */
function buildLoftedRings(rings, yValues) {
  const m = new IndexedMesh();
  const n = rings[0].length;
  const k = rings.length;
  const botCenter = m.addVertex(0, yValues[0], 0);
  const topCenter = m.addVertex(0, yValues[k - 1], 0);
  const ringIdx = [];
  for (let r = 0; r < k; r++) {
    const arr = [];
    for (let i = 0; i < n; i++) {
      arr.push(m.addVertex(rings[r][i][0], yValues[r], rings[r][i][1]));
    }
    ringIdx.push(arr);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    m.addTri(botCenter, ringIdx[0][i], ringIdx[0][j]);
    m.addTri(topCenter, ringIdx[k - 1][j], ringIdx[k - 1][i]);
  }
  for (let r = 0; r < k - 1; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      m.addQuad(ringIdx[r][i], ringIdx[r + 1][i], ringIdx[r + 1][j], ringIdx[r][j]);
    }
  }
  m.ensureOutwardWinding();
  return m;
}

export function generateParametric3D(shapeId, params = {}) {
  const id = String(shapeId || "box").trim().toLowerCase();
  let mesh;

  if (id === "box") {
    const w = clampNum(params.width, 20, 1, 500) / 2;
    const h = clampNum(params.height, 20, 1, 500);
    const d = clampNum(params.depth, 20, 1, 500) / 2;
    mesh = buildStarExtrusion([[-w, -d], [w, -d], [w, d], [-w, d]], 0, h);
  } else if (id === "cylinder") {
    const r = clampNum(params.radius, 10, 0.5, 500);
    const h = clampNum(params.height, 24, 1, 500);
    const segs = Math.round(clampNum(params.segments, 24, 6, 96));
    const ring = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      ring.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    mesh = buildStarExtrusion(ring, 0, h);
  } else if (id === "cone") {
    const r = clampNum(params.radius, 12, 0.5, 500);
    const h = clampNum(params.height, 26, 1, 500);
    const segs = Math.round(clampNum(params.segments, 24, 6, 96));
    mesh = new IndexedMesh();
    const botCenter = mesh.addVertex(0, 0, 0);
    const apex = mesh.addVertex(0, h, 0);
    const base = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      base.push(mesh.addVertex(Math.cos(a) * r, 0, Math.sin(a) * r));
    }
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      mesh.addTri(botCenter, base[i], base[j]);
      mesh.addTri(apex, base[j], base[i]);
    }
    mesh.ensureOutwardWinding();
  } else if (id === "pyramid") {
    const w = clampNum(params.width, 24, 1, 500) / 2;
    const d = clampNum(params.depth, 24, 1, 500) / 2;
    const h = clampNum(params.height, 26, 1, 500);
    mesh = new IndexedMesh();
    const bot = mesh.addVertex(0, 0, 0);
    const apex = mesh.addVertex(0, h, 0);
    const v = [
      mesh.addVertex(-w, 0, -d),
      mesh.addVertex(w, 0, -d),
      mesh.addVertex(w, 0, d),
      mesh.addVertex(-w, 0, d)
    ];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      mesh.addTri(bot, v[i], v[j]);
      mesh.addTri(apex, v[j], v[i]);
    }
    mesh.ensureOutwardWinding();
  } else if (id === "sphere") {
    const r = clampNum(params.radius, 12, 0.5, 500);
    const latSegs = Math.round(clampNum(params.latSegments, 12, 4, 48));
    const lonSegs = Math.round(clampNum(params.lonSegments, 20, 6, 64));
    mesh = new IndexedMesh();
    const south = mesh.addVertex(0, 0, 0);
    const north = mesh.addVertex(0, r * 2, 0);
    const rings = [];
    for (let lat = 1; lat < latSegs; lat++) {
      const phi = (lat / latSegs) * Math.PI;
      const y = r - Math.cos(phi) * r;
      const rad = Math.sin(phi) * r;
      const row = [];
      for (let lon = 0; lon < lonSegs; lon++) {
        const theta = (lon / lonSegs) * Math.PI * 2;
        row.push(mesh.addVertex(Math.cos(theta) * rad, y, Math.sin(theta) * rad));
      }
      rings.push(row);
    }
    for (let lon = 0; lon < lonSegs; lon++) {
      const next = (lon + 1) % lonSegs;
      mesh.addTri(south, rings[0][lon], rings[0][next]);
      mesh.addTri(north, rings[rings.length - 1][next], rings[rings.length - 1][lon]);
    }
    for (let k = 0; k < rings.length - 1; k++) {
      for (let lon = 0; lon < lonSegs; lon++) {
        const next = (lon + 1) % lonSegs;
        mesh.addQuad(rings[k][lon], rings[k + 1][lon], rings[k + 1][next], rings[k][next]);
      }
    }
    mesh.ensureOutwardWinding();
  } else if (id === "torus") {
    const R = clampNum(params.majorRadius, 14, 2, 400);
    const r = clampNum(params.minorRadius, 4, 0.5, Math.max(1, R - 0.5));
    const majorSegs = Math.round(clampNum(params.majorSegs, 24, 8, 64));
    const minorSegs = Math.round(clampNum(params.minorSegs, 12, 6, 36));
    mesh = new IndexedMesh();
    const grid = [];
    for (let i = 0; i < majorSegs; i++) {
      const u = (i / majorSegs) * Math.PI * 2;
      const cu = Math.cos(u), su = Math.sin(u);
      const ring = [];
      for (let j = 0; j < minorSegs; j++) {
        const v = (j / minorSegs) * Math.PI * 2;
        const cv = Math.cos(v), sv = Math.sin(v);
        const rad = R + r * cv;
        ring.push(mesh.addVertex(rad * cu, r + r * sv, rad * su));
      }
      grid.push(ring);
    }
    for (let i = 0; i < majorSegs; i++) {
      const i2 = (i + 1) % majorSegs;
      for (let j = 0; j < minorSegs; j++) {
        const j2 = (j + 1) % minorSegs;
        mesh.addQuad(grid[i][j], grid[i2][j], grid[i2][j2], grid[i][j2]);
      }
    }
    mesh.ensureOutwardWinding();
  } else if (id === "gear") {
    const teeth = Math.round(clampNum(params.teeth, 10, 4, 48));
    const outerR = clampNum(params.outerRadius, 16, 3, 500);
    const innerR = clampNum(params.innerRadius, outerR * 0.75, 1.5, outerR * 0.95);
    const h = clampNum(params.height, 5, 1, 200);
    const ring = [];
    for (let i = 0; i < teeth; i++) {
      const base = (i / teeth) * Math.PI * 2;
      const step = (Math.PI * 2) / teeth;
      const pts = [
        [base, innerR],
        [base + step * 0.18, innerR],
        [base + step * 0.28, outerR],
        [base + step * 0.62, outerR],
        [base + step * 0.72, innerR]
      ];
      for (const [ang, rad] of pts) {
        ring.push([Math.cos(ang) * rad, Math.sin(ang) * rad]);
      }
    }
    mesh = buildStarExtrusion(ring, 0, h);
  } else if (id === "column") {
    const r = clampNum(params.radius, 8, 1, 250);
    const h = clampNum(params.height, 32, 4, 600);
    const flutes = Math.round(clampNum(params.flutes, 12, 4, 32));
    const n = flutes * 2;
    const baseRing = [];
    const shaftRing = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      baseRing.push([Math.cos(a) * r * 1.25, Math.sin(a) * r * 1.25]);
      const fluteR = i % 2 === 0 ? r : r * 0.88;
      shaftRing.push([Math.cos(a) * fluteR, Math.sin(a) * fluteR]);
    }
    mesh = buildLoftedRings(
      [baseRing, baseRing, shaftRing, shaftRing, baseRing, baseRing],
      [0, h * 0.1, h * 0.14, h * 0.86, h * 0.9, h]
    );
  } else if (id === "pedestal") {
    const bw = clampNum(params.baseWidth, 26, 4, 500) / 2;
    const tw = clampNum(params.topWidth, 16, 2, bw * 2) / 2;
    const h = clampNum(params.height, 14, 2, 400);
    const sq = (s) => [[-s, -s], [s, -s], [s, s], [-s, s]];
    const mid = (bw + tw) / 2;
    mesh = buildLoftedRings(
      [sq(bw), sq(bw), sq(mid), sq(mid), sq(tw), sq(tw)],
      [0, h * 0.25, h * 0.35, h * 0.7, h * 0.8, h]
    );
  } else if (id === "wall_panel") {
    const w = clampNum(params.width, 32, 4, 600) / 2;
    const h = clampNum(params.height, 28, 4, 600);
    const d = clampNum(params.depth, 4, 1, 200) / 2;
    const rect = (rx, rz) => [[-rx, -rz], [rx, -rz], [rx, rz], [-rx, rz]];
    mesh = buildLoftedRings(
      [rect(w, d), rect(w, d), rect(w * 0.96, d * 0.82), rect(w * 0.96, d * 0.82), rect(w, d), rect(w, d)],
      [0, h * 0.12, h * 0.18, h * 0.82, h * 0.88, h]
    );
  } else {
    throw new CommandError(400, `Unknown 3D shape "${shapeId}". Available: ${SHAPES_3D.map((s) => s.id).join(", ")}`);
  }

  const volume = Math.round(mesh.ensureOutwardWinding() * 1000) / 1000;
  const bounds = mesh.getBounds();
  return {
    id,
    mesh,
    triangleCount: mesh.tris.length,
    vertexCount: mesh.verts.length,
    volume,
    bounds
  };
}

export function generateParametric2D(shapeId, params = {}) {
  const id = String(shapeId || "shield").trim().toLowerCase();
  const w = Math.round(clampNum(params.width, id === "card_frame" ? 140 : id === "button_pill" ? 180 : id === "banner" ? 192 : 128, 16, 1024));
  const h = Math.round(clampNum(params.height, id === "card_frame" ? 196 : id === "button_pill" ? 56 : id === "banner" ? 64 : 128, 16, 1024));
  const sw = clampNum(params.strokeWidth, 4, 0, 24);
  const fill = safeColor(params.fill, "#10b981");
  const stroke = safeColor(params.stroke, "#d7f7e6");
  const label = escapeXml(String(params.label || "").slice(0, 28));
  const cx = w / 2;
  const cy = h / 2;
  const pad = Math.max(6, sw + 2);
  let body = "";

  if (id === "shield") {
    body = `<path d="M ${cx} ${pad} L ${w - pad} ${h * 0.22} L ${w - pad * 1.3} ${h * 0.62} Q ${cx} ${h - pad} ${cx} ${h - pad} Q ${cx} ${h - pad} ${pad * 1.3} ${h * 0.62} L ${pad} ${h * 0.22} Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (id === "star") {
    const pts = Math.round(clampNum(params.points, 5, 3, 16));
    const rOut = Math.min(w, h) / 2 - pad;
    const rIn = rOut * 0.45;
    const coords = [];
    for (let i = 0; i < pts * 2; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / pts;
      const r = i % 2 === 0 ? rOut : rIn;
      coords.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
    }
    body = `<polygon points="${coords.join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (id === "hex_tile") {
    const r = Math.min(w, h) / 2 - pad;
    const coords = [];
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 - Math.PI / 6;
      coords.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
    }
    body = `<polygon points="${coords.join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (id === "badge") {
    const teeth = Math.round(clampNum(params.teeth, 12, 6, 32));
    const rOut = Math.min(w, h) / 2 - pad;
    const rIn = rOut * 0.84;
    const coords = [];
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i * Math.PI) / teeth;
      const r = i % 2 === 0 ? rOut : rIn;
      coords.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
    }
    body = `<polygon points="${coords.join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/><circle cx="${cx}" cy="${cy}" r="${(rIn * 0.72).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${Math.max(1.5, sw * 0.5)}" opacity="0.8"/>`;
  } else if (id === "arrow") {
    body = `<polygon points="${pad},${h * 0.34} ${w * 0.56},${h * 0.34} ${w * 0.56},${pad} ${w - pad},${cy} ${w * 0.56},${h - pad} ${w * 0.56},${h * 0.66} ${pad},${h * 0.66}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (id === "speech_bubble") {
    const rx = 14;
    const bh = h * 0.74;
    body = `<path d="M ${pad + rx} ${pad} H ${w - pad - rx} Q ${w - pad} ${pad} ${w - pad} ${pad + rx} V ${bh - rx} Q ${w - pad} ${bh} ${w - pad - rx} ${bh} H ${w * 0.42} L ${w * 0.24} ${h - pad} L ${w * 0.28} ${bh} H ${pad + rx} Q ${pad} ${bh} ${pad} ${bh - rx} V ${pad + rx} Q ${pad} ${pad} ${pad + rx} ${pad} Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (id === "card_frame") {
    body = `<rect x="${pad}" y="${pad}" width="${w - pad * 2}" height="${h - pad * 2}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/><rect x="${pad + 8}" y="${pad + 8}" width="${w - (pad + 8) * 2}" height="${h * 0.48}" rx="6" fill="none" stroke="${stroke}" stroke-width="${Math.max(1.5, sw * 0.5)}" opacity="0.8"/><line x1="${pad + 10}" y1="${h * 0.66}" x2="${w - pad - 10}" y2="${h * 0.66}" stroke="${stroke}" stroke-width="2" opacity="0.6"/>`;
  } else if (id === "button_pill") {
    const r = (h - pad * 2) / 2;
    body = `<rect x="${pad}" y="${pad}" width="${w - pad * 2}" height="${h - pad * 2}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    if (label) {
      body += `<text x="${cx}" y="${cy + 6}" text-anchor="middle" font-family="monospace,sans-serif" font-size="${Math.round(h * 0.34)}" font-weight="700" fill="${stroke}">${label}</text>`;
    }
  } else if (id === "crosshair") {
    const r = Math.min(w, h) * 0.34;
    body = `<circle cx="${cx}" cy="${cy}" r="${r.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${sw}"/><line x1="${cx}" y1="${pad}" x2="${cx}" y2="${cy - r * 0.4}" stroke="${stroke}" stroke-width="${sw}"/><line x1="${cx}" y1="${cy + r * 0.4}" x2="${cx}" y2="${h - pad}" stroke="${stroke}" stroke-width="${sw}"/><line x1="${pad}" y1="${cy}" x2="${cx - r * 0.4}" y2="${cy}" stroke="${stroke}" stroke-width="${sw}"/><line x1="${cx + r * 0.4}" y1="${cy}" x2="${w - pad}" y2="${cy}" stroke="${stroke}" stroke-width="${sw}"/><circle cx="${cx}" cy="${cy}" r="3" fill="${stroke}"/>`;
  } else if (id === "gear_2d") {
    const teeth = Math.round(clampNum(params.teeth, 8, 4, 24));
    const rOut = Math.min(w, h) / 2 - pad;
    const rIn = rOut * 0.76;
    const coords = [];
    for (let i = 0; i < teeth; i++) {
      const base = (i / teeth) * Math.PI * 2;
      const step = (Math.PI * 2) / teeth;
      for (const [ang, rad] of [
        [base, rIn], [base + step * 0.2, rIn], [base + step * 0.3, rOut], [base + step * 0.6, rOut], [base + step * 0.7, rIn]
      ]) {
        coords.push(`${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`);
      }
    }
    body = `<polygon points="${coords.join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/><circle cx="${cx}" cy="${cy}" r="${(rIn * 0.38).toFixed(1)}" fill="#070b09" stroke="${stroke}" stroke-width="${sw}"/>`;
  } else if (id === "diamond") {
    body = `<polygon points="${cx},${pad} ${w - pad},${cy} ${cx},${h - pad} ${pad},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/><polyline points="${pad},${cy} ${cx},${h * 0.36} ${w - pad},${cy}" fill="none" stroke="${stroke}" stroke-width="${Math.max(1.5, sw * 0.5)}" opacity="0.65"/>`;
  } else if (id === "banner") {
    body = `<polygon points="${pad},${h * 0.22} ${w * 0.16},${h * 0.22} ${w * 0.16},${h * 0.85} ${pad},${h * 0.85} ${w * 0.08},${h * 0.54}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/><polygon points="${w - pad},${h * 0.22} ${w * 0.84},${h * 0.22} ${w * 0.84},${h * 0.85} ${w - pad},${h * 0.85} ${w * 0.92},${h * 0.54}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/><rect x="${w * 0.12}" y="${pad}" width="${w * 0.76}" height="${h * 0.66}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    if (label) {
      body += `<text x="${cx}" y="${h * 0.48}" text-anchor="middle" font-family="monospace,sans-serif" font-size="${Math.round(h * 0.28)}" font-weight="700" fill="${stroke}">${label}</text>`;
    }
  } else {
    throw new CommandError(400, `Unknown 2D shape "${shapeId}". Available: ${SHAPES_2D.map((s) => s.id).join(", ")}`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`;
  return { id, width: w, height: h, svg };
}

export function registerShapeLibraryActions(registry, { projectsDir, workspace, session, importedAssets }) {
  const artifactsDir = path.join(path.resolve(projectsDir), "_workspace", "artifacts");

  registry.register({
    name: "shape_list",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List built-in zero-dependency parametric 3D (watertight STL/OBJ) and 2D (SVG) kitbashing shapes and their default parameters.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      shapes3d: SHAPES_3D,
      shapes2d: SHAPES_2D
    })
  });

  registry.register({
    name: "shape_generate",
    roles: ["builder", "admin"],
    description: "Generate a clean watertight 3D mesh (STL/OBJ) or 2D vector SVG primitive from JSON parameters, save it to workspace artifacts, and optionally import 2D SVGs into the live Scene Asset Library.",
    inputSchema: {
      type: "object",
      required: ["kind", "shape"],
      properties: {
        kind: { type: "string", enum: ["3d", "2d"] },
        shape: { type: "string" },
        name: { type: "string" },
        format: { type: "string", enum: ["stl", "obj", "svg"] },
        params: { type: "object" },
        importToAssets: { type: "boolean" }
      }
    },
    handler: (input = {}) => {
      const kind = String(input.kind || "3d").toLowerCase();
      const shape = String(input.shape || (kind === "2d" ? "shield" : "box")).toLowerCase();
      const params = input.params && typeof input.params === "object" ? input.params : input;
      const baseName = sanitizeProjectId(input.name || `${shape}_${Date.now().toString(36).slice(-4)}`);
      fs.mkdirSync(artifactsDir, { recursive: true });

      if (kind === "3d") {
        const fmt = input.format === "obj" ? "obj" : "stl";
        const built = generateParametric3D(shape, params);
        const filename = `${baseName}.${fmt}`;
        const outPath = path.join(artifactsDir, filename);
        if (fmt === "obj") {
          fs.writeFileSync(outPath, built.mesh.toObj(baseName), "utf8");
        } else {
          fs.writeFileSync(outPath, built.mesh.toBinaryStl(`GameCraft ${shape}`), null);
        }
        const stat = fs.statSync(outPath);
        workspace?.registerArtifact?.({
          name: filename,
          kind: fmt === "obj" ? "mesh_obj" : "mesh_stl",
          path: outPath,
          bytes: stat.size
        });
        return {
          ok: true,
          kind: "3d",
          shape: built.id,
          format: fmt,
          filename,
          path: outPath,
          bytes: stat.size,
          triangleCount: built.triangleCount,
          vertexCount: built.vertexCount,
          volume: built.volume,
          bounds: built.bounds
        };
      }

      if (kind === "2d") {
        const built = generateParametric2D(shape, params);
        const filename = `${baseName}.svg`;
        const outPath = path.join(artifactsDir, filename);
        fs.writeFileSync(outPath, built.svg, "utf8");
        const stat = fs.statSync(outPath);
        workspace?.registerArtifact?.({
          name: filename,
          kind: "vector_svg",
          path: outPath,
          bytes: stat.size
        });
        let importedAsset = null;
        if (input.importToAssets !== false && session?.world) {
          importedAsset = importAssetFromPayload(
            { name: filename, kind: "svg", src: built.svg },
            { importedAssets }
          );
          session.world.addAsset(importedAsset);
          session.broadcast?.("asset_imported", { asset: importedAsset, version: session.world.version || 1 });
        }
        return {
          ok: true,
          kind: "2d",
          shape: built.id,
          format: "svg",
          filename,
          path: outPath,
          bytes: stat.size,
          width: built.width,
          height: built.height,
          asset: importedAsset ? { id: importedAsset.id, name: importedAsset.name, kind: importedAsset.kind } : null
        };
      }

      throw new CommandError(400, 'kind must be "3d" or "2d"');
    }
  });
}
