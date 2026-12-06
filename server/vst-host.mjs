/**
 * GameCraft Studio — headless VST3 host (vst_list / vst_scan / vst_render).
 *
 * Rendering happens on the box through a Python sidecar
 * (sidecars/vst-host/vst_host.py) that uses Spotify's Pedalboard to load a
 * VST3 instrument or effect with no GUI. The phone only ever receives the
 * finished WAV, which is imported into Studio Audio Assets exactly like
 * proc_sfx output.
 *
 * Safety:
 *  - Plugins are chosen by bundle id from ONE admin-controlled plugins folder;
 *    paths, "..", slashes and symlink escapes are refused.
 *  - Input .mid / .wav files must live inside the project artifacts folder
 *    (or --assets-dir); everything is realpath-checked.
 *  - Missing Python venv / Pedalboard / plugin => 503 "NOT_RUN: ..." (never a fake render).
 *  - One render at a time; hard timeout; the sidecar gets a minimal env with
 *    HOME pointed at a local folder and no DISPLAY.
 *  - sidecars/vst-host/plugin-catalog.json describes known plugins (licence,
 *    ship_ok, status). A catalog entry with status "held" (e.g. OB-Xd while its
 *    licence conflict is open) is refused with 403 even if the bundle exists.
 *    Plugin binaries are never in the repo; install_plugins.py fetches them.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload, sanitizeProjectId } from "./storage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
export const VST_SIDECAR_SCRIPT = path.join(ROOT_DIR, "sidecars", "vst-host", "vst_host.py");
export const DEFAULT_VST_SIDECAR_DIR = path.resolve(ROOT_DIR, "..", "vst-sidecar");
export const VST_PRESETS = Object.freeze(["init", "bass", "pad", "lead", "pluck"]);
export const VST_SAMPLE_RATES = Object.freeze([22050, 44100, 48000]);
export const VST_CHANNEL_MODES = Object.freeze(["auto", "per_channel", "downmix"]);
export const VST_CLIP_GUARD_MODES = Object.freeze(["normalize", "warn", "fail"]);
export const VST_CATALOG_PATH = path.join(ROOT_DIR, "sidecars", "vst-host", "plugin-catalog.json");
const MAX_PLUGIN_NAME = 120;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9 _.+()-]{0,79}$/;
const MAX_MIDI_BYTES = 1024 * 1024;
const MAX_INPUT_WAV_BYTES = 64 * 1024 * 1024;
const MAX_IMPORT_BYTES = 12 * 1024 * 1024;

function isInside(child, root) {
  const rel = path.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function loadVstCatalog(file = VST_CATALOG_PATH) {
  try {
    const cat = JSON.parse(fs.readFileSync(file, "utf8"));
    const byBundle = new Map();
    for (const p of cat.plugins || []) {
      byBundle.set(String(p.bundle || `${p.id}.vst3`).toLowerCase(), p);
    }
    return { catalog: cat, byBundle };
  } catch {
    return { catalog: null, byBundle: new Map() };
  }
}

function catalogSummary(entry) {
  if (!entry) return null;
  return {
    name: entry.name,
    version: entry.version,
    kind: entry.kind,
    channels: entry.channels,
    status: entry.status,
    licence: entry.licence,
    ship_ok: entry.ship_ok,
    redistributable: entry.redistributable,
    multi_plugin: Boolean(entry.multi_plugin),
    default_plugin_name: entry.default_plugin_name || null
  };
}

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

export function resolveVstConfig(options = {}) {
  const sidecarDir = options.vstSidecarDir || process.env.GAMECRAFT_VST_SIDECAR_DIR || DEFAULT_VST_SIDECAR_DIR;
  const pythonBin = options.vstPython || process.env.GAMECRAFT_VST_PYTHON || path.join(sidecarDir, "venv", "bin", "python");
  const pluginsDir = options.vstPluginsDir || process.env.GAMECRAFT_VST_PLUGINS_DIR || path.join(sidecarDir, "plugins");
  const homeDir = options.vstHomeDir || path.join(sidecarDir, "home");
  return {
    sidecarDir: path.resolve(sidecarDir),
    pythonBin: path.resolve(pythonBin),
    pluginsDir: path.resolve(pluginsDir),
    homeDir: path.resolve(homeDir),
    script: options.vstScript || VST_SIDECAR_SCRIPT,
    catalogPath: options.vstCatalogPath || VST_CATALOG_PATH,
    timeoutMs: Math.max(5000, Number(options.vstTimeoutMs ?? 180000))
  };
}

export class VstHost {
  constructor({ config, artifactsDir, assetsDir = null }) {
    this.config = config;
    this.artifactsDir = path.resolve(artifactsDir);
    this.assetsDir = assetsDir ? path.resolve(assetsDir) : null;
    this.lastScan = null;
    this._queue = Promise.resolve();
    const { catalog, byBundle } = loadVstCatalog(config.catalogPath || VST_CATALOG_PATH);
    this.catalog = catalog;
    this.catalogByBundle = byBundle;
  }

  catalogEntry(bundle) {
    return this.catalogByBundle.get(String(bundle).toLowerCase()) || null;
  }

  catalogList() {
    const installed = new Set(this.listBundles().map((b) => b.bundle.toLowerCase()));
    return (this.catalog?.plugins || []).map((p) => ({
      id: p.id,
      ...catalogSummary(p),
      installed: installed.has(String(p.bundle).toLowerCase())
    }));
  }

  sidecarStatus() {
    const pythonOk = fs.existsSync(this.config.pythonBin);
    const scriptOk = fs.existsSync(this.config.script);
    const pluginsOk = fs.existsSync(this.config.pluginsDir) && fs.statSync(this.config.pluginsDir).isDirectory();
    return { pythonOk, scriptOk, pluginsOk, ready: pythonOk && scriptOk };
  }

  listBundles() {
    const { pluginsOk } = this.sidecarStatus();
    if (!pluginsOk) return [];
    return fs.readdirSync(this.config.pluginsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.endsWith(".vst3"))
      .map((d) => ({ id: d.name.slice(0, -5), bundle: d.name, catalog: catalogSummary(this.catalogEntry(d.name)) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  resolvePlugin(id) {
    if (typeof id !== "string" || !id.trim()) {
      throw new CommandError(400, "Provide plugin (a bundle id from vst_list, e.g. \"Surge XT\")");
    }
    const raw = id.trim();
    if (raw.includes("/") || raw.includes("\\") || raw.includes("..") || raw.includes("\0") || path.isAbsolute(raw)) {
      throw new CommandError(400, "Refused: plugin must be a bundle id from vst_list, not a path (path traversal refused)");
    }
    const bundle = raw.endsWith(".vst3") ? raw : `${raw}.vst3`;
    if (!PLUGIN_ID_RE.test(bundle)) {
      throw new CommandError(400, "Refused: plugin id has invalid characters");
    }
    const entry = this.catalogEntry(bundle);
    if (entry && entry.status === "held") {
      throw new CommandError(403, `HELD: plugin "${entry.id}" is disabled in the plugin catalog (${entry.held_reason || "licence not cleared"})`);
    }
    const status = this.sidecarStatus();
    if (!status.pluginsOk) {
      throw new CommandError(503, `NOT_RUN: VST plugins folder is missing (${this.config.pluginsDir}); install a VST3 there first`);
    }
    const candidate = path.join(this.config.pluginsDir, bundle);
    if (!fs.existsSync(candidate)) {
      throw new CommandError(503, `NOT_RUN: plugin "${raw}" is not installed in the VST plugins folder (have: ${this.listBundles().map((b) => b.id).join(", ") || "none"})`);
    }
    const realRoot = realOrNull(this.config.pluginsDir);
    const realPlugin = realOrNull(candidate);
    if (!realRoot || !realPlugin || !isInside(realPlugin, realRoot)) {
      throw new CommandError(400, "Refused: plugin bundle resolves outside the plugins folder (symlink escape refused)");
    }
    if (!fs.statSync(realPlugin).isDirectory()) {
      throw new CommandError(400, "Refused: plugin is not a .vst3 bundle folder");
    }
    return { id: bundle.slice(0, -5), path: realPlugin, catalog: entry };
  }

  resolveProjectFile(rel, { exts, maxBytes, label }) {
    if (typeof rel !== "string" || !rel.trim()) {
      throw new CommandError(400, `Provide ${label} as a path relative to the project artifacts folder`);
    }
    const raw = rel.trim();
    if (raw.includes("\0") || path.isAbsolute(raw)) {
      throw new CommandError(400, `Refused: ${label} must be relative to the project artifacts folder (absolute path refused)`);
    }
    const ext = path.extname(raw).toLowerCase();
    if (!exts.includes(ext)) {
      throw new CommandError(400, `Refused: ${label} must be a ${exts.join("/")} file`);
    }
    const roots = [this.artifactsDir, this.assetsDir].filter(Boolean);
    for (const root of roots) {
      const resolved = path.resolve(root, raw);
      if (!isInside(resolved, root)) {
        throw new CommandError(400, `Refused: ${label} escapes the project folder (path traversal refused)`);
      }
      if (!fs.existsSync(resolved)) continue;
      const realRoot = realOrNull(root);
      const realFile = realOrNull(resolved);
      if (!realRoot || !realFile || !isInside(realFile, realRoot)) {
        throw new CommandError(400, `Refused: ${label} resolves outside the project folder (symlink escape refused)`);
      }
      const st = fs.statSync(realFile);
      if (!st.isFile()) throw new CommandError(400, `Refused: ${label} is not a file`);
      if (st.size > maxBytes) throw new CommandError(413, `${label} is larger than ${maxBytes} bytes`);
      return realFile;
    }
    throw new CommandError(404, `${label} "${raw}" not found in the project artifacts folder`);
  }

  _runSidecar(request) {
    const status = this.sidecarStatus();
    if (!status.ready) {
      const why = !status.pythonOk
        ? `Python venv not found at ${this.config.pythonBin}`
        : `sidecar script missing at ${this.config.script}`;
      return Promise.reject(new CommandError(503, `NOT_RUN: VST sidecar not installed (${why}). Create the venv with pedalboard, numpy and mido.`));
    }
    const job = () => new Promise((resolve, reject) => {
      fs.mkdirSync(this.config.homeDir, { recursive: true });
      const env = {
        PATH: process.env.PATH || "/usr/bin:/bin",
        HOME: this.config.homeDir,
        LANG: "C.UTF-8",
        PYTHONDONTWRITEBYTECODE: "1"
      };
      const proc = spawn(this.config.pythonBin, [this.config.script], {
        env,
        cwd: this.config.homeDir,
        stdio: ["pipe", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        proc.kill("SIGKILL");
        reject(new CommandError(504, `VST render timed out after ${this.config.timeoutMs} ms`));
      }, this.config.timeoutMs);
      proc.stdout.on("data", (d) => { if (stdout.length < 2_000_000) stdout += d; });
      proc.stderr.on("data", (d) => { if (stderr.length < 20_000) stderr += d; });
      proc.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new CommandError(503, `NOT_RUN: could not start VST sidecar (${err.code || err.message})`));
      });
      proc.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const line = stdout.trim().split("\n").filter(Boolean).pop() || "";
        let parsed = null;
        try {
          parsed = JSON.parse(line);
        } catch {
          parsed = null;
        }
        if (!parsed) {
          reject(new CommandError(502, `VST sidecar returned no JSON (exit ${code}): ${stderr.slice(-300)}`));
          return;
        }
        if (!parsed.ok) {
          const statusCode = parsed.code === "NOT_RUN" ? 503 : parsed.code === "BAD_REQUEST" ? 400 : 502;
          const prefix = parsed.code === "NOT_RUN" ? "NOT_RUN: " : "";
          reject(new CommandError(statusCode, `${prefix}${parsed.error || "VST sidecar failed"}`));
          return;
        }
        resolve(parsed);
      });
      proc.stdin.end(JSON.stringify(request));
    });
    const run = this._queue.then(job, job);
    this._queue = run.catch(() => {});
    return run;
  }

  async scan() {
    const status = this.sidecarStatus();
    if (!status.pluginsOk) {
      throw new CommandError(503, `NOT_RUN: VST plugins folder is missing (${this.config.pluginsDir})`);
    }
    const res = await this._runSidecar({ cmd: "scan", pluginsDir: this.config.pluginsDir });
    this.lastScan = { at: new Date().toISOString(), plugins: res.plugins };
    return this.lastScan;
  }

  buildRequest(params = {}) {
    const plugin = this.resolvePlugin(params.plugin ?? "Surge XT");
    const req = {
      cmd: "render",
      channelMode: "auto",
      clipGuard: "normalize",
      pluginsDir: realOrNull(this.config.pluginsDir),
      pluginPath: plugin.path,
      outDir: null,
      outPath: null,
      sampleRate: 48000,
      tailSec: 1.0
    };
    if (params.sampleRate !== undefined) {
      const sr = Number(params.sampleRate);
      if (!VST_SAMPLE_RATES.includes(sr)) throw new CommandError(400, `sampleRate must be one of ${VST_SAMPLE_RATES.join(", ")}`);
      req.sampleRate = sr;
    }
    if (params.tailSec !== undefined) {
      const t = Number(params.tailSec);
      if (!Number.isFinite(t) || t < 0 || t > 10) throw new CommandError(400, "tailSec must be 0-10");
      req.tailSec = t;
    }
    if (params.durationSec !== undefined) {
      const d = Number(params.durationSec);
      if (!Number.isFinite(d) || d <= 0 || d > 60) throw new CommandError(400, "durationSec must be >0 and <=60");
      req.durationSec = d;
    }
    if (params.preset !== undefined && params.preset !== null && params.preset !== "") {
      if (!VST_PRESETS.includes(params.preset)) throw new CommandError(400, `Unknown preset "${params.preset}". Available: ${VST_PRESETS.join(", ")}`);
      req.preset = params.preset;
    }
    if (params.params !== undefined) {
      if (!params.params || typeof params.params !== "object" || Array.isArray(params.params)) {
        throw new CommandError(400, "params must be an object of parameter name -> value");
      }
      const clean = {};
      for (const [k, v] of Object.entries(params.params).slice(0, 200)) {
        if (!/^[A-Za-z0-9_]{1,64}$/.test(k)) throw new CommandError(400, `Invalid parameter name "${k}"`);
        if (!["number", "string", "boolean"].includes(typeof v)) throw new CommandError(400, `Parameter ${k} must be number, string or boolean`);
        clean[k] = typeof v === "string" ? v.slice(0, 64) : v;
      }
      req.params = clean;
    }

    const rawName = params.pluginName ?? params.plugin_name;
    if (rawName !== undefined && rawName !== null && rawName !== "") {
      if (typeof rawName !== "string" || !rawName.trim() || rawName.length > MAX_PLUGIN_NAME || /[\u0000-\u001f\u007f]/.test(rawName)) {
        throw new CommandError(400, `pluginName must be 1-${MAX_PLUGIN_NAME} printable characters`);
      }
      req.pluginName = rawName;
    } else if (plugin.catalog?.multi_plugin && plugin.catalog.default_plugin_name) {
      req.pluginName = plugin.catalog.default_plugin_name;
    }
    if (params.channelMode !== undefined && params.channelMode !== null && params.channelMode !== "") {
      if (!VST_CHANNEL_MODES.includes(params.channelMode)) throw new CommandError(400, `channelMode must be one of ${VST_CHANNEL_MODES.join(", ")}`);
      req.channelMode = params.channelMode;
    }
    if (params.clipGuard !== undefined && params.clipGuard !== null && params.clipGuard !== "") {
      if (!VST_CLIP_GUARD_MODES.includes(params.clipGuard)) throw new CommandError(400, `clipGuard must be one of ${VST_CLIP_GUARD_MODES.join(", ")}`);
      req.clipGuard = params.clipGuard;
    }

    const mode = params.mode || (params.inputPath ? "effect" : "instrument");
    if (mode !== "instrument" && mode !== "effect") throw new CommandError(400, "mode must be 'instrument' or 'effect'");
    req.mode = mode;
    if (mode === "effect") {
      req.inputPath = this.resolveProjectFile(params.inputPath, { exts: [".wav"], maxBytes: MAX_INPUT_WAV_BYTES, label: "inputPath" });
    } else if (params.midiPath !== undefined) {
      req.midiPath = this.resolveProjectFile(params.midiPath, { exts: [".mid", ".midi"], maxBytes: MAX_MIDI_BYTES, label: "midiPath" });
    } else {
      const notes = params.notes ?? [{ note: 60, velocity: 100, start: 0, duration: 1 }];
      if (!Array.isArray(notes) || notes.length === 0 || notes.length > 4096) {
        throw new CommandError(400, "notes must be a non-empty array (max 4096)");
      }
      const bpm = params.bpm !== undefined ? Number(params.bpm) : null;
      if (bpm !== null && (!Number.isFinite(bpm) || bpm < 20 || bpm > 400)) throw new CommandError(400, "bpm must be 20-400");
      const scale = bpm ? 60 / bpm : 1; // with bpm, start/duration are in beats
      req.notes = notes.map((n, i) => {
        if (!n || typeof n !== "object") throw new CommandError(400, `note ${i} must be an object`);
        const note = Number(n.note ?? 60);
        const velocity = Number(n.velocity ?? 100);
        const start = Number(n.start ?? 0) * scale;
        const duration = Number(n.duration ?? 0.5) * scale;
        if (!Number.isInteger(note) || note < 0 || note > 127) throw new CommandError(400, `note ${i}: note must be 0-127`);
        if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) throw new CommandError(400, `note ${i}: velocity must be 1-127`);
        if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0) {
          throw new CommandError(400, `note ${i}: start must be >=0 and duration >0`);
        }
        return { note, velocity, start, duration };
      });
    }
    return { req, plugin };
  }

  async render(params = {}, { workspace, session, importedAssets } = {}) {
    const { req, plugin } = this.buildRequest(params);
    fs.mkdirSync(this.artifactsDir, { recursive: true });
    const stem = sanitizeProjectId(params.name || `vst_${plugin.id}_${req.preset || req.mode}_${Date.now().toString(36)}`);
    const filename = `${stem}.wav`;
    req.outDir = realOrNull(this.artifactsDir);
    req.outPath = path.join(req.outDir, filename);
    const res = await this._runSidecar(req);
    const wav = fs.readFileSync(req.outPath);
    const sha256 = crypto.createHash("sha256").update(wav).digest("hex");
    workspace?.registerArtifact?.({ name: filename, kind: "audio_wav", path: req.outPath, bytes: wav.length });

    let importedAsset = null;
    let importNote = null;
    if (params.importToAssets !== false && session?.world) {
      if (wav.length > MAX_IMPORT_BYTES) {
        importNote = `WAV is ${wav.length} bytes (> ${MAX_IMPORT_BYTES}); kept as an artifact only`;
      } else {
        importedAsset = importAssetFromPayload(
          { name: filename, kind: "audio", src: `data:audio/wav;base64,${wav.toString("base64")}` },
          { importedAssets }
        );
        session.world.addAsset(importedAsset);
        session.audio?.syncAssets?.(session.world.assets);
        session.broadcast?.("asset_imported", { asset: importedAsset, version: session.world.version || 1 });
      }
    }
    return {
      ok: true,
      plugin: plugin.id,
      pluginName: res.pluginName ?? null,
      catalog: catalogSummary(plugin.catalog),
      channelMode: res.channelMode,
      clipGuard: res.clipGuard,
      warnings: res.warnings || [],
      mode: res.mode,
      preset: res.preset,
      applied: res.applied,
      filename,
      path: req.outPath,
      bytes: wav.length,
      sha256,
      sampleRate: res.sampleRate,
      channels: res.channels,
      frames: res.frames,
      durationSec: res.durationSec,
      peak: res.peak,
      rms: res.rms,
      peakDbfs: res.peakDbfs,
      rmsDbfs: res.rmsDbfs,
      clipped: res.clipped,
      silent: res.silent,
      asset: importedAsset ? { id: importedAsset.id, name: importedAsset.name, kind: importedAsset.kind } : null,
      importNote
    };
  }
}

export function registerVstActions(registry, { projectsDir, assetsDir = null, workspace, session, importedAssets, options = {} }) {
  const artifactsDir = path.join(path.resolve(projectsDir), "_workspace", "artifacts");
  const host = new VstHost({ config: resolveVstConfig(options), artifactsDir, assetsDir });

  registry.register({
    name: "vst_list",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List VST3 plugin bundles in the studio's VST plugins folder, built-in voice presets, and sidecar readiness (no plugin code is loaded).",
    inputSchema: { type: "object", properties: {} },
    handler: () => {
      const status = host.sidecarStatus();
      return {
        sidecarReady: status.ready,
        pluginsFolderPresent: status.pluginsOk,
        plugins: host.listBundles(),
        catalog: host.catalogList(),
        presets: [...VST_PRESETS],
        channelModes: [...VST_CHANNEL_MODES],
        clipGuardModes: [...VST_CLIP_GUARD_MODES],
        sampleRates: [...VST_SAMPLE_RATES],
        lastScan: host.lastScan
      };
    }
  });

  registry.register({
    name: "vst_scan",
    roles: ["admin"],
    description: "Admin: load every VST3 bundle in the plugins folder headless and report instrument/effect type and parameter names.",
    inputSchema: { type: "object", properties: {} },
    handler: () => host.scan()
  });

  registry.register({
    name: "vst_render",
    roles: ["admin"],
    description: "Render a WAV through a VST3 plugin headless on the box: play notes (seconds, or beats with bpm) or a project .mid through an instrument, or run a project .wav through an effect; imports the WAV into Studio Audio Assets.",
    inputSchema: {
      type: "object",
      properties: {
        plugin: { type: "string", description: "Bundle id from vst_list (default \"Surge XT\")" },
        pluginName: { type: "string", description: "Sub-plugin inside a multi-plugin bundle (e.g. LSP \"Chorus Stereo\")" },
        channelMode: { type: "string", enum: [...VST_CHANNEL_MODES], description: "Effect mode: auto falls back to per-channel for mono-only plugins" },
        clipGuard: { type: "string", enum: [...VST_CLIP_GUARD_MODES], description: "normalize (default) a render whose float peak exceeds full scale to -1 dBFS, warn, or fail" },
        mode: { type: "string", enum: ["instrument", "effect"] },
        preset: { type: "string", enum: [...VST_PRESETS] },
        params: { type: "object" },
        notes: { type: "array", items: { type: "object" } },
        bpm: { type: "number" },
        midiPath: { type: "string", description: "Relative to the project artifacts folder" },
        inputPath: { type: "string", description: "Relative .wav in the project artifacts folder (effect mode)" },
        sampleRate: { type: "number", enum: [...VST_SAMPLE_RATES] },
        tailSec: { type: "number" },
        durationSec: { type: "number" },
        name: { type: "string" },
        importToAssets: { type: "boolean" }
      }
    },
    handler: (params = {}) => host.render(params, { workspace, session, importedAssets })
  });

  return host;
}
