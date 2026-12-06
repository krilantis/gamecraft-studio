import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import { buildDockerClientEnv } from "../server/sandbox-sim.mjs";
import { scrubSecrets } from "../server/data-factory.mjs";
import { getTemplate } from "../src/templates/index.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";

function makeMinimalWavBase64() {
  // Valid 44-byte RIFF/WAVE PCM header + 4 bytes of silence
  const buf = Buffer.alloc(48);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(40, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(4, 40);
  return `data:audio/wav;base64,${buf.toString("base64")}`;
}

async function bootStudio(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-lap12-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  const toolsDir = path.join(tmpDir, "tools");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });

  const server = createServer({
    projectsDir,
    assetsDir,
    toolsDir,
    apiToken: "tok-admin-secret-999",
    builderToken: "tok-builder-secret-888",
    gatekeeperToken: "tok-gate-secret-777",
    viewerToken: "tok-view-secret-666",
    ...extraOpts
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const hdr = (tok) => ({ "Content-Type": "application/json", Authorization: `Bearer ${tok}` });

  return {
    tmpDir,
    projectsDir,
    assetsDir,
    toolsDir,
    server,
    baseUrl,
    hdr,
    async cleanup() {
      await new Promise((r) => server.close(() => r()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test("Lap 1: P0 fleet_install fails closed by default on missing checksums, fleet_check_updates is read-only with pin support, Docker env strips secrets, & previewPublicOrigin works", async () => {
  const mockBin = Buffer.from("#!/bin/sh\necho ok\n", "utf8");
  const mockSha = crypto.createHash("sha256").update(mockBin).digest("hex");
  let latestTag = "v1.0.0";
  let includeChecksums = false;

  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("/releases/latest")) {
      const assets = [
        { name: "ferrite-cli-linux-x86_64", size: mockBin.length, browser_download_url: "https://mock.local/dl/ferrite" }
      ];
      if (includeChecksums) {
        assets.push({ name: "SHA256SUMS.txt", size: 120, browser_download_url: "https://mock.local/dl/SHA256SUMS.txt" });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ tag_name: latestTag, html_url: `https://mock.local/releases/${latestTag}`, assets })
      };
    }
    if (s.endsWith("/SHA256SUMS.txt")) {
      const txt = Buffer.from(`${mockSha}  ferrite-cli-linux-x86_64\n`, "utf8");
      return { ok: true, status: 200, arrayBuffer: async () => txt.buffer.slice(txt.byteOffset, txt.byteOffset + txt.byteLength) };
    }
    if (s.endsWith("/ferrite")) {
      return { ok: true, status: 200, arrayBuffer: async () => mockBin.buffer.slice(mockBin.byteOffset, mockBin.byteOffset + mockBin.byteLength) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const ctx = await bootStudio({
    fleetInstallerOptions: { fetchImpl: mockFetch, platform: "linux", arch: "x64" },
    previewPublicOrigin: "https://preview.tailnet.ts.net:4174",
    authRateLimitMax: 5
  });

  try {
    // 1. P0 regression proof: omitting requireChecksums via fleet_install API MUST fail closed when SHA256SUMS.txt is absent
    const failClosed = await (await fetch(`${ctx.baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers: ctx.hdr("tok-admin-secret-999"),
      body: JSON.stringify({ apps: ["ferrite"], includeWasm: false, includeSource: false })
    })).json();
    assert.equal(failClosed.ok, true);
    assert.equal(failClosed.result.failed, 1);
    assert.match(failClosed.result.results[0].error, /Missing required SHA-256/i);

    // 2. With valid SHA256SUMS.txt, fleet_install succeeds cleanly
    includeChecksums = true;
    const okInstall = await (await fetch(`${ctx.baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers: ctx.hdr("tok-admin-secret-999"),
      body: JSON.stringify({ apps: ["ferrite"], includeWasm: false, includeSource: false })
    })).json();
    assert.equal(okInstall.result.succeeded, 1);
    assert.equal(okInstall.result.failed, 0);

    // 3. Read-only fleet_check_updates detects upstream v1.0.0 -> v1.1.0 WITHOUT auto-installing
    latestTag = "v1.1.0";
    const upd = await (await fetch(`${ctx.baseUrl}/api/agent/actions/fleet_check_updates`, {
      method: "POST",
      headers: ctx.hdr("tok-view-secret-666"),
      body: JSON.stringify({})
    })).json();
    assert.equal(upd.ok, true);
    assert.equal(upd.result.autoApplied, false);
    assert.equal(upd.result.updatesAvailable, 1);
    assert.equal(upd.result.items[0].installedTag, "v1.0.0");
    assert.equal(upd.result.items[0].latestTag, "v1.1.0");

    // Pinning an app suppresses updates so custom local builds aren't overwritten
    ctx.server.craftFleet.installer.setAppPinned("ferrite", true);
    const updPinned = await ctx.server.craftFleet.installer.checkUpdates();
    assert.equal(updPinned.updatesAvailable, 0);
    assert.equal(updPinned.items[0].pinned, true);

    // 4. previewPublicOrigin advertised accurately on /api/auth/status
    const st = await (await fetch(`${ctx.baseUrl}/api/auth/status`, {
      headers: { Authorization: "Bearer tok-view-secret-666" }
    })).json();
    assert.equal(st.previewOrigin, "https://preview.tailnet.ts.net:4174");
    assert.ok(st.previewBaseUrl.startsWith("https://preview.tailnet.ts.net:4174/preview-box/"));

    // 5. buildDockerClientEnv preserves DOCKER_HOST/XDG_RUNTIME_DIR while stripping secrets
    const dEnv = buildDockerClientEnv({
      PATH: "/usr/bin",
      DOCKER_HOST: "unix:///run/user/1000/docker.sock",
      XDG_RUNTIME_DIR: "/run/user/1000",
      GAMECRAFT_API_TOKEN: "super-secret",
      NVIDIA_API_KEY: "nvapi-secret"
    });
    assert.equal(dEnv.DOCKER_HOST, "unix:///run/user/1000/docker.sock");
    assert.equal(dEnv.XDG_RUNTIME_DIR, "/run/user/1000");
    assert.equal(dEnv.GAMECRAFT_API_TOKEN, undefined);
    assert.equal(dEnv.NVIDIA_API_KEY, undefined);

    // 6. DEFAULT_ACTION_ROLES has zero drift against live registered actions
    const regNames = ctx.server.registry.list().map((a) => a.name);
    for (const name of regNames) {
      assert.ok(DEFAULT_ACTION_ROLES[name], `Registered action "${name}" missing from DEFAULT_ACTION_ROLES`);
    }
    assert.ok(DEFAULT_ACTION_ROLES.blender_run_script);
    assert.ok(DEFAULT_ACTION_ROLES.blender_bake_spritesheet);
    assert.ok(DEFAULT_ACTION_ROLES.pixelcraft_commands);

    // 7. Auth rate limiting returns 429 after repeated bad tokens
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${ctx.baseUrl}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "wrong-token" })
      });
      assert.equal(bad.status, 401);
    }
    const throttled = await fetch(`${ctx.baseUrl}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "wrong-token" })
    });
    assert.equal(throttled.status, 429);
  } finally {
    await ctx.cleanup();
  }
});

test("Lap 1: Hardened distinct QA gates (web_bundle offline, audio_assets magic bytes, export_html self-containment, signed full_pass receipt) & pristine platformer SHA", async () => {
  // Confirm pristine platformer export SHA invariant untouched
  const sha = crypto.createHash("sha256").update(buildStandaloneHtml(getTemplate("platformer"))).digest("hex");
  assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");

  const ctx = await bootStudio();
  try {
    // 1. web_bundle passes offline even when chromeBin === false, whereas web_responsive returns NOT_RUN
    const wb = await ctx.server.qaSuite.runGate({ gate: "web_bundle", chromeBin: false });
    assert.equal(wb.verdict, "PASS");
    const wr = await ctx.server.qaSuite.runGate({ gate: "web_responsive", chromeBin: false });
    assert.equal(wr.verdict, "NOT_RUN");

    // 2. audio_assets FAILS on corrupt fake audio clip, then PASSES on valid RIFF/WAVE clip
    ctx.server.session.world.addAsset({
      id: "fake_audio",
      name: "fake.wav",
      kind: "audio",
      src: `data:audio/wav;base64,${Buffer.from("NOT_A_WAV_FILE").toString("base64")}`
    });
    const badAudio = await ctx.server.qaSuite.runGate({ gate: "audio_assets" });
    assert.equal(badAudio.verdict, "FAIL");
    assert.ok(badAudio.findings.some((f) => /header signature/i.test(f)));

    ctx.server.session.world.scene.assets = [];
    ctx.server.session.world.addAsset({
      id: "real_wav",
      name: "beep.wav",
      kind: "audio",
      src: makeMinimalWavBase64()
    });
    const goodAudio = await ctx.server.qaSuite.runGate({ gate: "audio_assets" });
    assert.equal(goodAudio.verdict, "PASS");

    // 3. export_html catches un-inlined external sprite URLs
    ctx.server.session.world.spawn({
      id: "ext_sprite_ent",
      name: "ExtSprite",
      transform: { x: 10, y: 10, w: 32, h: 32 },
      sprite: { kind: "image", src: "https://example.com/unbundled.png" }
    });
    const expFail = await ctx.server.qaSuite.runGate({ gate: "export_html" });
    assert.equal(expFail.verdict, "FAIL");
    assert.ok(expFail.findings.some((f) => /self-containment/i.test(f)));
    ctx.server.session.world.destroy("ext_sprite_ent");

    // 4. full_pass returns signed Gatule schema_version: 1 receipt persisted in ledger
    const full = await ctx.server.qaSuite.runGate({ gate: "full_pass" });
    assert.equal(full.schema_version, 1);
    assert.equal(full.gate_id, "full_pass");
    assert.match(full.receipt_id, /^qa_suite_/);
    assert.match(full.ledger_hmac, /^[a-f0-9]{64}$/);
  } finally {
    await ctx.cleanup();
  }
});

test("Lap 2: Clean Data Factory live recording, secret scrubbing, headless teacher FAIL->repair->PASS rollout, RBAC, & SHA-256 dataset bundle packaging", async () => {
  // Spin up a local mock OpenAI-compatible teacher LLM (simulating Nemotron NIM):
  // - Round 1 writes a broken 5000px overflow page -> independent QA fails
  // - Round 2 sees the QA findings and writes a clean responsive page -> independent QA passes!
  let llmCallCount = 0;
  const mockTeacher = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const msgs = body.messages || [];
      const lastMsg = msgs[msgs.length - 1];
      llmCallCount += 1;

      // If last message is a tool result, finish this round cleanly
      if (lastMsg?.role === "tool") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Updated index.html and ready for QA." } }]
        }));
        return;
      }

      const sawFailure = msgs.some((m) => typeof m.content === "string" && /returned FAIL/i.test(m.content));
      const html = sawFailure
        ? '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font-family:monospace;max-width:100%;}</style></head><body><h1>Fixed Clean App</h1><p>Zero overflow.</p></body></html>'
        : '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>.wide{width:5000px;height:30px;}</style></head><body><div class="wide">Broken</div></body></html>';

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: `tc_${llmCallCount}`,
              type: "function",
              function: {
                name: "webapp_write_file",
                arguments: JSON.stringify({ path: "index.html", content: html })
              }
            }]
          }
        }]
      }));
    });
  });

  await new Promise((r) => mockTeacher.listen(0, "127.0.0.1", r));
  const teacherUrl = `http://127.0.0.1:${mockTeacher.address().port}/v1/chat/completions`;

  const ctx = await bootStudio();
  try {
    // 1. Secret scrubber strips bearer tokens, API keys, host paths, and custom secrets
    const scrubbed = scrubSecrets(
      { authorization: "Bearer nvapi_secret12345678", note: "File /home/bobby/secret and tok-admin-secret-999" },
      ["tok-admin-secret-999"]
    );
    assert.equal(scrubbed.authorization, "[REDACTED]");
    assert.ok(!scrubbed.note.includes("tok-admin-secret-999"));
    assert.ok(!scrubbed.note.includes("/home/bobby"));

    // 2. RBAC: builder cannot export or run batch; .data-factory blocked from /api/projects
    const bExp = await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_export`, {
      method: "POST",
      headers: ctx.hdr("tok-builder-secret-888"),
      body: "{}"
    });
    assert.equal(bExp.status, 403);

    const bBatch = await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_run_batch`, {
      method: "POST",
      headers: ctx.hdr("tok-builder-secret-888"),
      body: JSON.stringify({ dryRun: true })
    });
    assert.equal(bBatch.status, 403);

    const gBatch = await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_run_batch`, {
      method: "POST",
      headers: ctx.hdr("tok-gate-secret-777"),
      body: JSON.stringify({ dryRun: true })
    });
    assert.equal(gBatch.status, 403);

    const hiddenProj = await fetch(`${ctx.baseUrl}/api/projects/.data-factory`, {
      headers: { Authorization: "Bearer tok-admin-secret-999" }
    });
    assert.equal(hiddenProj.status, 400);

    // 3. Headless teacher batch: Round 1 FAIL (5000px overflow) -> Round 2 repair PASS -> packaged SHA-256 bundle
    const batchRes = await (await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_run_batch`, {
      method: "POST",
      headers: ctx.hdr("tok-admin-secret-999"),
      body: JSON.stringify({
        brainUrl: teacherUrl,
        brainKey: "nvapi_test_secret_key_99999",
        brainModel: "nvidia/nemotron-3-nano",
        teacherLicense: "NVIDIA-Nemotron-Open-Model-License",
        maxRepairs: 2,
        bundleName: "nemotron_smoke",
        tasks: [{
          id: "fix_mobile_card",
          lane: "web-db",
          requiredGate: "web_responsive",
          goal: "Build a clean responsive card page in index.html."
        }]
      })
    })).json();

    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.result.passed, 1);
    assert.equal(batchRes.result.repairs, 1);
    assert.equal(batchRes.result.episodes[0].initial_verdict, "FAIL");
    assert.equal(batchRes.result.episodes[0].final_verdict, "PASS");

    // 4. Verify packaged dataset files, zero secret leakage, DPO pair, skill file, and SHA256SUMS.txt
    const bundleDir = batchRes.result.bundle.outDir;
    const sftRaw = fs.readFileSync(path.join(bundleDir, "sft_pass.jsonl"), "utf8").trim();
    const dpoRaw = fs.readFileSync(path.join(bundleDir, "dpo_repairs.jsonl"), "utf8").trim();
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, "manifest.json"), "utf8"));
    const sumsRaw = fs.readFileSync(path.join(bundleDir, "SHA256SUMS.txt"), "utf8").trim();

    assert.equal(manifest.counts.sft_pass_records, 1);
    assert.equal(manifest.counts.dpo_repair_pairs, 1);
    assert.equal(manifest.counts.skills_distilled, 1);
    assert.equal(manifest.provenance.teacher_models["nvidia/nemotron-3-nano"], 1);
    assert.equal(manifest.provenance.teacher_licenses["NVIDIA-Nemotron-Open-Model-License"], 1);

    // Zero secret leaks anywhere in SFT or DPO
    assert.ok(!sftRaw.includes("nvapi_test_secret_key_99999"));
    assert.ok(!dpoRaw.includes("nvapi_test_secret_key_99999"));
    assert.ok(!sftRaw.includes("tok-admin-secret-999"));

    const dpoRow = JSON.parse(dpoRaw.split("\n")[0]);
    assert.ok(dpoRow.rejected.qa_findings.some((f) => /overflow/i.test(f)));
    assert.equal(dpoRow.chosen.calls[0].action, "webapp_write_file");

    // Verify every SHA-256 line in SHA256SUMS.txt matches disk bytes
    for (const line of sumsRaw.split("\n")) {
      const [expectedHash, relPath] = line.split("  ");
      const actualHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(bundleDir, relPath))).digest("hex");
      assert.equal(actualHash, expectedHash, `Checksum mismatch for ${relPath}`);
    }

    // 5. Live interactive session recording via data_factory_record
    const recStart = await (await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_record`, {
      method: "POST",
      headers: ctx.hdr("tok-builder-secret-888"),
      body: JSON.stringify({ mode: "start", goal: "Define DESIGN.md tokens", requiredGate: "design_tokens", teacherModel: "human", teacherLicense: "MIT" })
    })).json();
    assert.equal(recStart.ok, true);
    assert.equal(recStart.result.recording, true);

    await fetch(`${ctx.baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers: ctx.hdr("tok-builder-secret-888"),
      body: JSON.stringify({ content: "# Palette\nPrimary: #34d399\nAccent: #38bdf8" })
    });
    await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gate-secret-777"),
      body: JSON.stringify({ gate: "design_tokens" })
    });
    const recStop = await (await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_record`, {
      method: "POST",
      headers: ctx.hdr("tok-builder-secret-888"),
      body: JSON.stringify({ mode: "stop" })
    })).json();
    assert.equal(recStop.result.saved, true);
    assert.equal(recStop.result.episode.final_verdict, "PASS");

    // Gatekeeper can package bundle cleanly (2 distinct PASS episodes)
    const expOut = await (await fetch(`${ctx.baseUrl}/api/agent/actions/data_factory_export`, {
      method: "POST",
      headers: ctx.hdr("tok-gate-secret-777"),
      body: JSON.stringify({ bundleName: "gatekeeper_export" })
    })).json();
    assert.equal(expOut.ok, true);
    assert.equal(expOut.result.manifest.counts.sft_pass_records, 2);
  } finally {
    await new Promise((r) => mockTeacher.close(() => r()));
    await ctx.cleanup();
  }
});
