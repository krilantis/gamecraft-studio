/**
 * GameCraft Studio — Studio Recorder, Headless CDP Timelapse & 3D->2D Photoshoot Engine.
 *
 * Captures build sessions & multi-angle 3D->2D photoshoots into protected
 * `<projectsDir>/.recordings/<sessionId>/`:
 *   - frames/0001.png, 0002.png, ... (from browser stage/3D turntable or headless Chrome CDP)
 *   - timeline.json                  (structured command, QA verdict & frame timeline)
 *   - captions.srt                   (SubRip subtitles ready for FilmCraft/EffectCraft/YouTube)
 *   - optional timelapse.mp4 / .webm (via host ffmpeg if installed; clean command hint if absent)
 *
 * Zero npm dependencies; pure Node.js v22 ESM.
 */
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { detectBrowserBin } from "./cdp-browser.mjs";
import { closeServer, connectToPage, launchChrome, removeProfile, stopChrome } from "./cdp-transport.mjs";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_FRAMES_PER_SESSION = 600;

export function detectFfmpegBin(explicit = undefined) {
  if (explicit === false) return null;
  const configured = String(explicit || process.env.GAMECRAFT_FFMPEG_BIN || "").trim();
  if (configured) return fs.existsSync(configured) ? configured : null;
  const probe = spawnSync("which", ["ffmpeg"], { encoding: "utf8", timeout: 2000 });
  if (probe.status === 0) {
    const p = String(probe.stdout || "").trim().split(/\r?\n/)[0];
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function formatSrtTime(ms) {
  const clamped = Math.max(0, Math.floor(Number(ms) || 0));
  const hours = Math.floor(clamped / 3600000);
  const mins = Math.floor((clamped % 3600000) / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

export function buildSrtFromBeats(beats = [], defaultBeatMs = 2000) {
  const lines = [];
  let idx = 1;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    const startMs = Math.max(0, Number(b.offsetMs) || i * defaultBeatMs);
    const nextStart = beats[i + 1] ? Number(beats[i + 1].offsetMs) : null;
    const endMs = nextStart !== null && nextStart > startMs + 400
      ? Math.min(nextStart - 50, startMs + 4000)
      : startMs + defaultBeatMs;
    const text = String(b.caption || b.label || b.action || "Studio step").replace(/\r?\n+/g, " ").trim().slice(0, 180);
    if (!text) continue;
    lines.push(`${idx}`, `${formatSrtTime(startMs)} --> ${formatSrtTime(endMs)}`, text, "");
    idx += 1;
  }
  return lines.join("\n");
}

function slugify(str) {
  return String(str || "recording")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "recording";
}

function atomicWrite(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

/**
 * Capture a single PNG screenshot of a local directory (index.html) via headless Chrome raw CDP.
 */
async function captureWebDirPng({ webDir, width = 1280, height = 720, chromeBin = undefined } = {}) {
  const bin = detectBrowserBin(chromeBin);
  if (!bin) {
    throw new CommandError(503, "Headless Chromium/Chrome not found for server-side CDP screenshot capture");
  }
  const base = path.resolve(webDir);
  const idx = path.join(base, "index.html");
  if (!fs.existsSync(idx)) {
    throw new CommandError(404, "Web workspace index.html not found for CDP screenshot");
  }

  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json; charset=utf-8"
  };

  const srv = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      let rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) rel += "index.html";
      const resolved = path.resolve(base, rel);
      if (resolved !== base && !resolved.startsWith(base + path.sep)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        res.writeHead(rel === "favicon.ico" ? 204 : 404);
        res.end();
        return;
      }
      const data = fs.readFileSync(resolved);
      res.writeHead(200, { "Content-Type": MIME[path.extname(resolved).toLowerCase()] || "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const targetUrl = `http://127.0.0.1:${srv.address().port}/index.html`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-rec-cdp-"));
  let chromeProc = null;
  let cdp = null;
  try {
    const launched = await launchChrome(bin, { profileDir });
    chromeProc = launched.proc;
    cdp = await connectToPage(launched.debugPort);

    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 500 });
    await cdp.navigate(targetUrl);
    await cdp.send("Runtime.evaluate", {
      expression: "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      awaitPromise: true
    });
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    if (!shot?.data) throw new Error("CDP screenshot returned empty data");
    return Buffer.from(shot.data, "base64");
  } finally {
    try { await cdp?.close(); } catch { /* Best-effort browser cleanup. */ }
    await stopChrome(chromeProc);
    await closeServer(srv);
    removeProfile(profileDir);
  }
}

