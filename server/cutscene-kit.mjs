import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { isValidProjectId, sanitizeProjectId } from "./storage.mjs";

export const CUTSCENE_STYLES = {
  cut_paper: {
    id: "cut_paper",
    name: "Cut Paper",
    description: "Warm layered paper silhouettes, soft drop shadows, and bold graphic shapes.",
    bg: "#f5efe6",
    ink: "#1f2937",
    accent: "#e11d48",
    secondary: "#f59e0b"
  },
  crosshatch: {
    id: "crosshatch",
    name: "Crosshatch Ink",
    description: "Sketchy ink lines that boil on 2s, diagonal hatching, warm paper and navy.",
    bg: "#f7f3e8",
    ink: "#172554",
    accent: "#dc2626",
    secondary: "#3b82f6"
  },
  riso: {
    id: "riso",
    name: "Riso Print",
    description: "Three-ink risograph halftone dots with subtle screen misregistration.",
    bg: "#fbf7ef",
    ink: "#1d4ed8",
    accent: "#ec4899",
    secondary: "#facc15"
  },
  sketchbook: {
    id: "sketchbook",
    name: "Sketchbook",
    description: "Graphite pencil strokes and one bright marker accent on cream notebook stock.",
    bg: "#faf6ee",
    ink: "#334155",
    accent: "#0ea5e9",
    secondary: "#94a3b8"
  },
  math: {
    id: "math",
    name: "Math Explainer",
    description: "Crisp dark stage, coordinate axes, smooth eased geometry, and color-coded callouts.",
    bg: "#0b1020",
    ink: "#e2e8f0",
    accent: "#38bdf8",
    secondary: "#a78bfa"
  },
  pixel: {
    id: "pixel",
    name: "Pixel Era",
    description: "Low-resolution pixel art stage scaled nearest-neighbor with crisp retro contrast.",
    bg: "#111827",
    ink: "#f8fafc",
    accent: "#4ade80",
    secondary: "#f472b6"
  },
  isometric: {
    id: "isometric",
    name: "Isometric Line Art",
    description: "Constant-hairline isometric slabs, bright faces, and crisp dark accents.",
    bg: "#f8fafc",
    ink: "#0f172a",
    accent: "#2563eb",
    secondary: "#cbd5e1"
  }
};

export const CUTSCENE_FORMATS = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 720, height: 1280 },
  "1:1": { width: 960, height: 960 },
  "4:5": { width: 864, height: 1080 }
};

