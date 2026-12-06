import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import { buildSrtFromBeats } from "../server/studio-recorder.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { getTemplate } from "../src/templates/index.mjs";

// Minimal valid 1x1 transparent PNG
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_B64}`;

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-recorder-test-"));
  const projectsDir = path.join(tmpDir, "projects");
  fs.mkdirSync(projectsDir, { recursive: true });
  const server = createServer({
    projectsDir,
    ...extraOpts
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tokens = server.roleTokens;
  const close = async () => {
    await new Promise((r) => server.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { server, baseUrl, projectsDir, tokens, close };
}

async function callAction(baseUrl, token, action, body = {}) {
  const res = await fetch(`${baseUrl}/api/agent/actions/${action}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test("Lap 3 Recorder: full timelapse + QA FAIL->PASS beats + 3D dataUrl + headless CDP web_cdp + captions.srt", async () => {
  const { server, baseUrl, projectsDir, tokens, close } = await startTempServer();
  try {
    // Verify status route
    const stRes = await fetch(`${baseUrl}/api/recorder/status`, {
      headers: { Authorization: `Bearer ${tokens.viewer}` }
    });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.ok, true);
    assert.equal(stJson.recorder.recording, false);

    // 1. Start timelapse session as builder
    const start = await callAction(baseUrl, tokens.builder, "recorder_start", {
      title: "Build Timelapse Demo",
      aspect: "16:9",
      fps: 2,
      autoCaptureBeats: true
    });
    assert.equal(start.status, 200);
    assert.equal(start.json.ok, true);
    assert.equal(start.json.result.recording, true);
    assert.equal(start.json.result.width, 1280);
    assert.equal(start.json.result.height, 720);

    // 2. Execute builder commands + QA FAIL -> repair -> PASS beats
    const designRes = await callAction(baseUrl, tokens.builder, "set_design_md", {
      content: "# Recorder Test\nBuild a clean web card and verify QA."
    });
    assert.equal(designRes.status, 200);

    // Write intentionally broken web HTML (references missing stylesheet) -> web_bundle FAIL
    const badWeb = await callAction(baseUrl, tokens.builder, "webapp_write_file", {
      path: "index.html",
      content: '<!doctype html><html><head><link rel="stylesheet" href="./missing-style.css"></head><body><h1>Broken</h1></body></html>'
    });
    assert.equal(badWeb.status, 200);

    const qaFail = await callAction(baseUrl, tokens.gatekeeper, "qa_run_gate", {
      gate: "web_bundle"
    });
    assert.equal(qaFail.status, 200);
    assert.equal(qaFail.json.result.verdict, "FAIL");

    // Repair web HTML -> web_bundle PASS
    const goodWeb = await callAction(baseUrl, tokens.builder, "webapp_write_file", {
      path: "index.html",
      content: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fixed</title></head><body style="background:#070b09;color:#34d399"><h1>Fixed!</h1></body></html>'
    });
    assert.equal(goodWeb.status, 200);

    const qaPass = await callAction(baseUrl, tokens.gatekeeper, "qa_run_gate", {
      gate: "web_bundle"
    });
    assert.equal(qaPass.status, 200);
    assert.equal(qaPass.json.result.verdict, "PASS");

    // 3. Capture Frame 1 via dataUrl (simulates 3D->2D turntable capture)
    const cap1 = await callAction(baseUrl, tokens.builder, "recorder_capture", {
      source: "dataUrl",
      imageDataUrl: TINY_PNG_DATA_URL,
      label: "angle_0deg",
      caption: "3D -> 2D Photoshoot: hero_mech (0 deg)"
    });
    assert.equal(cap1.status, 200);
    assert.equal(cap1.json.result.frameCount, 1);
    assert.equal(cap1.json.result.frame.width, 1);
    assert.equal(cap1.json.result.frame.height, 1);

    // 4. Capture Frame 2 via headless Chrome CDP web_cdp if Chrome is installed
    let expectedFrames = 1;
    if (stJson.recorder.chromeAvailable) {
      const cap2 = await callAction(baseUrl, tokens.builder, "recorder_capture", {
        source: "web_cdp",
        label: "web_fixed_cdp",
        caption: "Headless CDP screenshot after QA PASS"
      });
      assert.equal(cap2.status, 200, `Expected CDP capture 200, got ${JSON.stringify(cap2.json)}`);
      assert.equal(cap2.json.result.frameCount, 2);
      assert.equal(cap2.json.result.frame.width, 1280);
      assert.equal(cap2.json.result.frame.height, 720);
      expectedFrames = 2;
    }

    // 5. Stop & finalize session (timeline.json + captions.srt)
    const stop = await callAction(baseUrl, tokens.builder, "recorder_stop", {
      render: true,
      format: "mp4"
    });
    assert.equal(stop.status, 200);
    assert.equal(stop.json.ok, true);
    const res = stop.json.result;
    assert.equal(res.recording, false);
    assert.equal(res.session.frameCount, expectedFrames);
    assert.ok(res.dir.startsWith(path.join(projectsDir, ".recordings")));
    assert.ok(fs.existsSync(res.timelinePath));
    assert.ok(fs.existsSync(res.captionsPath));
    assert.ok(fs.existsSync(path.join(res.dir, "frames", "0001.png")));
    if (expectedFrames === 2) {
      const frame2Buf = fs.readFileSync(path.join(res.dir, "frames", "0002.png"));
      assert.equal(frame2Buf.subarray(0, 4).toString("hex"), "89504e47");
    }

    const timeline = JSON.parse(fs.readFileSync(res.timelinePath, "utf8"));
    assert.ok(timeline.beats.some((b) => b.kind === "command" && b.action === "set_design_md"));
    assert.ok(timeline.beats.some((b) => b.kind === "qa_verdict" && b.verdict === "FAIL"));
    assert.ok(timeline.beats.some((b) => b.kind === "qa_verdict" && b.verdict === "PASS"));
    assert.ok(timeline.suggestedFfmpegCommand.includes("ffmpeg"));

    const srt = fs.readFileSync(res.captionsPath, "utf8");
    assert.match(srt, /\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/);
    assert.ok(srt.includes("QA GATE [web_bundle]: FAIL"));
    assert.ok(srt.includes("QA GATE [web_bundle]: PASS"));
    assert.ok(srt.includes("3D -> 2D Photoshoot: hero_mech (0 deg)"));

    // Verify zero DEFAULT_ACTION_ROLES drift across all registered actions
    for (const def of server.registry.list()) {
      assert.ok(
        Array.isArray(DEFAULT_ACTION_ROLES[def.name]),
        `Missing DEFAULT_ACTION_ROLES entry for action "${def.name}"`
      );
    }
  } finally {
    await close();
  }
});