export class StudioRecorder {
  constructor({
    projectsDir,
    registry = null,
    qaSuite = null,
    workspace = null,
    session = null,
    chromeBin = undefined,
    ffmpegBin = undefined
  } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.registry = registry;
    this.qaSuite = qaSuite;
    this.workspace = workspace;
    this.session = session;
    this.chromeBin = chromeBin;
    this.ffmpegBin = ffmpegBin;

    // Protected hidden directory (inaccessible via /api/projects or web worker routes)
    this.recordingsDir = path.join(this.projectsDir, ".recordings");
    this.active = null;
    this._unsubReg = null;
    this._unsubQa = null;

    if (this.registry && typeof this.registry.addObserver === "function") {
      this._unsubReg = this.registry.addObserver((ev) => this._onCommand(ev));
    }
    if (this.qaSuite && typeof this.qaSuite.addReceiptObserver === "function") {
      this._unsubQa = this.qaSuite.addReceiptObserver((receipt) => this._onReceipt(receipt));
    }
  }

  close() {
    this._unsubReg?.();
    this._unsubQa?.();
  }

  _onCommand(ev) {
    if (!this.active || !this.active.autoCaptureBeats) return;
    if (String(ev.action || "").startsWith("recorder_")) return;
    const offsetMs = Date.now() - this.active.startedEpochMs;
    this.active.beats.push({
      kind: "command",
      offsetMs,
      ts: ev.ts || new Date().toISOString(),
      action: ev.action,
      role: ev.role,
      ok: Boolean(ev.ok),
      caption: `[${ev.role}] ${ev.action} -> ${ev.ok ? "OK" : `ERR: ${ev.error || "failed"}`}`
    });
  }

  _onReceipt(receipt) {
    if (!this.active || !this.active.autoCaptureBeats) return;
    const offsetMs = Date.now() - this.active.startedEpochMs;
    this.active.beats.push({
      kind: "qa_verdict",
      offsetMs,
      ts: receipt.checked_at || new Date().toISOString(),
      gate_id: receipt.gate_id,
      verdict: receipt.verdict,
      receipt_id: receipt.receipt_id,
      caption: `QA GATE [${receipt.gate_id}]: ${receipt.verdict} — ${receipt.summary || ""}`.trim()
    });
  }