function extractHexColors(text) {
  if (typeof text !== "string" || !text) return [];
  const matches = text.match(/#[0-9a-fA-F]{6}\b/g) || [];
  return [...new Set(matches)];
}

export function buildCutsceneHtml(spec) {
  const safeJson = JSON.stringify(spec).replace(/<\/script/gi, "<\\/script");
  const titleEsc = String(spec.title || "GameCraft Cutscene").replace(/[<>&"]/g, (c) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;"
  }[c]));

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${titleEsc}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; background: #090b10; display: flex; align-items: center; justify-content: center; overflow: hidden; font-family: system-ui, -apple-system, sans-serif; }
    #wrap { position: relative; max-width: 100vw; max-height: 100vh; display: flex; flex-direction: column; align-items: center; gap: 8px; }
    canvas { max-width: 100vw; max-height: calc(100vh - 44px); width: auto; height: auto; border-radius: 6px; box-shadow: 0 12px 40px rgba(0,0,0,0.5); cursor: pointer; }
    #bar { display: flex; gap: 10px; align-items: center; color: #cbd5e1; font-size: 12px; }
    button { background: #1e293b; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; }
  </style>
</head>
<body>
  <div id="wrap">
    <canvas id="stage" width="${spec.width}" height="${spec.height}"></canvas>
    <div id="bar">
      <button id="btn-toggle" type="button">Pause</button>
      <button id="btn-restart" type="button">Restart</button>
      <span id="time-label">0.00s / ${spec.duration.toFixed(2)}s</span>
    </div>
  </div>
  <script>
  (() => {
    const SPEC = ${safeJson};
    const canvas = document.getElementById("stage");
    const ctx = canvas.getContext("2d");
    const timeLabel = document.getElementById("time-label");
    const btnToggle = document.getElementById("btn-toggle");
    const btnRestart = document.getElementById("btn-restart");
    if (SPEC.style.id === "pixel") {
      canvas.style.imageRendering = "pixelated";
    }

    function mulberry32(seed) {
      let a = seed >>> 0;
      return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    function easeOutCubic(x) {
      const c = Math.max(0, Math.min(1, x));
      return 1 - Math.pow(1 - c, 3);
    }

    function findBeat(t) {
      let acc = 0;
      for (let i = 0; i < SPEC.beats.length; i++) {
        const b = SPEC.beats[i];
        if (t <= acc + b.duration || i === SPEC.beats.length - 1) {
          return { beat: b, index: i, localT: Math.max(0, t - acc), progress: Math.min(1, Math.max(0, (t - acc) / Math.max(0.01, b.duration))) };
        }
        acc += b.duration;
      }
      return { beat: SPEC.beats[0], index: 0, localT: 0, progress: 0 };
    }

    function drawStyleBackdrop(t, rand) {
      const { width: W, height: H, style } = SPEC;
      ctx.fillStyle = style.bg;
      ctx.fillRect(0, 0, W, H);

      if (style.id === "math") {
        ctx.strokeStyle = "rgba(148,163,184,0.14)";
        ctx.lineWidth = 1;
        const step = 48;
        for (let x = 0; x <= W; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
        for (let y = 0; y <= H; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      } else if (style.id === "crosshatch" || style.id === "sketchbook") {
        ctx.strokeStyle = "rgba(30,41,59,0.08)";
        ctx.lineWidth = 1;
        for (let i = -H; i < W + H; i += 24) {
          ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i - H * 0.4, H); ctx.stroke();
        }
      } else if (style.id === "riso") {
        ctx.fillStyle = style.secondary;
        ctx.globalAlpha = 0.2;
        for (let y = 24; y < H; y += 36) {
          for (let x = 24; x < W; x += 36) {
            ctx.beginPath(); ctx.arc(x + ((y % 72) ? 8 : 0), y, 4, 0, Math.PI * 2); ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      } else if (style.id === "cut_paper") {
        ctx.save();
        ctx.fillStyle = style.secondary;
        ctx.globalAlpha = 0.18;
        ctx.beginPath();
        ctx.moveTo(0, H * 0.72);
        for (let x = 0; x <= W; x += 64) {
          ctx.lineTo(x, H * 0.72 + Math.sin(x * 0.01 + SPEC.seed) * 22 + (rand() - 0.5) * 6);
        }
        ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
    }

    function drawBeatHero(beat, progress, boilStep, rand) {
      const { width: W, height: H, style } = SPEC;
      const cx = W * 0.5;
      const cy = H * 0.44;
      const e = easeOutCubic(Math.min(1, progress * 2.2));
      const radius = Math.min(W, H) * 0.16 * (0.4 + 0.6 * e);
      const jitter = (style.id === "crosshatch" || style.id === "sketchbook") ? (Math.sin(boilStep * 1.7) * 2.2) : 0;
      const accent = beat.accent || style.accent;

      ctx.save();
      ctx.translate(cx + jitter, cy - (1 - e) * 32);

      if (style.id === "cut_paper") {
        ctx.shadowColor = "rgba(15,23,42,0.22)";
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 10;
      }

      if (style.id === "isometric") {
        const s = radius;
        const h = s * 0.55;
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = style.ink;
        // Top diamond
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(s, -h); ctx.lineTo(0, 0); ctx.lineTo(-s, -h); ctx.closePath();
        ctx.fill(); ctx.stroke();
        // Left face
        ctx.fillStyle = style.secondary;
        ctx.beginPath();
        ctx.moveTo(-s, -h); ctx.lineTo(0, 0); ctx.lineTo(0, s * 0.85); ctx.lineTo(-s, s * 0.3); ctx.closePath();
        ctx.fill(); ctx.stroke();
        // Right face
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(s, -h); ctx.lineTo(0, 0); ctx.lineTo(0, s * 0.85); ctx.lineTo(s, s * 0.3); ctx.closePath();
        ctx.fill(); ctx.stroke();
      } else if (style.id === "pixel") {
        const px = Math.max(8, Math.round(radius / 5));
        for (let gy = -4; gy <= 4; gy++) {
          for (let gx = -4; gx <= 4; gx++) {
            if (Math.abs(gx) + Math.abs(gy) <= 5) {
              ctx.fillStyle = (gx + gy) % 2 === 0 ? accent : style.secondary;
              ctx.fillRect(Math.round(gx * px), Math.round(gy * px), px - 1, px - 1);
            }
          }
        }
      } else {
        if (style.id === "riso") {
          ctx.fillStyle = style.secondary;
          ctx.globalAlpha = 0.7;
          ctx.beginPath(); ctx.arc(8, 6, radius, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = accent;
        ctx.strokeStyle = style.ink;
        ctx.lineWidth = 3;
        const shape = beat.shape || "circle";
        if (shape === "diamond") {
          ctx.beginPath();
          ctx.moveTo(0, -radius); ctx.lineTo(radius, 0); ctx.lineTo(0, radius); ctx.lineTo(-radius, 0);
          ctx.closePath(); ctx.fill(); ctx.stroke();
        } else if (shape === "rect") {
          ctx.fillRect(-radius, -radius * 0.75, radius * 2, radius * 1.5);
          ctx.strokeRect(-radius, -radius * 0.75, radius * 2, radius * 1.5);
        } else {
          ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }

      // Draw optional scene entity silhouettes orbiting gently
      if (Array.isArray(SPEC.entities) && SPEC.entities.length > 0) {
        const count = Math.min(8, SPEC.entities.length);
        for (let i = 0; i < count; i++) {
          const ent = SPEC.entities[i];
          const ang = (i / count) * Math.PI * 2 + progress * Math.PI * 0.6;
          const ox = Math.cos(ang) * (radius * 1.65);
          const oy = Math.sin(ang) * (radius * 0.95);
          ctx.fillStyle = ent.color || style.secondary;
          ctx.fillRect(ox - 10, oy - 10, 20, 20);
        }
      }
      ctx.restore();
    }

    function renderFrame(t) {
      const clampedT = Math.max(0, Math.min(SPEC.duration, t));
      const boilStep = Math.floor(clampedT * 12);
      const rand = mulberry32(SPEC.seed + boilStep * 31);
      const { beat, index, progress } = findBeat(clampedT);
      const { width: W, height: H, style } = SPEC;

      drawStyleBackdrop(clampedT, rand);
      drawBeatHero(beat, progress, boilStep, rand);

      // Typography band
      const eText = easeOutCubic(Math.min(1, progress * 2.5));
      ctx.save();
      ctx.globalAlpha = eText;
      ctx.fillStyle = style.ink;
      ctx.textAlign = "center";
      ctx.font = "700 " + Math.round(Math.min(W, H) * 0.062) + "px " + (style.id === "pixel" ? "monospace" : "system-ui, sans-serif");
      ctx.fillText(beat.title || SPEC.title, W * 0.5, H * 0.76);
      if (beat.subtitle) {
        ctx.font = "500 " + Math.round(Math.min(W, H) * 0.032) + "px " + (style.id === "pixel" ? "monospace" : "system-ui, sans-serif");
        ctx.globalAlpha = eText * 0.8;
        ctx.fillText(beat.subtitle, W * 0.5, H * 0.83);
      }
      ctx.restore();

      // Beat progress bar
      ctx.fillStyle = style.accent;
      ctx.fillRect(0, H - 6, W * (clampedT / Math.max(0.01, SPEC.duration)), 6);

      timeLabel.textContent = clampedT.toFixed(2) + "s / " + SPEC.duration.toFixed(2) + "s (beat " + (index + 1) + "/" + SPEC.beats.length + ")";
    }

    const params = new URLSearchParams(window.location.search);
    const frozenParam = params.get("t");
    let playing = frozenParam === null;
    let currentT = frozenParam !== null ? Number(frozenParam) || 0 : 0;
    let lastTs = performance.now();

    window.__GAMECRAFT_CUTSCENE__ = {
      renderAt: (sec) => { playing = false; currentT = Number(sec) || 0; renderFrame(currentT); },
      spec: SPEC
    };

    function tick(now) {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      if (playing) {
        currentT += dt;
        if (currentT > SPEC.duration) currentT = 0;
      }
      renderFrame(currentT);
      btnToggle.textContent = playing ? "Pause" : "Play";
      requestAnimationFrame(tick);
    }

    btnToggle.addEventListener("click", () => { playing = !playing; });
    canvas.addEventListener("click", () => { playing = !playing; });
    btnRestart.addEventListener("click", () => { currentT = 0; playing = true; });

    renderFrame(currentT);
    if (frozenParam === null) {
      requestAnimationFrame(tick);
    } else {
      btnToggle.textContent = "Play";
    }
  })();
  </script>
</body>
</html>`;
}

export function listCutscenes(cutscenesDir) {
  if (!cutscenesDir || !fs.existsSync(cutscenesDir)) return [];
  const entries = fs.readdirSync(cutscenesDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".html"))
    .map((e) => {
      const id = e.name.slice(0, -5);
      return { id, previewUrl: `/api/cutscenes/${id}` };
    });
}

export function getCutsceneHtml(cutscenesDir, id) {
  if (!isValidProjectId(id)) return null;
  const filePath = path.join(cutscenesDir, `${id}.html`);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, "utf8");
}

export function registerCutsceneActions(registry, { cutscenesDir }) {
  registry.register({
    name: "cutscene_styles",
    description: "List the 7 procedural canvas cutscene styles (cut_paper, crosshatch, riso, sketchbook, math, pixel, isometric) and supported aspect ratios.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      styles: Object.values(CUTSCENE_STYLES),
      formats: Object.keys(CUTSCENE_FORMATS)
    })
  });

  registry.register({
    name: "cutscene_build",
    description: "Build a deterministic, single-file procedural HTML5 canvas cutscene/trailer with ?t=seconds frame freeze support and optional DESIGN.md palette & live scene entities.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        style: { type: "string", enum: Object.keys(CUTSCENE_STYLES) },
        format: { type: "string", enum: Object.keys(CUTSCENE_FORMATS) },
        seed: { type: "number" },
        useDesignPalette: { type: "boolean" },
        includeSceneEntities: { type: "boolean" },
        beats: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              subtitle: { type: "string" },
              duration: { type: "number" },
              shape: { type: "string", enum: ["circle", "rect", "diamond"] },
              accent: { type: "string" }
            }
          }
        }
      }
    },
    handler: (params, { session }) => {
      const styleKey = CUTSCENE_STYLES[params.style] ? params.style : "cut_paper";
      const style = { ...CUTSCENE_STYLES[styleKey] };
      if (params.useDesignPalette && session?.designMd) {
        const hexes = extractHexColors(session.designMd);
        if (hexes[0]) style.accent = hexes[0];
        if (hexes[1]) style.secondary = hexes[1];
      }

      const formatKey = CUTSCENE_FORMATS[params.format] ? params.format : "16:9";
      const dims = CUTSCENE_FORMATS[formatKey];
      const title = String(params.title || session?.world?.scene?.name || "GameCraft Cutscene").trim().slice(0, 80);
      const id = isValidProjectId(params.id)
        ? params.id
        : sanitizeProjectId(title || `cutscene_${Date.now()}`);

      const rawBeats = Array.isArray(params.beats) && params.beats.length > 0
        ? params.beats
        : [
            { title, subtitle: "Built in GameCraft Studio", duration: 2.5, shape: "circle" },
            { title: "Play Now", subtitle: `${session?.world?.entities?.length || 0} live entities`, duration: 2.5, shape: "diamond" }
          ];

      const beats = rawBeats.slice(0, 24).map((b, i) => ({
        title: String(b?.title || `Beat ${i + 1}`).slice(0, 80),
        subtitle: String(b?.subtitle || "").slice(0, 120),
        duration: Math.max(0.5, Math.min(30, Number(b?.duration) || 2.5)),
        shape: ["circle", "rect", "diamond"].includes(b?.shape) ? b.shape : "circle",
        accent: typeof b?.accent === "string" && b.accent.trim() ? b.accent.trim() : null
      }));

      const duration = beats.reduce((sum, b) => sum + b.duration, 0);
      const includeEntities = params.includeSceneEntities !== false;
      const entities = includeEntities && session?.world?.entities
        ? session.world.entities.slice(0, 12).map((e) => ({
            id: e.id,
            name: e.name,
            color: e.sprite?.color || style.secondary
          }))
        : [];

      const spec = {
        id,
        title,
        style,
        format: formatKey,
        width: dims.width,
        height: dims.height,
        seed: Number.isFinite(Number(params.seed)) ? Math.floor(Number(params.seed)) : 42,
        duration,
        beats,
        entities
      };

      const html = buildCutsceneHtml(spec);
      fs.mkdirSync(cutscenesDir, { recursive: true });
      const filePath = path.join(cutscenesDir, `${id}.html`);
      fs.writeFileSync(filePath, html, "utf8");

      return {
        id,
        title,
        style: styleKey,
        format: formatKey,
        duration,
        beatsCount: beats.length,
        previewUrl: `/api/cutscenes/${id}`,
        freezeUrl: `/api/cutscenes/${id}?t=0.5`,
        bytes: Buffer.byteLength(html, "utf8"),
        html
      };
    }
  });

  registry.register({
    name: "cutscene_list",
    description: "List built procedural cutscenes and their preview URLs.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      cutscenes: listCutscenes(cutscenesDir)
    })
  });
}
