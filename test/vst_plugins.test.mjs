// vst-plugins branch: plugin catalog, installer guards, plugin_name, mono path,
// clip guard, and a short render through every enabled catalog plugin.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "../server/app.mjs";
import { loadVstCatalog, resolveVstConfig, VST_CATALOG_PATH, VstHost } from "../server/vst-host.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const INSTALLER = path.join(ROOT, "sidecars", "vst-host", "install_plugins.py");
const SIDECAR_PY = path.join(ROOT, "sidecars", "vst-host", "vst_host.py");
const REAL_CONFIG = resolveVstConfig({});
const SIDECAR_READY = new VstHost({ config: REAL_CONFIG, artifactsDir: os.tmpdir() }).sidecarStatus().ready;
const LAB_DIR = process.env.GAMECRAFT_VST_LAB_DIR || path.join(REAL_CONFIG.sidecarDir, "plugins-lab");
const labHas = (b) => SIDECAR_READY && fs.existsSync(path.join(LAB_DIR, b));
const HAS_PY3 = spawnSync("python3", ["--version"]).status === 0;

const REQUIRED_FIELDS = ["id", "bundle", "name", "version", "kind", "channels", "download_url", "archive", "sha256",
  "sha256_source", "licence", "licence_class", "redistributable", "ship_ok", "bundled_in_repo", "status", "extract", "notes"];

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-vstp-test-"));
  const projectsDir = path.join(tmpDir, "projects");
  const toolsDir = path.join(tmpDir, "tools");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });
  const server = createServer({ projectsDir, toolsDir, ...extraOpts });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const artifactsDir = path.join(projectsDir, "_workspace", "artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });
  const close = async () => {
    await new Promise((r) => server.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { baseUrl: `http://127.0.0.1:${port}`, artifactsDir, tokens: server.roleTokens, close };
}

async function callAction(baseUrl, token, action, body = {}) {
  const res = await fetch(`${baseUrl}/api/agent/actions/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

// Independent 16-bit WAV reader (does not trust the sidecar's own numbers)
function readPcm16Wav(buf) {
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.toString("ascii", 8, 12), "WAVE");
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), sampleRate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    } else if (id === "data") {
      assert.ok(fmt, "fmt chunk before data");
      assert.equal(fmt.bits, 16);
      const n = Math.floor(size / 2);
      let peak = 0;
      let sumSq = 0;
      let fullScale = 0;
      const chPeaks = new Array(fmt.channels).fill(0);
      for (let i = 0; i < n; i += 1) {
        const raw = buf.readInt16LE(off + 8 + i * 2);
        chPeaks[i % fmt.channels] = Math.max(chPeaks[i % fmt.channels], Math.abs(raw / 32768));
        if (raw === 32767 || raw === -32768) fullScale += 1;
        const v = raw / 32768;
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sumSq += v * v;
      }
      return { ...fmt, frames: n / fmt.channels, durationSec: n / fmt.channels / fmt.sampleRate, peak, rms: Math.sqrt(sumSq / Math.max(1, n)), fullScale, chPeaks };
    }
    off += 8 + size + (size % 2);
  }
  throw new Error("no data chunk");
}

// Deterministic stereo test source: three decaying plucks at about -12 dBFS
function writeSourceWav(file, { sampleRate = 48000, seconds = 1.5 } = {}) {
  const frames = Math.round(sampleRate * seconds);
  const data = Buffer.alloc(frames * 4);
  const hits = [[0, 220], [0.5, 277.18], [1.0, 329.63]];
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    let l = 0;
    let r = 0;
    for (const [start, f] of hits) {
      if (t < start) continue;
      const env = Math.exp(-(t - start) * 6);
      const s = Math.sin(2 * Math.PI * f * (t - start)) * env;
      l += s * 0.25;
      r += s * 0.2;
    }
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l)) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r)) * 32767), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii"); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii"); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii"); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

function arpNotes() {
  return [57, 60, 64, 69, 53, 57, 60, 65].map((note, i) => ({ note, velocity: 100, start: i * 0.25, duration: 0.22 }));
}

function walk(dir, out = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === "node_modules" || d.name === ".git") continue;
    const full = path.join(dir, d.name);
    out.push(full);
    if (d.isDirectory() && !d.isSymbolicLink()) walk(full, out);
  }
  return out;
}

test("VST plugin catalog: every entry has sha256/licence/ship_ok fields; OB-Xd held; TAL not redistributable; no binaries in repo", () => {
  const { catalog, byBundle } = loadVstCatalog(VST_CATALOG_PATH);
  assert.ok(catalog, "catalog parses");
  assert.equal(catalog.schema, "gamecraft.vst-plugin-catalog/1");
  assert.equal(catalog.policy.binaries_in_repo, false);
  const ids = catalog.plugins.map((p) => p.id);
  for (const want of ["Surge XT", "Surge XT Effects", "Dexed", "Odin2", "DragonflyHallReverb", "DragonflyPlateReverb", "CHOWTapeModel",
    "ChowCentaur", "Airwindows Consolidated", "TAL-NoiseMaker", "TAL-Reverb-4", "OB-Xd"]) {
    assert.ok(ids.includes(want), `catalog lists ${want}`);
  }
  assert.equal(new Set(ids).size, ids.length, "ids unique");
  assert.equal(byBundle.size, ids.length, "bundles unique");
  for (const p of catalog.plugins) {
    for (const f of REQUIRED_FIELDS) assert.ok(f in p, `${p.id}: has ${f}`);
    assert.match(p.sha256, /^[0-9a-f]{64}$/, `${p.id}: sha256 is 64 hex`);
    assert.match(p.download_url, /^https:\/\//, `${p.id}: https download url`);
    assert.ok(typeof p.licence === "string" && p.licence.length > 3, `${p.id}: licence`);
    assert.equal(typeof p.ship_ok, "boolean", `${p.id}: ship_ok boolean`);
    assert.equal(typeof p.redistributable, "boolean", `${p.id}: redistributable boolean`);
    assert.equal(p.bundled_in_repo, false, `${p.id}: never bundled`);
    assert.ok(["synth", "fx"].includes(p.kind), `${p.id}: kind`);
    assert.ok(["stereo", "mono"].includes(p.channels), `${p.id}: channels`);
    assert.ok(["enabled", "lab", "user_install", "held"].includes(p.status), `${p.id}: status`);
    assert.ok(["zip", "tar", "deb", "7z"].includes(p.extract.type) && p.extract.member, `${p.id}: extract spec`);
    assert.ok(p.bundle.endsWith(".vst3"));
    if (p.licence_class === "gpl") assert.match(p.notes, /never bundled/i, `${p.id}: GPL note`);
    if (p.status === "enabled") assert.equal(p.ship_ok, true, `${p.id}: enabled implies ship_ok`);
  }
  const obxd = catalog.plugins.find((p) => p.id === "OB-Xd");
  assert.equal(obxd.status, "held");
  assert.equal(obxd.ship_ok, false);
  assert.equal(obxd.redistributable, false);
  assert.match(obxd.held_reason, /TRIAL/);
  for (const id of ["TAL-NoiseMaker", "TAL-Reverb-4"]) {
    const t = catalog.plugins.find((p) => p.id === id);
    assert.equal(t.status, "user_install");
    assert.equal(t.redistributable, false);
    assert.equal(t.ship_ok, false);
    assert.equal(t.licence_class, "proprietary_freeware");
    assert.match(t.notes, /USER INSTALL ONLY/);
  }
  const lsp = catalog.plugins.find((p) => p.id === "lsp-plugins");
  assert.equal(lsp.multi_plugin, true);
  assert.ok(catalog.plugins.filter((p) => p.channels === "mono").length >= 1);
  // No plugin binaries anywhere in the repo tree
  const bad = walk(ROOT).filter((f) => /\.(vst3|so|clap|lv2|dll|dylib)$/i.test(f) || /\.(deb|7z)$/i.test(f));
  assert.deepEqual(bad, [], "no plugin binaries or archives in the repo");
});

test("VST installer: refuses held, unaccepted TAL, and in-repo destinations; verifies sha256 before installing", { skip: HAS_PY3 ? false : "NOT_RUN: python3 not on PATH" }, () => {
  const run = (args, env = {}) => spawnSync("python3", [INSTALLER, ...args], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env }, timeout: 60000 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-inst-"));
  try {
    const list = run(["--list"]);
    assert.equal(list.status, 0, list.stderr);
    assert.match(list.stdout, /OB-Xd\s.*held/);
    assert.match(list.stdout, /TAL-NoiseMaker\s.*user_install\s+ship_ok=false/);
    const held = run(["--dest", path.join(tmp, "p"), "--downloads", path.join(tmp, "d"), "OB-Xd"]);
    assert.equal(held.status, 3);
    assert.match(held.stderr, /REFUSED OB-Xd: HELD/);
    const tal = run(["--dest", path.join(tmp, "p"), "--downloads", path.join(tmp, "d"), "TAL-Reverb-4"]);
    assert.equal(tal.status, 3);
    assert.match(tal.stderr, /--accept-vendor-terms/);
    const lab = run(["--dest", path.join(tmp, "p"), "--downloads", path.join(tmp, "d"), "ChowKick"]);
    assert.equal(lab.status, 3);
    assert.match(lab.stderr, /--lab/);
    const inRepo = run(["--dest", path.join(ROOT, "sidecars", "vst-host", "plugins"), "Dexed"]);
    assert.equal(inRepo.status, 3);
    assert.match(inRepo.stderr, /outside the repo/);
    assert.equal(fs.existsSync(path.join(ROOT, "sidecars", "vst-host", "plugins")), false);

    // Local fake archive (file:// URL, no network): wrong sha -> exit 5 + nothing installed; right sha -> installed
    const py = spawnSync("python3", ["-c", `
import zipfile,sys,hashlib
z=zipfile.ZipFile(sys.argv[1],"w")
z.writestr("pkg/Fake.vst3/Contents/x86_64-linux/Fake.so", b"not a real plugin")
z.writestr("pkg/README.txt", b"x")
z.close()
print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())`, path.join(tmp, "fake.zip")], { encoding: "utf8" });
    assert.equal(py.status, 0, py.stderr);
    const sha = py.stdout.trim();
    const mk = (s) => {
      const cat = { schema: "gamecraft.vst-plugin-catalog/1", plugins: [{ id: "Fake", bundle: "Fake.vst3", name: "Fake", version: "1", kind: "fx", channels: "stereo",
        status: "enabled", licence: "MIT", licence_class: "permissive", redistributable: true, ship_ok: true, bundled_in_repo: false,
        download_url: `file://${path.join(tmp, "fake.zip")}`, archive: "fake.zip", sha256: s, sha256_source: "test",
        extract: { type: "zip", member: "pkg/Fake.vst3" }, notes: "test" }] };
      const f = path.join(tmp, `cat_${s.slice(0, 6)}.json`);
      fs.writeFileSync(f, JSON.stringify(cat));
      return f;
    };
    const wrong = run(["--catalog", mk("0".repeat(64)), "--dest", path.join(tmp, "p"), "--downloads", path.join(tmp, "d"), "all"]);
    assert.equal(wrong.status, 5, wrong.stderr);
    assert.match(wrong.stderr, /sha256 MISMATCH/);
    assert.equal(fs.existsSync(path.join(tmp, "p", "Fake.vst3")), false, "nothing installed on mismatch");
    assert.equal(fs.existsSync(path.join(tmp, "d", "fake.zip")), false, "bad download deleted");
    const ok = run(["--catalog", mk(sha), "--dest", path.join(tmp, "p"), "--downloads", path.join(tmp, "d"), "Fake"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(fs.existsSync(path.join(tmp, "p", "Fake.vst3", "Contents", "x86_64-linux", "Fake.so")));
    assert.equal(fs.existsSync(path.join(tmp, "p", "README.txt")), false, "only the bundle member is extracted");
    const rec = JSON.parse(fs.readFileSync(path.join(tmp, "p", ".gamecraft-installed.json"), "utf8"));
    assert.equal(rec.Fake.archive_sha256, sha);
    assert.match(rec.Fake.binaries[0].md5, /^[0-9a-f]{32}$/);
    assert.deepEqual(fs.readdirSync(path.join(tmp, "p")).filter((n) => n.startsWith(".staging-")), [], "staging cleaned");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("VST held plugin (OB-Xd) is refused with 403 HELD even when its bundle is present; vst_list shows catalog status", async () => {
  const plugins = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-held-"));
  fs.mkdirSync(path.join(plugins, "OB-Xd.vst3"));
  fs.mkdirSync(path.join(plugins, "Fake.vst3"));
  const s = await startTempServer({ vstPluginsDir: plugins });
  try {
    const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "OB-Xd" });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.match(r.json.error, /^HELD: plugin "OB-Xd"/);
    const r2 = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "ob-xd.vst3" });
    assert.equal(r2.status, 403, "case/suffix variants are held too");
    const list = await callAction(s.baseUrl, s.tokens.viewer, "vst_list");
    assert.equal(list.status, 200);
    assert.equal(list.json.result.plugins.find((p) => p.id === "OB-Xd").catalog.status, "held");
    assert.equal(list.json.result.plugins.find((p) => p.id === "Fake").catalog, null, "unknown bundles have no catalog entry");
    const cat = Object.fromEntries(list.json.result.catalog.map((c) => [c.id, c]));
    assert.equal(cat["OB-Xd"].installed, true);
    assert.equal(cat["TAL-NoiseMaker"].ship_ok, false);
    assert.deepEqual(list.json.result.clipGuardModes, ["normalize", "warn", "fail"]);
    const badName = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Fake", pluginName: "x\u0001y" });
    assert.equal(badName.status, 400);
    const badMode = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Fake", channelMode: "quad" });
    assert.equal(badMode.status, 400);
    const badGuard = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Fake", clipGuard: "ignore" });
    assert.equal(badGuard.status, 400);
    assert.deepEqual(fs.readdirSync(s.artifactsDir).filter((f) => f.endsWith(".wav")), []);
  } finally {
    await s.close();
    fs.rmSync(plugins, { recursive: true, force: true });
  }
});

