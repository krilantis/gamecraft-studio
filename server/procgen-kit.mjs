/**
 * GameCraft Studio — Zero-Dependency Pure-JS Procedural Generation Kit (Lap 6).
 *
 * Four deterministic, seeded pure-JS generators callable via Agent API, Paste Bridge, or UI:
 *  1. `proc_sprite`  — Crisp 16/24/32px transparent PNG pixel sprites + 4-frame animated sheets
 *                      (mirror-symmetry masks, 1px silhouette outline, locked palettes, top-left shading)
 *  2. `proc_sfx`     — ZzFX-style 16-bit PCM `.wav` game sound effects synthesizer
 *                      (jump, coin, laser, explosion, hit, powerup, footstep, magic, door, ui_click)
 *  3. `proc_texture` — Seamless tileable 2D textures + Sobel tangent-space normal maps
 *                      (stone, brick, wood, grass, water, metal, checker, dungeon_floor, circuit, lava)
 *  4. `proc_map`     — Solvable 2D dungeon (rooms+corridors), cellular cave, and FBM biome maps
 *                      with BFS start->exit verification, PNG preview, JSON grid, and live Scene spawn.
 *
 * Zero npm dependencies; pure Node.js v22 ESM.
 */
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { encodeRgbaPng } from "./pbr-photoshoot.mjs";
import { importAssetFromPayload, sanitizeProjectId } from "./storage.mjs";

// --- 1. Deterministic Seeded PRNG (Mulberry32) ---
export function hashSeed(seedInput) {
  if (typeof seedInput === "number" && Number.isFinite(seedInput)) {
    return (Math.floor(seedInput) >>> 0) || 1337;
  }
  const str = String(seedInput ?? "gamecraft");
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1337;
}

export function createRng(seedInput) {
  let a = hashSeed(seedInput);
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function hexToRgb(hex, fallback = [52, 211, 153]) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || "").trim());
  if (!m) return fallback;
  return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
}

export const SPRITE_PALETTES = Object.freeze({
  emerald: { outline: "#052e16", dark: "#065f46", mid: "#10b981", light: "#6ee7b7", accent: "#38bdf8" },
  ember: { outline: "#2a0808", dark: "#991b1b", mid: "#ef4444", light: "#fca5a5", accent: "#f59e0b" },
  frost: { outline: "#082032", dark: "#0369a1", mid: "#38bdf8", light: "#bae6fd", accent: "#e0f2fe" },
  arcane: { outline: "#1e1035", dark: "#5b21b6", mid: "#8b5cf6", light: "#c4b5fd", accent: "#f472b6" },
  gold: { outline: "#2e1a05", dark: "#92400e", mid: "#f59e0b", light: "#fde68a", accent: "#fef3c7" },
  cyber: { outline: "#050b14", dark: "#0f766e", mid: "#2dd4bf", light: "#99f6e4", accent: "#fb7185" },
  bone: { outline: "#18181b", dark: "#52525b", mid: "#a1a1aa", light: "#f4f4f5", accent: "#fb7185" }
});

// Half-width mirror masks (8x16 -> mirrored to 16x16):
// '.' = empty, '0' = optional body, '1' = solid body, '2' = accent/eye/gem
export const SPRITE_ARCHETYPES = Object.freeze({
  hero: [
    "........",
    ".....000",
    "....0111",
    "....1211",
    "....0111",
    ".....011",
    "...01111",
    "..011211",
    "..011111",
    "...00111",
    "....0111",
    "....1101",
    "....11..",
    "....10..",
    "...010..",
    "........"
  ],
  monster: [
    "........",
    "...00...",
    "..010000",
    "...11111",
    "..012111",
    "..111111",
    ".0111211",
    ".0111111",
    "..011111",
    "..001110",
    "...11011",
    "..010.01",
    "..10....",
    "..00....",
    "........",
    "........"
  ],
  slime: [
    "........",
    "........",
    "........",
    "........",
    "........",
    ".....000",
    "....0111",
    "...01111",
    "..011211",
    "..111111",
    ".0111111",
    ".0111111",
    "..111111",
    "...00000",
    "........",
    "........"
  ],
  ship: [
    "........",
    ".......1",
    "......11",
    "......12",
    ".....112",
    "....0111",
    "...01111",
    "..011211",
    ".0111111",
    ".1101111",
    ".10.0111",
    "....0211",
    ".....020",
    "......0.",
    "........",
    "........"
  ],
  sword: [
    "........",
    ".......1",
    "......11",
    "......12",
    "......11",
    "......11",
    "......11",
    "......11",
    "......11",
    "....2222",
    ".....022",
    "......11",
    "......11",
    ".....022",
    "......00",
    "........"
  ],
  potion: [
    "........",
    "......11",
    ".....011",
    "......11",
    ".....011",
    "....1111",
    "...11221",
    "...12222",
    "...12222",
    "...12222",
    "...12221",
    "....1111",
    ".....111",
    "........",
    "........",
    "........"
  ],
  chest: [
    "........",
    "........",
    "........",
    "........",
    "..011111",
    ".0111111",
    ".1111122",
    ".1111122",
    ".1111111",
    ".1111111",
    ".1111111",
    ".0111111",
    "..000000",
    "........",
    "........",
    "........"
  ]
});

/**
 * 1. Procedural Pixel Sprite & Animated Sheet Generator.
 */