  listSessions() {
    if (!fs.existsSync(this.recordingsDir)) return [];
    const dirs = fs.readdirSync(this.recordingsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    const out = [];
    for (const id of dirs.slice(0, 50)) {
      const tlPath = path.join(this.recordingsDir, id, "timeline.json");
      if (!fs.existsSync(tlPath)) continue;
      try {
        const tl = JSON.parse(fs.readFileSync(tlPath, "utf8"));
        out.push({
          id: tl.id || id,
          title: tl.title || id,
          aspect: tl.aspect || "16:9",
          frameCount: (tl.frames || []).length,
          beatCount: (tl.beats || []).length,
          completedAt: tl.completedAt || null,
          videoFile: tl.videoFile || null
        });
      } catch {
        // skip corrupt timeline
      }
    }
    return out;
  }

  getStatus() {
    const chrome = detectBrowserBin(this.chromeBin);
    const ffmpeg = detectFfmpegBin(this.ffmpegBin);
    return {
      recording: Boolean(this.active),
      activeSession: this.active
        ? {
            id: this.active.id,
            title: this.active.title,
            aspect: this.active.aspect,
            fps: this.active.fps,
            frameCount: this.active.frames.length,
            beatCount: this.active.beats.length,
            startedAt: this.active.startedAt
          }
        : null,
      chromeAvailable: Boolean(chrome),
      ffmpegAvailable: Boolean(ffmpeg),
      sessions: this.listSessions()
    };
  }

  startSession({
    title = "Studio Timelapse",
    aspect = "16:9",
    fps = 2,
    autoCaptureBeats = true
  } = {}) {
    if (this.active) {
      throw new CommandError(409, `Recorder session "${this.active.id}" is already active; stop it first.`);
    }
    const cleanAspect = ["16:9", "9:16", "1:1"].includes(aspect) ? aspect : "16:9";
    const dims = cleanAspect === "9:16"
      ? { width: 720, height: 1280 }
      : cleanAspect === "1:1"
        ? { width: 960, height: 960 }
        : { width: 1280, height: 720 };
    const id = `rec_${slugify(title)}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const dir = path.join(this.recordingsDir, id);
    const framesDir = path.join(dir, "frames");
    fs.mkdirSync(framesDir, { recursive: true });

    this.active = {
      id,
      title: String(title || "Studio Timelapse").slice(0, 80),
      aspect: cleanAspect,
      width: dims.width,
      height: dims.height,
      fps: Math.max(1, Math.min(30, Number(fps) || 2)),
      autoCaptureBeats: Boolean(autoCaptureBeats),
      dir,
      framesDir,
      startedAt: new Date().toISOString(),
      startedEpochMs: Date.now(),
      frames: [],
      beats: []
    };
    this.session?.broadcast?.("recorder_updated", this.getStatus());
    return {
      ok: true,
      recording: true,
      id,
      title: this.active.title,
      aspect: cleanAspect,
      width: dims.width,
      height: dims.height,
      fps: this.active.fps
    };
  }

  async captureFrame({
    source = "dataUrl",
    imageDataUrl = "",
    label = "",
    caption = ""
  } = {}) {
    if (!this.active) {
      throw new CommandError(400, "No active recorder session; call recorder_start first.");
    }
    if (this.active.frames.length >= MAX_FRAMES_PER_SESSION) {
      throw new CommandError(413, `Recording session reached max frame limit (${MAX_FRAMES_PER_SESSION}).`);
    }

    let pngBuf;
    if (source === "web_cdp") {
      if (!this.workspace?.webAppDir) {
        throw new CommandError(400, "Web workspace directory unavailable for web_cdp screenshot.");
      }
      pngBuf = await captureWebDirPng({
        webDir: this.workspace.webAppDir,
        width: this.active.width,
        height: this.active.height,
        chromeBin: this.chromeBin
      });
    } else {
      const raw = String(imageDataUrl || "").trim();
      if (!raw.startsWith("data:image/png;base64,")) {
        throw new CommandError(400, "imageDataUrl must be a base64 data:image/png;base64,... string");
      }
      const b64 = raw.slice("data:image/png;base64,".length);
      if (Math.ceil((b64.length * 3) / 4) > MAX_FRAME_BYTES) {
        throw new CommandError(413, `PNG frame exceeds maximum size (${MAX_FRAME_BYTES} bytes)`);
      }
      pngBuf = Buffer.from(b64, "base64");
      if (pngBuf.length > MAX_FRAME_BYTES) {
        throw new CommandError(413, `PNG frame exceeds maximum size (${MAX_FRAME_BYTES} bytes)`);
      }
    }

    if (pngBuf.length < 24 || !pngBuf.subarray(0, 8).equals(PNG_SIG)) {
      throw new CommandError(400, "Invalid PNG signature in captured frame");
    }

    const index = this.active.frames.length + 1;
    const filename = `${String(index).padStart(4, "0")}.png`;
    const fullPath = path.join(this.active.framesDir, filename);
    fs.writeFileSync(fullPath, pngBuf);

    const offsetMs = Date.now() - this.active.startedEpochMs;
    const frameRec = {
      index,
      file: `frames/${filename}`,
      bytes: pngBuf.length,
      width: pngBuf.readUInt32BE(16),
      height: pngBuf.readUInt32BE(20),
      offsetMs,
      label: String(label || `frame_${index}`).slice(0, 80),
      ts: new Date().toISOString()
    };
    this.active.frames.push(frameRec);
    if (caption || label) {
      this.active.beats.push({
        kind: "frame",
        frameIndex: index,
        offsetMs,
        ts: frameRec.ts,
        label: frameRec.label,
        caption: String(caption || label).slice(0, 180)
      });
    }

    return {
      ok: true,
      sessionId: this.active.id,
      frame: frameRec,
      frameCount: this.active.frames.length
    };
  }

  async stopSession({ render = false, format = "mp4" } = {}) {
    if (!this.active) {
      return { ok: true, recording: false, session: null };
    }
    const rec = this.active;
    this.active = null;

    const captionsText = buildSrtFromBeats(rec.beats, Math.round(1000 / Math.max(0.5, rec.fps)) + 1200);
    const captionsPath = path.join(rec.dir, "captions.srt");
    atomicWrite(captionsPath, captionsText);

    const ext = format === "webm" ? "webm" : "mp4";
    const outVideoPath = path.join(rec.dir, `timelapse.${ext}`);
    const suggestedFfmpegCommand = `ffmpeg -y -framerate ${rec.fps} -i "${path.join(rec.framesDir, "%04d.png")}" -vf "scale=${rec.width}:${rec.height}:force_original_aspect_ratio=decrease,pad=${rec.width}:${rec.height}:(ow-iw)/2:(oh-ih)/2:color=#070b09" -pix_fmt yuv420p "${outVideoPath}"`;

    let rendered = false;
    let videoFile = null;
    let renderError = null;
    const ffmpeg = detectFfmpegBin(this.ffmpegBin);

    if (render && rec.frames.length > 0 && ffmpeg) {
      try {
        const ffArgs = [
          "-y",
          "-framerate", String(rec.fps),
          "-i", path.join(rec.framesDir, "%04d.png"),
          "-vf", `scale=${rec.width}:${rec.height}:force_original_aspect_ratio=decrease,pad=${rec.width}:${rec.height}:(ow-iw)/2:(oh-ih)/2:color=#070b09`,
          "-pix_fmt", "yuv420p",
          outVideoPath
        ];
        const run = await new Promise((resolve, reject) => {
          const proc = spawn(ffmpeg, ffArgs, { stdio: ["ignore", "pipe", "pipe"] });
          let stderr = "";
          const timer = setTimeout(() => {
            try { proc.kill("SIGKILL"); } catch { /* ignore */ }
            reject(new Error("ffmpeg render timed out"));
          }, 60000);
          proc.stderr.setEncoding("utf8");
          proc.stderr.on("data", (c) => { if (stderr.length < 16384) stderr += c; });
          proc.on("error", (e) => { clearTimeout(timer); reject(e); });
          proc.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, stderr });
          });
        });
        if (run.code === 0 && fs.existsSync(outVideoPath)) {
          rendered = true;
          videoFile = path.basename(outVideoPath);
        } else {
          renderError = `ffmpeg exited ${run.code}: ${run.stderr.slice(-240)}`;
        }
      } catch (err) {
        renderError = err.message;
      }
    }

    const timeline = {
      schema_version: 1,
      id: rec.id,
      title: rec.title,
      aspect: rec.aspect,
      width: rec.width,
      height: rec.height,
      fps: rec.fps,
      startedAt: rec.startedAt,
      completedAt: new Date().toISOString(),
      frameCount: rec.frames.length,
      beatCount: rec.beats.length,
      frames: rec.frames,
      beats: rec.beats,
      captionsFile: "captions.srt",
      rendered,
      videoFile,
      ffmpegAvailable: Boolean(ffmpeg),
      suggestedFfmpegCommand,
      renderError
    };
    const timelinePath = path.join(rec.dir, "timeline.json");
    atomicWrite(timelinePath, JSON.stringify(timeline, null, 2));

    this.session?.broadcast?.("recorder_updated", this.getStatus());
    return {
      ok: true,
      recording: false,
      dir: rec.dir,
      timelinePath,
      captionsPath,
      rendered,
      videoFile,
      ffmpegAvailable: Boolean(ffmpeg),
      suggestedFfmpegCommand,
      renderError,
      session: timeline
    };
  }
}