test("VST sidecar unit: clip guard normalizes/warns/fails and mono plugins fall back to per-channel (fake plugins, deterministic)", { skip: SIDECAR_READY ? false : "NOT_RUN: VST sidecar venv not installed" }, () => {
  const script = `
import importlib.util, json, sys
import numpy as np
spec = importlib.util.spec_from_file_location("vh", sys.argv[1]); vh = importlib.util.module_from_spec(spec); spec.loader.exec_module(vh)
out = {}
hot = np.vstack([np.linspace(-1.6, 1.6, 1000, dtype=np.float32)] * 2)
a, g = vh.apply_clip_guard(hot, "normalize"); out["norm"] = {"peak": float(np.max(np.abs(a))), **{k: g[k] for k in ("action", "rawClipped", "rawPeakDbfs", "gainDb")}}
a, g = vh.apply_clip_guard(hot, "warn"); out["warn"] = {"peak": float(np.max(np.abs(a))), "action": g["action"], "warnings": g["warnings"]}
a, g = vh.apply_clip_guard(hot * 0.6, "normalize"); out["hot"] = {"action": g["action"], "peak": float(np.max(np.abs(a)))}
a, g = vh.apply_clip_guard(hot * 0.1, "normalize"); out["quiet"] = {"action": g["action"], "peak": float(np.max(np.abs(a)))}
nan = hot * 0.1; nan[0, 5] = np.nan
a, g = vh.apply_clip_guard(nan, "normalize"); out["nan"] = {"finite": bool(np.isfinite(a).all()), "warnings": g["warnings"]}
class Mono:
    def __init__(self): self.calls = []
    def reset(self): pass
    def __call__(self, x, sr):
        self.calls.append(x.shape[0])
        if x.shape[0] != 1: raise ValueError("Plugin 'Fake' does not support 2-channel output. (Main bus currently expects 1 input channels and 1 output channels.)")
        return x * 0.5
src = np.vstack([np.full(64, 0.4, np.float32), np.full(64, -0.2, np.float32)])
m = Mono(); y, used = vh.process_effect(m, src, 48000, "auto"); out["auto"] = {"used": used, "shape": list(y.shape), "l": float(y[0, 0]), "r": float(y[1, 0]), "calls": m.calls}
m = Mono(); y, used = vh.process_effect(m, src, 48000, "downmix"); out["downmix"] = {"used": used, "l": float(y[0, 0]), "r": float(y[1, 0])}
class Boom:
    def reset(self): pass
    def __call__(self, x, sr): raise RuntimeError("unrelated crash")
try:
    vh.process_effect(Boom(), src, 48000, "auto"); out["boom"] = "no-raise"
except RuntimeError: out["boom"] = "raised"
print(json.dumps(out))
try:
    vh.apply_clip_guard(hot, "fail")
except SystemExit as e:
    sys.stderr.write("FAILCODE=%s\\n" % e.code)
`;
  const r = spawnSync(REAL_CONFIG.pythonBin, ["-c", script, SIDECAR_PY], { encoding: "utf8", timeout: 60000, env: { PATH: process.env.PATH, HOME: os.tmpdir(), PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  const o = JSON.parse(lines[0]);
  const fail = JSON.parse(lines[1]);
  assert.equal(o.norm.action, "normalized");
  assert.equal(o.norm.rawClipped, true);
  assert.ok(Math.abs(o.norm.peak - 10 ** (-1 / 20)) < 1e-4, `normalized peak ${o.norm.peak}`);
  assert.ok(o.norm.gainDb < -4);
  assert.equal(o.warn.action, "warned");
  assert.ok(o.warn.peak > 1.5);
  assert.match(o.warn.warnings[0], /CLIPPED/);
  assert.equal(o.hot.action, "hot");
  assert.ok(Math.abs(o.hot.peak - 0.96) < 1e-4, "hot but unclipped audio is untouched");
  assert.equal(o.quiet.action, "none");
  assert.equal(o.nan.finite, true);
  assert.match(o.nan.warnings[0], /non-finite/);
  assert.equal(o.auto.used, "auto:per_channel");
  assert.deepEqual(o.auto.shape, [2, 64]);
  assert.ok(Math.abs(o.auto.l - 0.2) < 1e-6 && Math.abs(o.auto.r + 0.1) < 1e-6, "channels kept separate");
  assert.deepEqual(o.auto.calls, [2, 1, 1]);
  assert.equal(o.downmix.used, "downmix");
  assert.ok(Math.abs(o.downmix.l - 0.05) < 1e-6 && o.downmix.l === o.downmix.r);
  assert.equal(o.boom, "raised", "non-channel errors are not swallowed");
  assert.equal(fail.ok, false);
  assert.equal(fail.code, "FAIL");
  assert.match(fail.error, /clip guard/);
  assert.match(r.stderr, /FAILCODE=2/);
});

test("VST plugin_name picks a sub-plugin from the multi-plugin LSP bundle", { skip: labHas("lsp-plugins.vst3") ? false : "NOT_RUN: lsp-plugins.vst3 not installed in plugins-lab (install_plugins.py --lab --dest <sidecar>/plugins-lab lsp-plugins)" }, async () => {
  const s = await startTempServer({ vstPluginsDir: LAB_DIR });
  try {
    writeSourceWav(path.join(s.artifactsDir, "src.wav"));
    const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "lsp-plugins", plugin_name: "Chorus Stereo", inputPath: "src.wav", tailSec: 0.5, name: "lsp_chorus", importToAssets: false });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.result.pluginName, "Chorus Stereo");
    const w = readPcm16Wav(fs.readFileSync(r.json.result.path));
    assert.ok(Math.abs(w.durationSec - 2.0) < 0.01, `duration ${w.durationSec}`);
    assert.ok(w.peak > 0.01 && w.peak < 0.999, `peak ${w.peak}`);
    const d = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "lsp-plugins", inputPath: "src.wav", tailSec: 0, name: "lsp_default", importToAssets: false });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(d.json.result.pluginName, "Chorus Stereo", "catalog default_plugin_name used");
    const bad = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "lsp-plugins", pluginName: "No Such Plugin", inputPath: "src.wav" });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /not in this bundle \(198 plugins\)/);
  } finally {
    await s.close();
  }
});