export function generatePixelSprite({
  archetype = "hero",
  palette = "emerald",
  seed = 1337,
  scale = 2,
  frames = 4
} = {}) {
  const archKey = SPRITE_ARCHETYPES[archetype] ? archetype : "hero";
  const pal = SPRITE_PALETTES[palette] || SPRITE_PALETTES.emerald;
  const rng = createRng(`${archKey}:${palette}:${seed}`);
  const mask = SPRITE_ARCHETYPES[archKey];
  const baseW = 16;
  const baseH = 16;
  const pxScale = clamp(Math.round(Number(scale) || 2), 1, 8);
  const frameCount = clamp(Math.round(Number(frames) || 1), 1, 8);

  // Build mirrored 16x16 cell grid: 0=empty, 1=outline, 2=dark, 3=mid, 4=light, 5=accent
  const grid = Array.from({ length: baseH }, () => new Uint8Array(baseW));
  for (let y = 0; y < baseH; y++) {
    const row = mask[y];
    for (let x = 0; x < 8; x++) {
      const ch = row[x];
      let val = 0;
      if (ch === "1") val = 3;
      else if (ch === "2") val = 5;
      else if (ch === "0") val = rng() > 0.45 ? 3 : 0;
      if (val === 3) {
        // Top-left lighting + slight seeded texture variation
        if (y < 6 && rng() > 0.35) val = 4;
        else if (y > 10 && rng() > 0.3) val = 2;
        else if (rng() > 0.82) val = 4;
      }
      grid[y][x] = val;
      grid[y][baseW - 1 - x] = val;
    }
  }

  // Add crisp 1px silhouette outline around all filled pixels
  const outlined = Array.from({ length: baseH }, (_, y) => Uint8Array.from(grid[y]));
  for (let y = 0; y < baseH; y++) {
    for (let x = 0; x < baseW; x++) {
      if (grid[y][x] !== 0) continue;
      const hasNeighbor =
        (y > 0 && grid[y - 1][x] > 0) ||
        (y < baseH - 1 && grid[y + 1][x] > 0) ||
        (x > 0 && grid[y][x - 1] > 0) ||
        (x < baseW - 1 && grid[y][x + 1] > 0);
      if (hasNeighbor) outlined[y][x] = 1;
    }
  }

  const colorMap = [
    null,
    hexToRgb(pal.outline),
    hexToRgb(pal.dark),
    hexToRgb(pal.mid),
    hexToRgb(pal.light),
    hexToRgb(pal.accent)
  ];

  const renderFrameRgba = (frameIdx) => {
    const fw = baseW * pxScale;
    const fh = baseH * pxScale;
    const rgba = Buffer.alloc(fw * fh * 4);
    const bobY = frameIdx % 2 === 1 ? -1 : 0;
    const legShift = frameIdx === 1 ? 1 : frameIdx === 3 ? -1 : 0;

    for (let y = 0; y < baseH; y++) {
      for (let x = 0; x < baseW; x++) {
        let srcY = y - bobY;
        let srcX = x;
        if (y >= 11 && legShift !== 0) {
          srcX = x + (x < 8 ? legShift : -legShift);
        }
        if (srcY < 0 || srcY >= baseH || srcX < 0 || srcX >= baseW) continue;
        const cIdx = outlined[srcY][srcX];
        const rgb = colorMap[cIdx];
        if (!rgb) continue;
        for (let sy = 0; sy < pxScale; sy++) {
          for (let sx = 0; sx < pxScale; sx++) {
            const o = ((y * pxScale + sy) * fw + (x * pxScale + sx)) * 4;
            rgba[o] = rgb[0];
            rgba[o + 1] = rgb[1];
            rgba[o + 2] = rgb[2];
            rgba[o + 3] = 255;
          }
        }
      }
    }
    return rgba;
  };

  const fw = baseW * pxScale;
  const fh = baseH * pxScale;
  const frameRgbas = [];
  for (let f = 0; f < frameCount; f++) frameRgbas.push(renderFrameRgba(f));

  const heroPng = encodeRgbaPng(fw, fh, frameRgbas[0]);
  let sheetPng = null;
  if (frameCount > 1) {
    const sheetW = fw * frameCount;
    const sheetRgba = Buffer.alloc(sheetW * fh * 4);
    for (let f = 0; f < frameCount; f++) {
      const src = frameRgbas[f];
      for (let y = 0; y < fh; y++) {
        src.copy(sheetRgba, (y * sheetW + f * fw) * 4, y * fw * 4, (y + 1) * fw * 4);
      }
    }
    sheetPng = encodeRgbaPng(sheetW, fh, sheetRgba);
  }

  return {
    archetype: archKey,
    palette: SPRITE_PALETTES[palette] ? palette : "emerald",
    seed: hashSeed(seed),
    frameWidth: fw,
    frameHeight: fh,
    frameCount,
    heroPng,
    sheetPng
  };
}