export function registerRecorderActions(registry, recorder) {
  if (!recorder) return;

  registry.register({
    name: "recorder_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect Studio Recorder & Timelapse status, active session, Chrome CDP / ffmpeg availability, and saved recordings.",
    inputSchema: { type: "object", properties: {} },
    handler: () => recorder.getStatus()
  });

  registry.register({
    name: "recorder_start",
    roles: ["builder", "admin"],
    description: "Start a Studio Timelapse or 3D->2D Photoshoot recording session capturing frames, command beats, and QA verdicts into protected .recordings/.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        aspect: { type: "string", enum: ["16:9", "9:16", "1:1"] },
        fps: { type: "number" },
        autoCaptureBeats: { type: "boolean" }
      }
    },
    handler: (params = {}) => recorder.startSession(params)
  });

  registry.register({
    name: "recorder_capture",
    roles: ["builder", "admin"],
    description: "Capture a verified PNG frame into the active recording session (either from a base64 data:image/png;base64,... canvas/3D photoshoot or via headless Chrome CDP web_cdp).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["dataUrl", "web_cdp"] },
        imageDataUrl: { type: "string" },
        label: { type: "string" },
        caption: { type: "string" }
      }
    },
    handler: (params = {}) => recorder.captureFrame(params)
  });

  registry.register({
    name: "recorder_stop",
    roles: ["builder", "admin"],
    description: "Finalize the active recording session, write timeline.json + SubRip captions.srt (ready for FilmCraft/EffectCraft/YouTube), and optionally mux video via ffmpeg if installed.",
    inputSchema: {
      type: "object",
      properties: {
        render: { type: "boolean" },
        format: { type: "string", enum: ["mp4", "webm"] }
      }
    },
    handler: (params = {}) => recorder.stopSession(params)
  });
}