test("Lap 3 Recorder Adversarial: RBAC denial, bad PNG, >4 MiB frame, conflict, protected .recordings & platformer SHA", async () => {
  const { baseUrl, tokens, close } = await startTempServer();
  try {
    // 1. Viewer can read status but is denied start/capture/stop
    const vStatus = await callAction(baseUrl, tokens.viewer, "recorder_status");
    assert.equal(vStatus.status, 200);
    const vStart = await callAction(baseUrl, tokens.viewer, "recorder_start", { title: "nope" });
    assert.equal(vStart.status, 403);
    const vCap = await callAction(baseUrl, tokens.viewer, "recorder_capture", { imageDataUrl: TINY_PNG_DATA_URL });
    assert.equal(vCap.status, 403);
    const vStop = await callAction(baseUrl, tokens.viewer, "recorder_stop");
    assert.equal(vStop.status, 403);

    // 2. Capture without active session -> 400
    const noActive = await callAction(baseUrl, tokens.builder, "recorder_capture", {
      source: "dataUrl",
      imageDataUrl: TINY_PNG_DATA_URL
    });
    assert.equal(noActive.status, 400);

    // 3. Start session then attempt double start -> 409
    const s1 = await callAction(baseUrl, tokens.builder, "recorder_start", { title: "adv_test" });
    assert.equal(s1.status, 200);
    const s2 = await callAction(baseUrl, tokens.builder, "recorder_start", { title: "adv_dup" });
    assert.equal(s2.status, 409);

    // 4. Non-PNG dataUrl prefix -> 400
    const badPrefix = await callAction(baseUrl, tokens.builder, "recorder_capture", {
      source: "dataUrl",
      imageDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    });
    assert.equal(badPrefix.status, 400);

    // 5. Fake PNG signature bytes -> 400
    const fakeSig = await callAction(baseUrl, tokens.builder, "recorder_capture", {
      source: "dataUrl",
      imageDataUrl: `data:image/png;base64,${Buffer.from("NOT_A_REAL_PNG_FILE_AT_ALL_0123456789").toString("base64")}`
    });
    assert.equal(fakeSig.status, 400);

    // 6. Oversized (>4 MiB) PNG frame -> 413
    const hugeBuf = Buffer.alloc(4 * 1024 * 1024 + 64, 0x41);
    const hugeRes = await callAction(baseUrl, tokens.builder, "recorder_capture", {
      source: "dataUrl",
      imageDataUrl: `data:image/png;base64,${hugeBuf.toString("base64")}`
    });
    assert.equal(hugeRes.status, 413);

    // Clean stop
    const stopRes = await callAction(baseUrl, tokens.builder, "recorder_stop");
    assert.equal(stopRes.status, 200);

    // 7. Protected .recordings directory cannot be read/written via /api/projects/.recordings
    const projGet = await fetch(`${baseUrl}/api/projects/.recordings`, {
      headers: { Authorization: `Bearer ${tokens.admin}` }
    });
    assert.equal(projGet.status, 400);

    // 8. Pure SRT builder sanity check
    const srt = buildSrtFromBeats([
      { offsetMs: 0, caption: "Step one" },
      { offsetMs: 2500, caption: "Step two\nline break" }
    ]);
    assert.ok(srt.includes("00:00:00,000 --> 00:00:02,450"));
    assert.ok(srt.includes("Step two line break"));

    // 9. Pristine platformer export SHA invariant
    const html = buildStandaloneHtml(getTemplate("platformer"));
    const sha = crypto.createHash("sha256").update(html).digest("hex");
    assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");
  } finally {
    await close();
  }
});