// --- 2. Procedural 16-bit PCM WAV SFX Synthesizer (ZzFX-style pure math) ---
export const SFX_PRESETS = Object.freeze({
  jump: { wave: "square", freq: 240, slide: 420, duration: 0.22, attack: 0.01, decay: 0.18, volume: 0.6 },
  coin: { wave: "triangle", freq: 780, slide: 520, duration: 0.24, attack: 0.005, decay: 0.2, volume: 0.65, arpeggio: 1.5 },
  laser: { wave: "saw", freq: 920, slide: -720, duration: 0.18, attack: 0.005, decay: 0.16, volume: 0.55 },
  explosion: { wave: "noise", freq: 140, slide: -95, duration: 0.45, attack: 0.008, decay: 0.4, volume: 0.75, bitcrush: 3 },
  hit: { wave: "noise", freq: 220, slide: -160, duration: 0.16, attack: 0.004, decay: 0.14, volume: 0.7, bitcrush: 2 },
  powerup: { wave: "square", freq: 340, slide: 640, duration: 0.36, attack: 0.01, decay: 0.3, volume: 0.6, tremolo: 18 },
  footstep: { wave: "noise", freq: 180, slide: -60, duration: 0.08, attack: 0.003, decay: 0.07, volume: 0.45 },
  magic: { wave: "sine", freq: 520, slide: 310, duration: 0.42, attack: 0.03, decay: 0.35, volume: 0.6, tremolo: 24 },
  door: { wave: "saw", freq: 110, slide: -35, duration: 0.32, attack: 0.02, decay: 0.28, volume: 0.55, bitcrush: 2 },
  ui_click: { wave: "sine", freq: 880, slide: 120, duration: 0.06, attack: 0.002, decay: 0.05, volume: 0.5 }
});

export function encodeMonoWav(samples, sampleRate = 22050) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = clamp(samples[i], -1, 1);
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

export function generateProceduralSfx({
  preset = "coin",
  seed = 1337,
  wave,
  freq,
  slide,
  duration,
  volume,
  tremolo,
  bitcrush
} = {}) {
  const presetKey = SFX_PRESETS[preset] ? preset : "coin";
  const base = SFX_PRESETS[presetKey];
  const rng = createRng(`${presetKey}:${seed}`);
  const jitter = 0.92 + rng() * 0.16;

  const sampleRate = 22050;
  const dur = clamp(Number(duration ?? base.duration), 0.04, 2.0);
  const f0 = clamp(Number(freq ?? base.freq * jitter), 40, 4000);
  const fSlide = clamp(Number(slide ?? base.slide), -3000, 3000);
  const vol = clamp(Number(volume ?? base.volume), 0.1, 1.0);
  const atk = clamp(Number(base.attack ?? 0.01), 0.001, dur * 0.4);
  const wType = ["sine", "square", "saw", "triangle", "noise"].includes(wave) ? wave : base.wave;
  const trem = clamp(Number(tremolo ?? base.tremolo ?? 0), 0, 60);
  const crush = clamp(Math.round(Number(bitcrush ?? base.bitcrush ?? 0)), 0, 8);
  const arp = Number(base.arpeggio || 0);

  const n = Math.floor(sampleRate * dur);
  const samples = new Float32Array(n);
  let phase = 0;
  let heldNoise = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const u = i / n;
    let f = Math.max(30, f0 + fSlide * u);
    if (arp > 0 && u > 0.35) f *= arp;

    phase += (f * Math.PI * 2) / sampleRate;
    let raw = 0;
    if (wType === "sine") {
      raw = Math.sin(phase);
    } else if (wType === "square") {
      raw = Math.sin(phase) >= 0 ? 1 : -1;
    } else if (wType === "saw") {
      const p = (phase / (Math.PI * 2)) % 1;
      raw = p * 2 - 1;
    } else if (wType === "triangle") {
      const p = (phase / (Math.PI * 2)) % 1;
      raw = 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    } else {
      const stepDiv = Math.max(1, Math.round(sampleRate / Math.max(80, f * 6)));
      if (i % stepDiv === 0) heldNoise = rng() * 2 - 1;
      raw = heldNoise;
    }

    // Attack / decay envelope
    const env = t < atk ? t / atk : Math.pow(Math.max(0, 1 - (t - atk) / Math.max(0.01, dur - atk)), 1.6);
    const mod = trem > 0 ? 0.65 + 0.35 * Math.sin(t * trem * Math.PI * 2) : 1;
    let out = raw * env * mod * vol;

    if (crush > 0) {
      const levels = Math.pow(2, 8 - crush);
      out = Math.round(out * levels) / levels;
    }
    samples[i] = out;
  }

  return {
    preset: presetKey,
    seed: hashSeed(seed),
    sampleRate,
    durationSec: dur,
    wavBuffer: encodeMonoWav(samples, sampleRate)
  };
}

// --- 3. Seamless Tileable 2D Textures & Sobel Normal Maps ---
export const TEXTURE_STYLES = Object.freeze([
  "stone", "brick", "wood", "grass", "water", "metal", "checker", "dungeon_floor", "circuit", "lava"
]);