test("VST mono-only plugins (ZamComp, ZamEQ2) render on the stereo path without ValueError", { skip: labHas("ZamComp.vst3") && labHas("ZamEQ2.vst3") ? false : "NOT_RUN: ZamComp/ZamEQ2 not installed in plugins-lab" }, async () => {
  const s = await startTempServer({ vstPluginsDir: LAB_DIR });
  try {
    writeSourceWav(path.join(s.artifactsDir, "src.wav"));
    for (const plugin of ["ZamComp", "ZamEQ2"]) {
      const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin, inputPath: "src.wav", tailSec: 0.25, name: `${plugin}_auto`, importToAssets: false });
      assert.equal(r.status, 200, `${plugin}: ${JSON.stringify(r.json)}`);
      assert.equal(r.json.result.channelMode, "auto:per_channel");
      assert.equal(r.json.result.channels, 2);
      const w = readPcm16Wav(fs.readFileSync(r.json.result.path));
      assert.equal(w.channels, 2);
      assert.ok(w.peak > 0.01 && w.peak < 0.999, `${plugin} peak ${w.peak}`);
      const dm = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin, inputPath: "src.wav", channelMode: "downmix", tailSec: 0, name: `${plugin}_dm`, importToAssets: false });
      assert.equal(dm.status, 200, JSON.stringify(dm.json));
      assert.equal(dm.json.result.channelMode, "downmix");
    }
    // Prove the mono plugin really processes BOTH channels: ZamEQ2 output gain -6 dB drops each channel ~6 dB
    const src = readPcm16Wav(fs.readFileSync(path.join(s.artifactsDir, "src.wav")));
    const g = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "ZamEQ2", inputPath: "src.wav", params: { output_gain_db: -6 }, tailSec: 0, name: "zameq2_minus6", importToAssets: false });
    assert.equal(g.status, 200, JSON.stringify(g.json));
    assert.equal(g.json.result.applied.output_gain_db, "-6.0");
    const perCh = readPcm16Wav(fs.readFileSync(g.json.result.path)).chPeaks;
    const srcCh = src.chPeaks;
    assert.ok(src.peak > 0.1);
    for (const ch of [0, 1]) {
      const dB = 20 * Math.log10(perCh[ch] / srcCh[ch]);
      assert.ok(Math.abs(dB + 6) < 0.5, `channel ${ch}: ${dB.toFixed(2)} dB change (want -6)`);
    }
  } finally {
    await s.close();
  }
});

