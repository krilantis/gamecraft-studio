import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import { resolveVstConfig, VstHost } from "../server/vst-host.mjs";

const REAL_CONFIG = resolveVstConfig({});
const SURGE_PRESENT = new VstHost({ config: REAL_CONFIG, artifactsDir: os.tmpdir() }).sidecarStatus().ready
  && fs.existsSync(path.join(REAL_CONFIG.pluginsDir, "Surge XT.vst3"));

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-vst-test-"));
  const projectsDir = path.join(tmpDir, "projects");
  const toolsDir = path.join(tmpDir, "tools");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });
  const server = createServer({ projectsDir, toolsDir, ...extraOpts });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const artifactsDir = path.join(projectsDir, "_workspace", "artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });
  const close = async () => {
    await new Promise((r) => server.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { server, baseUrl, tmpDir, projectsDir, artifactsDir, tokens: server.roleTokens, close };
}

async function callAction(baseUrl, token, action, body = {}) {
  const res = await fetch(`${baseUrl}/api/agent/actions/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

// Independent WAV reader (does not trust the sidecar's own peak/RMS claims)
function readPcm16Wav(buf) {
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.toString("ascii", 8, 12), "WAVE");
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(off + 8),
        channels: buf.readUInt16LE(off + 10),
        sampleRate: buf.readUInt32LE(off + 12),
        bits: buf.readUInt16LE(off + 22)
      };
    } else if (id === "data") {
      assert.ok(fmt, "fmt chunk before data");
      assert.equal(fmt.bits, 16);
      const n = Math.floor(size / 2);
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < n; i += 1) {
        const v = buf.readInt16LE(off + 8 + i * 2) / 32768;
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sumSq += v * v;
      }
      return { ...fmt, frames: n / fmt.channels, durationSec: n / fmt.channels / fmt.sampleRate, peak, rms: Math.sqrt(sumSq / Math.max(1, n)) };
    }
    off += 8 + size + (size % 2);
  }
  throw new Error("no data chunk");
}

// Tiny type-0 MIDI writer: quarter notes at 120 bpm (480 ticks/quarter)
function writeMidi(file, pitches) {
  const ev = [];
  const vlq = (n) => {
    const out = [n & 0x7f];
    while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
    return out;
  };
  ev.push(0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20); // tempo 500000 us/qn
  for (const p of pitches) {
    ev.push(...vlq(0), 0x90, p, 100, ...vlq(480), 0x80, p, 0);
  }
  ev.push(0x00, 0xff, 0x2f, 0x00);
  const header = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0]);
  const trk = Buffer.from(ev);
  const trkHead = Buffer.alloc(8);
  trkHead.write("MTrk", 0, "ascii");
  trkHead.writeUInt32BE(trk.length, 4);
  fs.writeFileSync(file, Buffer.concat([header, trkHead, trk]));
}

test("VST actions are registered with RBAC defaults and refuse the wrong roles", async () => {
  assert.deepEqual(DEFAULT_ACTION_ROLES.vst_list, ["viewer", "builder", "gatekeeper", "admin"]);
  assert.deepEqual(DEFAULT_ACTION_ROLES.vst_render, ["admin"]);
  assert.deepEqual(DEFAULT_ACTION_ROLES.vst_scan, ["admin"]);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-empty-"));
  const s = await startTempServer({ vstPluginsDir: empty });
  try {
    const list = await callAction(s.baseUrl, s.tokens.viewer, "vst_list");
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.result.plugins, []);
    assert.deepEqual(list.json.result.presets, ["init", "bass", "pad", "lead", "pluck"]);
    assert.equal((await callAction(s.baseUrl, s.tokens.viewer, "vst_render", { preset: "pluck" })).status, 403);
    assert.equal((await callAction(s.baseUrl, s.tokens.builder, "vst_render", { preset: "pluck" })).status, 403);
    assert.equal((await callAction(s.baseUrl, s.tokens.gatekeeper, "vst_render", { preset: "pluck" })).status, 403);
    const admin = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Surge XT", preset: "pluck" });
    assert.equal(admin.status, 503);
    assert.match(admin.json.error, /^NOT_RUN: plugin "Surge XT" is not installed/);
    assert.equal((await callAction(s.baseUrl, s.tokens.builder, "vst_scan")).status, 403);
  } finally {
    await s.close();
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("VST missing plugin / missing sidecar fail closed with a clear NOT_RUN error (no fake WAV)", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-empty-"));
  const s = await startTempServer({ vstPluginsDir: empty });
  const s2 = await startTempServer({ vstPython: path.join(empty, "no-such-python"), vstPluginsDir: REAL_CONFIG.pluginsDir });
  const s3 = await startTempServer({ vstPluginsDir: path.join(empty, "does-not-exist") });
  try {
    const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Surge XT", preset: "pluck" });
    assert.equal(r.status, 503);
    assert.match(r.json.error, /^NOT_RUN: plugin "Surge XT" is not installed/);
    const r2 = await callAction(s2.baseUrl, s2.tokens.admin, "vst_render", { plugin: "Surge XT", preset: "pluck" });
    if (fs.existsSync(path.join(REAL_CONFIG.pluginsDir, "Surge XT.vst3"))) {
      assert.equal(r2.status, 503);
      assert.match(r2.json.error, /^NOT_RUN: VST sidecar not installed/);
    }
    const r3 = await callAction(s3.baseUrl, s3.tokens.admin, "vst_scan");
    assert.equal(r3.status, 503);
    assert.match(r3.json.error, /^NOT_RUN: VST plugins folder is missing/);
    const r4 = await callAction(s3.baseUrl, s3.tokens.admin, "vst_render", { preset: "pad" });
    assert.equal(r4.status, 503);
    assert.match(r4.json.error, /^NOT_RUN/);
    assert.deepEqual(fs.readdirSync(s.artifactsDir).filter((f) => f.endsWith(".wav")), []);
  } finally {
    await s.close();
    await s2.close();
    await s3.close();
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("VST bad paths and path traversal are refused before any plugin code runs", async () => {
  const plugins = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-plugins-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-outside-"));
  fs.mkdirSync(path.join(outside, "Evil.vst3"));
  fs.symlinkSync(path.join(outside, "Evil.vst3"), path.join(plugins, "Evil.vst3"));
  fs.writeFileSync(path.join(plugins, "NotABundle.vst3"), "x");
  const s = await startTempServer({ vstPluginsDir: plugins });
  try {
    fs.writeFileSync(path.join(outside, "secret.wav"), "RIFF");
    fs.symlinkSync(path.join(outside, "secret.wav"), path.join(s.artifactsDir, "link.wav"));
    fs.writeFileSync(path.join(s.artifactsDir, "notes.txt"), "hi");
    const cases = [
      [{ plugin: "/etc/passwd" }, 400, /not a path/],
      [{ plugin: "../../etc/Surge XT" }, 400, /path traversal refused/],
      [{ plugin: "..\\Surge XT" }, 400, /path traversal refused/],
      [{ plugin: "Surge XT;rm -rf" }, 400, /invalid characters/],
      [{ plugin: "Evil" }, 400, /symlink escape refused/],
      [{ plugin: "NotABundle" }, 400, /not a .vst3 bundle/],
      [{ plugin: "Evil", midiPath: "../../../../etc/passwd.mid" }, 400, /symlink escape refused/]
    ];
    for (const [body, status, re] of cases) {
      const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", body);
      assert.equal(r.status, status, `${JSON.stringify(body)} -> ${r.status} ${r.json.error}`);
      assert.match(r.json.error, re, JSON.stringify(body));
    }
  } finally {
    await s.close();
    fs.rmSync(plugins, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }

  // Project-file checks against the real plugins folder (plugin resolves; inputs must not)
  if (!fs.existsSync(path.join(REAL_CONFIG.pluginsDir, "Surge XT.vst3"))) return;
  const s2 = await startTempServer();
  const outside2 = fs.mkdtempSync(path.join(os.tmpdir(), "gc-vst-outside-"));
  try {
    fs.writeFileSync(path.join(outside2, "x.wav"), "RIFF");
    fs.symlinkSync(path.join(outside2, "x.wav"), path.join(s2.artifactsDir, "escape.wav"));
    fs.writeFileSync(path.join(s2.artifactsDir, "notes.txt"), "hi");
    const cases = [
      [{ midiPath: "../../../../etc/passwd.mid" }, 400, /path traversal refused/],
      [{ midiPath: "/etc/x.mid" }, 400, /absolute path refused/],
      [{ midiPath: "song.txt" }, 400, /must be a .mid/],
      [{ midiPath: "missing.mid" }, 404, /not found/],
      [{ mode: "effect", inputPath: "../../outside.wav" }, 400, /path traversal refused/],
      [{ mode: "effect", inputPath: "escape.wav" }, 400, /symlink escape refused/],
      [{ mode: "effect", inputPath: "/etc/hosts.wav" }, 400, /absolute path refused/],
      [{ mode: "effect", inputPath: "notes.txt" }, 400, /must be a .wav/],
      [{ notes: [{ note: 200 }] }, 400, /0-127/],
      [{ notes: [] }, 400, /non-empty/],
      [{ sampleRate: 96000 }, 400, /sampleRate/],
      [{ preset: "thirdparty_pack" }, 400, /Unknown preset/],
      [{ params: { "../x": 1 } }, 400, /Invalid parameter name/]
    ];
    for (const [body, status, re] of cases) {
      const r = await callAction(s2.baseUrl, s2.tokens.admin, "vst_render", { plugin: "Surge XT", ...body });
      assert.equal(r.status, status, `${JSON.stringify(body)} -> ${r.status} ${r.json.error}`);
      assert.match(r.json.error, re, JSON.stringify(body));
    }
    assert.deepEqual(fs.readdirSync(s2.artifactsDir).filter((f) => f.startsWith("vst_")), []);
  } finally {
    await s2.close();
    fs.rmSync(outside2, { recursive: true, force: true });
  }
});

test("VST render through Surge XT: notes, .mid and effect produce non-silent WAVs of the expected length and rate", { skip: SURGE_PRESENT ? false : "NOT_RUN: Surge XT / VST sidecar not installed on this machine" }, async () => {
  const s = await startTempServer();
  try {
    // 1. Notes -> instrument, explicit duration + 44.1 kHz
    const r = await callAction(s.baseUrl, s.tokens.admin, "vst_render", {
      plugin: "Surge XT",
      preset: "pluck",
      notes: [{ note: 60, velocity: 110, start: 0, duration: 0.4 }],
      sampleRate: 44100,
      durationSec: 1.5,
      name: "test_pluck"
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const res = r.json.result;
    assert.equal(res.filename, "test_pluck.wav");
    assert.ok(res.asset && res.asset.kind === "audio", "imported into Audio Assets");
    const wav = readPcm16Wav(fs.readFileSync(res.path));
    assert.equal(wav.sampleRate, 44100);
    assert.equal(wav.channels, 2);
    assert.equal(wav.frames, 66150);
    assert.ok(Math.abs(wav.durationSec - 1.5) < 1e-6);
    assert.ok(wav.peak > 0.01, `non-silent (peak ${wav.peak})`);
    assert.ok(wav.rms > 0.001, `non-silent (rms ${wav.rms})`);
    assert.ok(Math.abs(wav.peak - res.peak) < 0.01, "sidecar peak matches independent read");
    const assets = await callAction(s.baseUrl, s.tokens.viewer, "list_assets");
    assert.ok(assets.json.result.assets.some((a) => a.name === "test_pluck.wav" && a.kind === "audio"));

    // 2. Beats + bpm: last note ends at beat 3.5 = 1.75 s @120 bpm, + 0.5 s tail = 2.25 s
    const b = await callAction(s.baseUrl, s.tokens.admin, "vst_render", {
      preset: "bass",
      bpm: 120,
      notes: [0, 1, 2, 3].map((i) => ({ note: 36, start: i, duration: 0.5 })),
      tailSec: 0.5,
      name: "test_bass_beats",
      importToAssets: false
    });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    const bw = readPcm16Wav(fs.readFileSync(b.json.result.path));
    assert.equal(bw.sampleRate, 48000);
    assert.ok(Math.abs(bw.durationSec - 2.25) < 0.01, `duration ${bw.durationSec}`);
    assert.ok(bw.peak > 0.01);
    assert.equal(b.json.result.asset, null);

    // 3. .mid file inside the project -> instrument (4 quarter notes @120 = 2 s + 1 s default tail)
    writeMidi(path.join(s.artifactsDir, "riff.mid"), [60, 64, 67, 72]);
    const m = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { preset: "lead", midiPath: "riff.mid", name: "test_midi" });
    assert.equal(m.status, 200, JSON.stringify(m.json));
    const mw = readPcm16Wav(fs.readFileSync(m.json.result.path));
    assert.ok(Math.abs(mw.durationSec - 3.0) < 0.02, `duration ${mw.durationSec}`);
    assert.ok(mw.peak > 0.01);

    // 4. Effect mode: run the pluck WAV through Surge XT Effects (Reverb 2) with a 1 s tail
    const e = await callAction(s.baseUrl, s.tokens.admin, "vst_render", {
      plugin: "Surge XT Effects",
      mode: "effect",
      inputPath: "test_pluck.wav",
      params: { fx_type: "Reverb 2" },
      tailSec: 1,
      name: "test_pluck_reverb"
    });
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal(e.json.result.applied.fx_type, "Reverb 2");
    const ew = readPcm16Wav(fs.readFileSync(e.json.result.path));
    assert.equal(ew.sampleRate, 44100);
    assert.ok(Math.abs(ew.durationSec - 2.5) < 0.01, `duration ${ew.durationSec}`);
    assert.ok(ew.peak > 0.005, `effect output non-silent (peak ${ew.peak})`);

    // 5. Instrument mode on an effect plugin is refused by the sidecar
    const bad = await callAction(s.baseUrl, s.tokens.admin, "vst_render", { plugin: "Surge XT Effects", mode: "instrument" });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /not an instrument/);

    // 6. Admin scan loads both bundles headless
    const scan = await callAction(s.baseUrl, s.tokens.admin, "vst_scan");
    assert.equal(scan.status, 200, JSON.stringify(scan.json));
    const byId = Object.fromEntries(scan.json.result.plugins.map((p) => [p.id, p]));
    assert.equal(byId["Surge XT"].isInstrument, true);
    assert.equal(byId["Surge XT Effects"].isEffect, true);
  } finally {
    await s.close();
  }
});