function tileableValueNoise(x, y, period, seedInt) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const hash2 = (ix, iy) => {
    const wx = ((ix % period) + period) % period;
    const wy = ((iy % period) + period) % period;
    let h = (wx * 374761393 + wy * 668265263 + seedInt * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function tileableFbm(u, v, basePeriod, octaves, seedInt) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += tileableValueNoise(u * p, v * p, p, seedInt + o * 97) * amp;
    norm += amp;
    p *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

export function generateSeamlessTexture({
  style = "stone",
  size = 128,
  seed = 1337,
  includeNormalMap = true
} = {}) {
  const st = TEXTURE_STYLES.includes(style) ? style : "stone";
  const sz = clamp(Math.round(Number(size) || 128), 32, 512);
  const seedInt = hashSeed(seed);
  const rgba = Buffer.alloc(sz * sz * 4);
  const heights = new Float32Array(sz * sz);

  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const n1 = tileableFbm(u, v, 8, 4, seedInt);
      const n2 = tileableFbm(u, v, 16, 3, seedInt + 503);
      let r = 128, g = 128, b = 128, h = n1;

      if (st === "stone") {
        h = n1 * 0.7 + n2 * 0.3;
        const c = Math.round(70 + h * 115);
        r = c; g = c + 4; b = c + 8;
      } else if (st === "brick") {
        const rows = 8, cols = 4;
        const ry = v * rows;
        const rowIdx = Math.floor(ry);
        const rx = (u * cols + (rowIdx % 2 === 0 ? 0 : 0.5)) % cols;
        const fx = rx - Math.floor(rx);
        const fy = ry - rowIdx;
        const mortar = fx < 0.06 || fy < 0.11;
        h = mortar ? 0.15 : 0.65 + n2 * 0.35;
        if (mortar) { r = 64; g = 62; b = 58; }
        else { r = Math.round(135 + n1 * 55); g = Math.round(58 + n2 * 30); b = Math.round(45 + n2 * 22); }
      } else if (st === "wood") {
        const ring = Math.sin((u * 10 + n1 * 2.4) * Math.PI * 2) * 0.5 + 0.5;
        const grain = tileableFbm(u, v * 0.25, 16, 3, seedInt + 11);
        h = ring * 0.6 + grain * 0.4;
        r = Math.round(88 + h * 78); g = Math.round(54 + h * 50); b = Math.round(30 + h * 26);
      } else if (st === "grass") {
        h = n1 * 0.55 + n2 * 0.45;
        r = Math.round(28 + h * 55); g = Math.round(92 + h * 105); b = Math.round(32 + h * 40);
      } else if (st === "water") {
        const wave = Math.sin((u * 6 + v * 4 + n1 * 2.5) * Math.PI * 2) * 0.5 + 0.5;
        h = wave * 0.55 + n2 * 0.45;
        r = Math.round(16 + h * 50); g = Math.round(78 + h * 98); b = Math.round(140 + h * 100);
      } else if (st === "metal") {
        const brushed = tileableFbm(u, v * 0.15, 16, 3, seedInt);
        h = brushed * 0.7 + n2 * 0.3;
        const c = Math.round(95 + h * 110);
        r = c; g = c + 6; b = c + 14;
      } else if (st === "checker") {
        const on = (Math.floor(u * 8) + Math.floor(v * 8)) % 2 === 0;
        h = on ? 0.8 : 0.3;
        r = on ? 220 : 28; g = on ? 235 : 44; b = on ? 228 : 36;
      } else if (st === "dungeon_floor") {
        const tileX = (u * 4) % 1;
        const tileY = (v * 4) % 1;
        const crack = tileX < 0.04 || tileY < 0.04;
        h = crack ? 0.1 : 0.5 + n1 * 0.4 + n2 * 0.1;
        const c = crack ? 24 : Math.round(58 + h * 74);
        r = c; g = c + 5; b = c + 4;
      } else if (st === "circuit") {
        const gx = (u * 8) % 1;
        const gy = (v * 8) % 1;
        const trace = (gx > 0.44 && gx < 0.56) || (gy > 0.44 && gy < 0.56 && n1 > 0.48);
        h = trace ? 0.9 : 0.2 + n2 * 0.1;
        if (trace) { r = 46; g = 210; b = 148; }
        else { r = 10; g = 28; b = 22; }
      } else if (st === "lava") {
        const hot = Math.pow(n1, 1.8);
        h = hot;
        r = Math.round(55 + hot * 200); g = Math.round(15 + Math.pow(hot, 2) * 195); b = Math.round(10 + Math.pow(hot, 4) * 90);
      }

      const idx = y * sz + x;
      heights[idx] = h;
      rgba[idx * 4] = clamp(r, 0, 255);
      rgba[idx * 4 + 1] = clamp(g, 0, 255);
      rgba[idx * 4 + 2] = clamp(b, 0, 255);
      rgba[idx * 4 + 3] = 255;
    }
  }

  let normalPng = null;
  if (includeNormalMap) {
    const nRgba = Buffer.alloc(sz * sz * 4);
    const strength = 2.6;
    const hAt = (x, y) => heights[(((y % sz) + sz) % sz) * sz + (((x % sz) + sz) % sz)];
    for (let y = 0; y < sz; y++) {
      for (let x = 0; x < sz; x++) {
        const dx = (hAt(x + 1, y) - hAt(x - 1, y)) * strength;
        const dy = (hAt(x, y + 1) - hAt(x, y - 1)) * strength;
        let nx = -dx, ny = -dy, nz = 1.0;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        const o = (y * sz + x) * 4;
        nRgba[o] = Math.round((nx * 0.5 + 0.5) * 255);
        nRgba[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        nRgba[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        nRgba[o + 3] = 255;
      }
    }
    normalPng = encodeRgbaPng(sz, sz, nRgba);
  }

  return {
    style: st,
    size: sz,
    seed: seedInt,
    albedoPng: encodeRgbaPng(sz, sz, rgba),
    normalPng
  };
}

// --- 4. Solvable 2D Dungeon / Cave / Biome Map Generator (BFS Verified) ---
function bfsShortestPath(grid, width, height, start, goal, isWalkable) {
  const dist = new Int32Array(width * height).fill(-1);
  const qx = [start.x];
  const qy = [start.y];
  dist[start.y * width + start.x] = 0;
  let head = 0;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (head < qx.length) {
    const x = qx[head], y = qy[head];
    head += 1;
    if (x === goal.x && y === goal.y) return dist[y * width + x];
    const d = dist[y * width + x] + 1;
    for (const [dx, dy] of dirs) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const idx = ny * width + nx;
      if (dist[idx] !== -1 || !isWalkable(grid[ny][nx])) continue;
      dist[idx] = d;
      qx.push(nx);
      qy.push(ny);
    }
  }
  return -1;
}

export function generateProceduralMap({
  mode = "dungeon",
  width = 30,
  height = 18,
  seed = 1337,
  roomCount = 6
} = {}) {
  const m = ["dungeon", "cave", "overworld"].includes(mode) ? mode : "dungeon";
  const w = clamp(Math.round(Number(width) || 30), 12, 80);
  const h = clamp(Math.round(Number(height) || 18), 10, 60);
  const seedInt = hashSeed(seed);
  const rng = createRng(`${m}:${w}:${h}:${seedInt}`);

  // Tile codes: 0=wall/water, 1=floor/grass, 2=sand/corridor, 3=forest/prop, 4=mountain/pillar
  const grid = Array.from({ length: h }, () => new Array(w).fill(0));
  const rooms = [];
  let start = { x: 2, y: 2 };
  let exit = { x: w - 3, y: h - 3 };
  const treasures = [];

  if (m === "dungeon") {
    const targetRooms = clamp(Math.round(Number(roomCount) || 6), 3, 14);
    for (let attempt = 0; attempt < targetRooms * 12 && rooms.length < targetRooms; attempt++) {
      const rw = 3 + Math.floor(rng() * 5);
      const rh = 3 + Math.floor(rng() * 4);
      const rx = 1 + Math.floor(rng() * Math.max(1, w - rw - 2));
      const ry = 1 + Math.floor(rng() * Math.max(1, h - rh - 2));
      const overlap = rooms.some((r) => rx <= r.x + r.w && rx + rw >= r.x && ry <= r.y + r.h && ry + rh >= r.y);
      if (overlap) continue;
      const room = { x: rx, y: ry, w: rw, h: rh, cx: Math.floor(rx + rw / 2), cy: Math.floor(ry + rh / 2) };
      rooms.push(room);
      for (let y = ry; y < ry + rh; y++) {
        for (let x = rx; x < rx + rw; x++) grid[y][x] = 1;
      }
    }
    if (rooms.length < 2) {
      rooms.length = 0;
      const r1 = { x: 2, y: 2, w: 4, h: 4, cx: 4, cy: 4 };
      const r2 = { x: w - 6, y: h - 6, w: 4, h: 4, cx: w - 4, cy: h - 4 };
      rooms.push(r1, r2);
      for (const r of rooms) {
        for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) grid[y][x] = 1;
      }
    }
    // Connect rooms with L-corridors in sequence -> guaranteed connected graph
    for (let i = 1; i < rooms.length; i++) {
      const a = rooms[i - 1], b = rooms[i];
      let x = a.cx, y = a.cy;
      while (x !== b.cx) {
        if (grid[y][x] === 0) grid[y][x] = 2;
        x += x < b.cx ? 1 : -1;
      }
      while (y !== b.cy) {
        if (grid[y][x] === 0) grid[y][x] = 2;
        y += y < b.cy ? 1 : -1;
      }
    }
    start = { x: rooms[0].cx, y: rooms[0].cy };
    exit = { x: rooms[rooms.length - 1].cx, y: rooms[rooms.length - 1].cy };
    for (let i = 1; i < rooms.length - 1; i++) {
      treasures.push({ x: rooms[i].cx, y: rooms[i].cy });
    }
  } else if (m === "cave") {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        grid[y][x] = rng() > 0.42 ? 1 : 0;
      }
    }
    // 3 cellular automata smoothing passes
    for (let pass = 0; pass < 3; pass++) {
      const next = grid.map((r) => [...r]);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          let walls = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (grid[y + dy][x + dx] === 0) walls += 1;
            }
          }
          next[y][x] = walls >= 5 ? 0 : 1;
        }
      }
      for (let y = 0; y < h; y++) grid[y] = next[y];
    }
    // Carve guaranteed safe start, exit, and center tunnel if disconnected
    start = { x: 2, y: Math.floor(h / 2) };
    exit = { x: w - 3, y: Math.floor(h / 2) };
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        grid[clamp(start.y + dy, 1, h - 2)][clamp(start.x + dx, 1, w - 2)] = 1;
        grid[clamp(exit.y + dy, 1, h - 2)][clamp(exit.x + dx, 1, w - 2)] = 1;
      }
    }
    if (bfsShortestPath(grid, w, h, start, exit, (t) => t > 0) < 0) {
      for (let x = start.x; x <= exit.x; x++) grid[start.y][x] = 1;
    }
    treasures.push({ x: Math.floor(w / 2), y: start.y });
  } else {
    // Overworld biome map using periodic FBM
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const elev = tileableFbm(x / w, y / h, 4, 3, seedInt);
        if (elev < 0.34) grid[y][x] = 0; // water
        else if (elev < 0.44) grid[y][x] = 2; // sand
        else if (elev < 0.68) grid[y][x] = 1; // grass
        else if (elev < 0.82) grid[y][x] = 3; // forest
        else grid[y][x] = 4; // mountain
      }
    }
    start = { x: 2, y: Math.floor(h / 2) };
    exit = { x: w - 3, y: Math.floor(h / 2) };
    grid[start.y][start.x] = 1;
    grid[exit.y][exit.x] = 1;
    if (bfsShortestPath(grid, w, h, start, exit, (t) => t >= 1 && t <= 3) < 0) {
      for (let x = start.x; x <= exit.x; x++) {
        if (grid[start.y][x] === 0 || grid[start.y][x] === 4) grid[start.y][x] = 2;
      }
    }
    treasures.push({ x: Math.floor(w / 2), y: Math.floor(h / 2) });
  }

  const isWalkable = m === "overworld" ? (t) => t >= 1 && t <= 3 : (t) => t > 0;
  const shortestPathLength = bfsShortestPath(grid, w, h, start, exit, isWalkable);

  // Render crisp preview PNG (12px per tile)
  const tilePx = 12;
  const imgW = w * tilePx;
  const imgH = h * tilePx;
  const rgba = Buffer.alloc(imgW * imgH * 4);
  const tileColors = m === "overworld"
    ? { 0: [24, 92, 158], 1: [42, 146, 78], 2: [212, 186, 118], 3: [22, 92, 52], 4: [120, 126, 134] }
    : { 0: [12, 19, 16], 1: [38, 66, 54], 2: [52, 92, 74], 3: [24, 108, 72], 4: [96, 110, 104] };

  for (let ty = 0; ty < h; ty++) {
    for (let tx = 0; tx < w; tx++) {
      let col = tileColors[grid[ty][tx]] || [40, 40, 40];
      if (tx === start.x && ty === start.y) col = [52, 211, 153];
      else if (tx === exit.x && ty === exit.y) col = [251, 113, 133];
      else if (treasures.some((t) => t.x === tx && t.y === ty)) col = [245, 158, 11];
      for (let py = 0; py < tilePx; py++) {
        for (let px = 0; px < tilePx; px++) {
          const o = ((ty * tilePx + py) * imgW + (tx * tilePx + px)) * 4;
          rgba[o] = col[0];
          rgba[o + 1] = col[1];
          rgba[o + 2] = col[2];
          rgba[o + 3] = 255;
        }
      }
    }
  }

  return {
    mode: m,
    width: w,
    height: h,
    seed: seedInt,
    solvable: shortestPathLength > 0,
    shortestPathLength,
    start,
    exit,
    treasures,
    rooms,
    grid,
    previewPng: encodeRgbaPng(imgW, imgH, rgba)
  };
}

