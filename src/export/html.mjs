import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeScene } from "../engine/serialize.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, "../engine");

const ENGINE_FILES = [
  "serialize.mjs",
  "world.mjs",
  "physics.mjs",
  "input.mjs",
  "audio.mjs",
  "scripts.mjs",
  "renderer.mjs",
  "loop.mjs"
];

function stripModuleBoilerplate(source) {
  return source
    .replace(/^\s*import\s+[\s\S]*?from\s+["']\.\/[^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(class|function|const|let|var|async)\b)/gm, "");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildStandaloneHtml(sceneInput) {
  const scene = normalizeScene(sceneInput);
  const title = escapeHtml(scene.name || "GameCraft Game");
  const engineBundle = ENGINE_FILES.map((file) => {
    const raw = fs.readFileSync(path.join(ENGINE_DIR, file), "utf8");
    return `// --- ${file} ---\n${stripModuleBoilerplate(raw)}`;
  }).join("\n\n");

  const safeSceneJson = JSON.stringify(scene).replace(/<\/script>/gi, "<\\/script>");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
  <title>${title}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100dvh;
      overflow: hidden; background: #0f1117; color: #f8fafc;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      touch-action: none; user-select: none; -webkit-user-select: none;
    }
    .stage { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; }
    .hud {
      position: absolute; top: 8px; left: 8px; right: 8px; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      pointer-events: none;
    }
    .hud-pill {
      pointer-events: auto; background: rgba(15, 17, 23, 0.78);
      border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 999px;
      padding: 6px 14px; font-size: 14px; font-weight: 600; backdrop-filter: blur(6px);
      display: flex; align-items: center; gap: 10px;
    }
    .btn {
      min-height: 40px; min-width: 44px; padding: 6px 14px; border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.45); background: rgba(30, 41, 59, 0.9);
      color: #f8fafc; font-weight: 600; font-size: 13px; cursor: pointer;
    }
    .btn:active { transform: scale(0.96); }
    canvas { width: 100%; height: 100%; display: block; flex: 1; }
    .touch-controls {
      position: absolute; inset: 0; pointer-events: none; z-index: 15;
      display: flex; align-items: flex-end; justify-content: space-between;
      padding: 16px; padding-bottom: max(16px, env(safe-area-inset-bottom));
    }
    .dpad {
      pointer-events: auto; display: grid;
      grid-template-columns: 48px 48px 48px; grid-template-rows: 48px 48px 48px; gap: 4px;
    }
    .pad-btn, .act-btn {
      background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(248, 250, 252, 0.28);
      color: #f8fafc; border-radius: 12px; font-size: 18px; font-weight: 700;
      display: flex; align-items: center; justify-content: center;
      min-width: 48px; min-height: 48px; backdrop-filter: blur(4px);
    }
    .pad-btn.active, .act-btn.active { background: rgba(56, 189, 248, 0.55); border-color: #38bdf8; }
    .actions { pointer-events: auto; display: flex; gap: 12px; align-items: flex-end; }
    .act-btn { width: 60px; height: 60px; border-radius: 999px; font-size: 16px; }
    .win-banner {
      position: absolute; inset: 0; z-index: 20; display: none;
      align-items: center; justify-content: center; background: rgba(15, 17, 23, 0.72);
    }
    .win-banner.visible { display: flex; }
    .win-card {
      background: #1e293b; border: 1px solid #38bdf8; border-radius: 16px;
      padding: 24px 28px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.5);
    }
    .win-card h2 { margin: 0 0 8px; font-size: 24px; }
    .win-card p { margin: 0 0 16px; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="stage">
    <div class="hud">
      <div class="hud-pill">
        <span id="hud-title">${title}</span>
        <span id="hud-score">Score: 0</span>
      </div>
      <div class="hud-pill">
        <button id="btn-restart" class="btn" type="button">Restart</button>
      </div>
    </div>
    <canvas id="game-canvas" width="960" height="540"></canvas>
    <div class="touch-controls" id="touch-controls">
      <div class="dpad">
        <div></div>
        <button class="pad-btn" data-key="up" type="button" aria-label="Up">▲</button>
        <div></div>
        <button class="pad-btn" data-key="left" type="button" aria-label="Left">◀</button>
        <div></div>
        <button class="pad-btn" data-key="right" type="button" aria-label="Right">▶</button>
        <div></div>
        <button class="pad-btn" data-key="down" type="button" aria-label="Down">▼</button>
        <div></div>
      </div>
      <div class="actions">
        <button class="act-btn" data-key="action" type="button">B</button>
        <button class="act-btn" data-key="jump" type="button">A</button>
      </div>
    </div>
    <div class="win-banner" id="win-banner">
      <div class="win-card">
        <h2>You Win!</h2>
        <p id="win-score">Score: 0</p>
        <button id="btn-play-again" class="btn" type="button">Play Again</button>
      </div>
    </div>
  </div>
  <script type="module">
${engineBundle}

const SCENE_DATA = ${safeSceneJson};
const canvas = document.getElementById("game-canvas");
const ctx = canvas.getContext("2d");
const scoreEl = document.getElementById("hud-score");
const winBanner = document.getElementById("win-banner");
const winScore = document.getElementById("win-score");

const world = new World(SCENE_DATA);
const input = new InputManager();
const audio = new AudioSystem();
const renderer = new Renderer();
const scripts = new ScriptRunner({
  onLog: (entry) => {
    if (entry.level === "error") console.error(entry.message);
  }
});

const loop = new GameLoop({
  world,
  input,
  audio,
  scripts,
  renderer,
  onScoreChange: (score) => {
    scoreEl.textContent = "Score: " + score;
  },
  onWin: () => {
    winScore.textContent = "Score: " + world.score;
    winBanner.classList.add("visible");
  }
});

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(320, Math.floor(rect.width));
  canvas.height = Math.max(240, Math.floor(rect.height));
}
window.addEventListener("resize", resizeCanvas);
resizeCanvas();

input.attachWindow(window);

function bindTouchButtons() {
  const buttons = document.querySelectorAll("[data-key]");
  for (const btn of buttons) {
    const key = btn.getAttribute("data-key");
    const down = (e) => {
      e.preventDefault();
      audio.unlock();
      input.setVirtualInput(key, true);
      btn.classList.add("active");
    };
    const up = (e) => {
      e.preventDefault();
      input.setVirtualInput(key, false);
      btn.classList.remove("active");
    };
    btn.addEventListener("pointerdown", down);
    btn.addEventListener("pointerup", up);
    btn.addEventListener("pointercancel", up);
    btn.addEventListener("pointerleave", up);
  }
}
bindTouchButtons();

function restartGame() {
  winBanner.classList.remove("visible");
  scoreEl.textContent = "Score: 0";
  loop.reset();
  loop.play();
}

document.getElementById("btn-restart").addEventListener("click", () => {
  audio.unlock();
  restartGame();
});
document.getElementById("btn-play-again").addEventListener("click", () => {
  audio.unlock();
  restartGame();
});

loop.play();
loop.startRenderLoop(() => ({
  ctx,
  width: canvas.width,
  height: canvas.height,
  selectedId: null
}));
  </script>
</body>
</html>`;
}