test("VST clip guard on a hot plugin (ChowKick): normalize by default, warn or fail on request", { skip: labHas("ChowKick.vst3") ? false : "NOT_RUN: ChowKick not installed in plugins-lab" }, async () => {
  const s = await startTempServer({ vstPluginsDir: LAB_DIR });
  const kicks = [0, 1, 2, 3].map((i) => ({ note: 24, velocity: 127, start: i * 0.5, duration: 0.25 }));
  try {
    const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "ChowKick", notes: kicks, durationSec: 2.5, name: "kick_norm", importToAssets: false });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const g = r.json.result.clipGuard;
    assert.equal(g.rawClipped, true, `ChowKick init is hot (raw ${g.rawPeakDbfs} dBFS)`);
    assert.equal(g.action, "normalized");
    assert.equal(r.json.result.clipped, false);
    assert.ok(r.json.result.warnings.some((x) => /normalized/.test(x)));
    const w = readPcm16Wav(fs.readFileSync(r.json.result.path));
    assert.ok(w.peak <= 10 ** (-1 / 20) + 0.002 && w.peak > 0.8, `normalized WAV peak ${w.peak}`);
    assert.equal(w.fullScale, 0, "no full-scale samples");
    const warn = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "ChowKick", notes: kicks, durationSec: 2.5, clipGuard: "warn", name: "kick_warn", importToAssets: false });
    assert.equal(warn.status, 200);
    assert.equal(warn.json.result.clipGuard.action, "warned");
    assert.equal(warn.json.result.clipped, true, "warn mode reports the hard-clipped file");
    assert.ok(readPcm16Wav(fs.readFileSync(warn.json.result.path)).fullScale > 0);
    const before = fs.readdirSync(s.artifactsDir).length;
    const f = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "ChowKick", notes: kicks, durationSec: 2.5, clipGuard: "fail", name: "kick_fail", importToAssets: false });
    assert.equal(f.status, 502);
    assert.match(f.json.error, /clip guard/);
    assert.equal(fs.readdirSync(s.artifactsDir).length, before, "no WAV written in fail mode");
  } finally {
    await s.close();
  }
});