function buildPlayableSceneFromMap(mapData, title) {
  const tileSize = 32;
  const entities = [];

  // Merge horizontal solid runs so entity count stays lean and fast for 2D AABB physics
  let wallIdx = 0;
  for (let y = 0; y < mapData.height; y++) {
    let x = 0;
    while (x < mapData.width) {
      const isSolid = mapData.mode === "overworld"
        ? (mapData.grid[y][x] === 0 || mapData.grid[y][x] === 4)
        : mapData.grid[y][x] === 0;
      if (!isSolid) { x += 1; continue; }
      const startX = x;
      while (x < mapData.width && (mapData.mode === "overworld" ? (mapData.grid[y][x] === 0 || mapData.grid[y][x] === 4) : mapData.grid[y][x] === 0)) {
        x += 1;
      }
      entities.push({
        id: `wall_${++wallIdx}`,
        name: `Wall ${wallIdx}`,
        active: true,
        transform: { x: startX * tileSize, y: y * tileSize, w: (x - startX) * tileSize, h: tileSize, rotation: 0, scaleX: 1, scaleY: 1, z: 1 },
        sprite: { kind: "rect", color: mapData.mode === "overworld" ? "#1e3a5f" : "#1e3a2c", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      });
    }
  }

  for (let i = 0; i < mapData.treasures.length; i++) {
    const tr = mapData.treasures[i];
    entities.push({
      id: `loot_${i + 1}`,
      name: `Loot ${i + 1}`,
      active: true,
      transform: { x: tr.x * tileSize + 6, y: tr.y * tileSize + 6, w: 20, h: 20, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
      sprite: { kind: "rect", color: "#f59e0b", shadow: true },
      physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
      collider: { type: "aabb", solid: false, trigger: true, tag: "coin" }
    });
  }

  entities.push({
    id: "goal_exit",
    name: "Exit Portal",
    active: true,
    transform: { x: mapData.exit.x * tileSize + 4, y: mapData.exit.y * tileSize + 4, w: 24, h: 24, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
    sprite: { kind: "rect", color: "#fb7185", shadow: true },
    physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
    collider: { type: "aabb", solid: false, trigger: true, tag: "goal" }
  });

  entities.push({
    id: "player",
    name: "Player",
    active: true,
    transform: { x: mapData.start.x * tileSize + 4, y: mapData.start.y * tileSize + 4, w: 24, h: 24, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
    sprite: { kind: "rect", color: "#34d399", shadow: true },
    physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 0.8, isStatic: false, grounded: false },
    collider: { type: "aabb", solid: true, trigger: false, tag: "player" },
    script: {
      code: [
        "exports.onUpdate = (dt, api) => {",
        "  const ax = api.input.axes.x;",
        "  const ay = api.input.axes.y;",
        "  const len = Math.hypot(ax, ay) || 1;",
        '  const speed = api.input.isDown("action") ? 280 : 190;',
        "  if (ax !== 0 || ay !== 0) {",
        "    api.entity.physics.vx = (ax / len) * speed;",
        "    api.entity.physics.vy = (ay / len) * speed;",
        "  }",
        "};",
        "",
        "exports.onCollide = (other, api) => {",
        '  if (other.collider?.tag === "coin") {',
        "    api.world.destroy(other.id);",
        '    api.audio.play("coin");',
        "    api.scene.setScore(api.scene.score + 10);",
        '  } else if (other.collider?.tag === "goal") {',
        "    api.scene.win();",
        "  }",
        "};"
      ].join("\n")
    }
  });

  const worldW = mapData.width * tileSize;
  const worldH = mapData.height * tileSize;
  return {
    version: 1,
    name: title,
    mode25d: false,
    gravityY: 0,
    bgColor: mapData.mode === "overworld" ? "#264d36" : "#0b1410",
    camera: {
      targetId: "player",
      x: 0,
      y: 0,
      zoom: 1,
      bounds: { minX: 0, minY: 0, maxX: worldW, maxY: worldH }
    },
    assets: [],
    entities
  };
}

export function registerProcgenActions(registry, { projectsDir, workspace, session, importedAssets }) {
  const artifactsDir = path.join(path.resolve(projectsDir), "_workspace", "artifacts");

  registry.register({
    name: "proc_catalog",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List all built-in zero-dependency JS procedural generators (sprites, WAV SFX, seamless textures, solvable 2D maps) and their archetypes/presets/palettes.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      spriteArchetypes: Object.keys(SPRITE_ARCHETYPES),
      spritePalettes: Object.keys(SPRITE_PALETTES),
      sfxPresets: Object.keys(SFX_PRESETS),
      textureStyles: [...TEXTURE_STYLES],
      mapModes: ["dungeon", "cave", "overworld"]
    })
  });

  registry.register({
    name: "proc_sprite",
    roles: ["builder", "admin"],
    description: "Procedurally generate a crisp seeded transparent pixel art sprite PNG (plus optional multi-frame idle/walk sprite sheet) and import it into Studio Assets.",
    inputSchema: {
      type: "object",
      properties: {
        archetype: { type: "string", enum: Object.keys(SPRITE_ARCHETYPES) },
        palette: { type: "string", enum: Object.keys(SPRITE_PALETTES) },
        seed: { type: ["number", "string"] },
        scale: { type: "number" },
        frames: { type: "number" },
        name: { type: "string" },
        importToAssets: { type: "boolean" }
      }
    },
    handler: (params = {}) => {
      const built = generatePixelSprite(params);
      const stem = sanitizeProjectId(params.name || `${built.archetype}_${built.palette}_${built.seed.toString(36).slice(-4)}`);
      fs.mkdirSync(artifactsDir, { recursive: true });
      const heroFile = `${stem}.png`;
      const heroPath = path.join(artifactsDir, heroFile);
      fs.writeFileSync(heroPath, built.heroPng);
      workspace?.registerArtifact?.({ name: heroFile, kind: "sprite_png", path: heroPath, bytes: built.heroPng.length });

      let sheetFile = null;
      let sheetPath = null;
      if (built.sheetPng) {
        sheetFile = `${stem}_sheet.png`;
        sheetPath = path.join(artifactsDir, sheetFile);
        fs.writeFileSync(sheetPath, built.sheetPng);
        workspace?.registerArtifact?.({ name: sheetFile, kind: "spritesheet_png", path: sheetPath, bytes: built.sheetPng.length });
      }

      let importedAsset = null;
      if (params.importToAssets !== false && session?.world) {
        importedAsset = importAssetFromPayload(
          { name: heroFile, kind: "image", src: `data:image/png;base64,${built.heroPng.toString("base64")}` },
          { importedAssets }
        );
        session.world.addAsset(importedAsset);
        session.broadcast?.("asset_imported", { asset: importedAsset, version: session.world.version || 1 });
      }

      return {
        ok: true,
        archetype: built.archetype,
        palette: built.palette,
        seed: built.seed,
        frameWidth: built.frameWidth,
        frameHeight: built.frameHeight,
        frameCount: built.frameCount,
        heroFile,
        heroPath,
        sheetFile,
        sheetPath,
        asset: importedAsset ? { id: importedAsset.id, name: importedAsset.name, kind: importedAsset.kind } : null
      };
    }
  });

  registry.register({
    name: "proc_sfx",
    roles: ["builder", "admin"],
    description: "Procedurally synthesize a real 16-bit PCM .wav game sound effect (jump, coin, laser, explosion, hit, powerup, footstep, magic, door, ui_click) and import it into Studio Audio Assets.",
    inputSchema: {
      type: "object",
      properties: {
        preset: { type: "string", enum: Object.keys(SFX_PRESETS) },
        seed: { type: ["number", "string"] },
        wave: { type: "string", enum: ["sine", "square", "saw", "triangle", "noise"] },
        freq: { type: "number" },
        slide: { type: "number" },
        duration: { type: "number" },
        name: { type: "string" },
        importToAssets: { type: "boolean" }
      }
    },
    handler: (params = {}) => {
      const built = generateProceduralSfx(params);
      const stem = sanitizeProjectId(params.name || `sfx_${built.preset}_${built.seed.toString(36).slice(-4)}`);
      fs.mkdirSync(artifactsDir, { recursive: true });
      const filename = `${stem}.wav`;
      const outPath = path.join(artifactsDir, filename);
      fs.writeFileSync(outPath, built.wavBuffer);
      workspace?.registerArtifact?.({ name: filename, kind: "audio_wav", path: outPath, bytes: built.wavBuffer.length });

      let importedAsset = null;
      if (params.importToAssets !== false && session?.world) {
        importedAsset = importAssetFromPayload(
          { name: filename, kind: "audio", src: `data:audio/wav;base64,${built.wavBuffer.toString("base64")}` },
          { importedAssets }
        );
        session.world.addAsset(importedAsset);
        session.audio?.syncAssets?.(session.world.assets);
        session.broadcast?.("asset_imported", { asset: importedAsset, version: session.world.version || 1 });
      }

      return {
        ok: true,
        preset: built.preset,
        seed: built.seed,
        durationSec: built.durationSec,
        sampleRate: built.sampleRate,
        filename,
        path: outPath,
        bytes: built.wavBuffer.length,
        asset: importedAsset ? { id: importedAsset.id, name: importedAsset.name, kind: importedAsset.kind } : null
      };
    }
  });

  registry.register({
    name: "proc_texture",
    roles: ["builder", "admin"],
    description: "Procedurally generate a seamless tileable PNG texture (stone, brick, wood, grass, water, metal, checker, dungeon_floor, circuit, lava) plus optional Sobel tangent-space normal map.",
    inputSchema: {
      type: "object",
      properties: {
        style: { type: "string", enum: [...TEXTURE_STYLES] },
        size: { type: "number" },
        seed: { type: ["number", "string"] },
        includeNormalMap: { type: "boolean" },
        name: { type: "string" },
        importToAssets: { type: "boolean" }
      }
    },
    handler: (params = {}) => {
      const built = generateSeamlessTexture(params);
      const stem = sanitizeProjectId(params.name || `tex_${built.style}_${built.seed.toString(36).slice(-4)}`);
      fs.mkdirSync(artifactsDir, { recursive: true });
      const albedoFile = `${stem}.png`;
      const albedoPath = path.join(artifactsDir, albedoFile);
      fs.writeFileSync(albedoPath, built.albedoPng);
      workspace?.registerArtifact?.({ name: albedoFile, kind: "texture_png", path: albedoPath, bytes: built.albedoPng.length });

      let normalFile = null;
      let normalPath = null;
      if (built.normalPng) {
        normalFile = `${stem}_normal.png`;
        normalPath = path.join(artifactsDir, normalFile);
        fs.writeFileSync(normalPath, built.normalPng);
        workspace?.registerArtifact?.({ name: normalFile, kind: "normal_png", path: normalPath, bytes: built.normalPng.length });
      }

      let importedAsset = null;
      if (params.importToAssets !== false && session?.world) {
        importedAsset = importAssetFromPayload(
          { name: albedoFile, kind: "image", src: `data:image/png;base64,${built.albedoPng.toString("base64")}` },
          { importedAssets }
        );
        session.world.addAsset(importedAsset);
        session.broadcast?.("asset_imported", { asset: importedAsset, version: session.world.version || 1 });
      }

      return {
        ok: true,
        style: built.style,
        size: built.size,
        seed: built.seed,
        albedoFile,
        albedoPath,
        normalFile,
        normalPath,
        asset: importedAsset ? { id: importedAsset.id, name: importedAsset.name, kind: importedAsset.kind } : null
      };
    }
  });

  registry.register({
    name: "proc_map",
    roles: ["builder", "admin"],
    description: "Procedurally generate a BFS-verified solvable 2D dungeon, cellular cave, or FBM biome overworld map (PNG preview + JSON grid) and optionally spawn it directly as a playable Studio scene.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["dungeon", "cave", "overworld"] },
        width: { type: "number" },
        height: { type: "number" },
        seed: { type: ["number", "string"] },
        roomCount: { type: "number" },
        name: { type: "string" },
        applyToScene: { type: "boolean" }
      }
    },
    handler: (params = {}) => {
      const built = generateProceduralMap(params);
      const stem = sanitizeProjectId(params.name || `map_${built.mode}_${built.seed.toString(36).slice(-4)}`);
      fs.mkdirSync(artifactsDir, { recursive: true });

      const pngFile = `${stem}.png`;
      const pngPath = path.join(artifactsDir, pngFile);
      fs.writeFileSync(pngPath, built.previewPng);
      workspace?.registerArtifact?.({ name: pngFile, kind: "map_png", path: pngPath, bytes: built.previewPng.length });

      const jsonFile = `${stem}.json`;
      const jsonPath = path.join(artifactsDir, jsonFile);
      const { previewPng: _drop, ...jsonPayload } = built;
      fs.writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2), "utf8");
      workspace?.registerArtifact?.({ name: jsonFile, kind: "map_json", path: jsonPath, bytes: fs.statSync(jsonPath).size });

      let appliedSceneEntities = 0;
      if (params.applyToScene && session?.world) {
        const playable = buildPlayableSceneFromMap(built, `Procedural ${built.mode} (${built.seed})`);
        playable.assets = session.world.assets || [];
        session.world.loadScene(playable);
        session.notifyMutated?.("proc_map_applied");
        session.broadcast?.("scene_changed", { scene: session.world.toJSON(), source: "proc_map" });
        appliedSceneEntities = session.world.entities.length;
      }

      return {
        ok: true,
        mode: built.mode,
        width: built.width,
        height: built.height,
        seed: built.seed,
        solvable: built.solvable,
        shortestPathLength: built.shortestPathLength,
        roomCount: built.rooms.length,
        treasureCount: built.treasures.length,
        pngFile,
        pngPath,
        jsonFile,
        jsonPath,
        appliedToScene: Boolean(params.applyToScene),
        appliedSceneEntities
      };
    }
  });
}