const { catalog: CATALOG } = loadVstCatalog(VST_CATALOG_PATH);
const ENABLED = (CATALOG?.plugins || []).filter((p) => p.status === "enabled");

test("VST every enabled catalog plugin renders a valid, non-silent, unclipped WAV through vst_render", { skip: SIDECAR_READY ? false : "NOT_RUN: VST sidecar venv not installed" }, async (t) => {
  const s = await startTempServer();
  try {
    writeSourceWav(path.join(s.artifactsDir, "src.wav"));
    for (const p of ENABLED) {
      const present = fs.existsSync(path.join(REAL_CONFIG.pluginsDir, p.bundle));
      await t.test(`${p.id} (${p.kind})`, { skip: present ? false : `NOT_RUN: ${p.bundle} not installed (python3 sidecars/vst-host/install_plugins.py ${p.id})` }, async () => {
        const body = p.kind === "synth"
          ? { plugin: p.id, notes: arpNotes(), tailSec: 0.5, name: `demo_${p.id.replace(/\W+/g, "_")}`, importToAssets: false }
          : { plugin: p.id, mode: "effect", inputPath: "src.wav", tailSec: 0.5, name: `demo_${p.id.replace(/\W+/g, "_")}`, importToAssets: false };
        const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", body);
        assert.equal(r.status, 200, `${p.id}: ${JSON.stringify(r.json)}`);
        assert.equal(r.json.result.catalog.status, "enabled");
        const w = readPcm16Wav(fs.readFileSync(r.json.result.path));
        assert.equal(w.sampleRate, 48000);
        assert.equal(w.channels, 2);
        const wantSec = p.kind === "synth" ? 7 * 0.25 + 0.22 + 0.5 : 1.5 + 0.5; // last note end + tail, or input + tail
        assert.ok(Math.abs(w.durationSec - wantSec) < 0.02, `${p.id} duration ${w.durationSec} (want ${wantSec})`);
        assert.ok(w.peak > 0.001, `${p.id} not silent (peak ${w.peak})`);
        assert.ok(w.rms > 0.0001, `${p.id} not silent (rms ${w.rms})`);
        assert.ok(w.peak < 0.999 && w.fullScale === 0, `${p.id} not clipping (peak ${w.peak}, full-scale samples ${w.fullScale})`);
        assert.equal(r.json.result.clipped, false);
        assert.equal(r.json.result.clipGuard.rawClipped, false, `${p.id} raw float output did not exceed full scale`);
      });
    }
  } finally {
    await s.close();
  }
});
