import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { getTemplate } from "../src/templates/index.mjs";

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-lap5-test-"));
  const projectsDir = path.join(tmpDir, "projects");
  const toolsDir = path.join(tmpDir, "tools");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });
  const server = createServer({ projectsDir, toolsDir, ...extraOpts });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tokens = server.roleTokens;
  const close = async () => {
    await new Promise((r) => server.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { server, baseUrl, projectsDir, toolsDir, tokens, close };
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

test("Lap 5 P0 Security: Browser Play Stage isolated on credential-free previewServer (zero studio-origin loop.play)", async () => {
  const { server, close } = await startTempServer();
  try {
    assert.ok(server.previewBaseUrl, "previewBaseUrl must be active");

    // 1. play-stage.html served from credential-free preview origin with strict CSP
    const res = await fetch(`${server.previewBaseUrl}/play-stage.html`);
    assert.equal(res.status, 200);
    const csp = res.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("sandbox allow-scripts"), `Expected sandbox allow-scripts CSP, got: ${csp}`);
    assert.ok(csp.includes("connect-src 'none'"), `Expected connect-src 'none' CSP, got: ${csp}`);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const html = await res.text();
    assert.ok(html.includes("<!doctype html>"));

    // 2. Wrong preview key rejected (401); POST rejected (405)
    const badKey = await fetch(`${server.previewOrigin}/preview-box/wrong-key/play-stage.html`);
    assert.equal(badKey.status, 401);
    const badMethod = await fetch(`${server.previewBaseUrl}/play-stage.html`, { method: "POST" });
    assert.equal(badMethod.status, 405);

    // 3. Static invariant: Studio browser UI never runs loop.play() or loop.step() on authenticated origin
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const clientJs = fs.readFileSync(path.join(root, "public", "app.mjs"), "utf8");
    const indexHtml = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
    assert.equal(/\bloop\.play\s*\(/.test(clientJs), false, "public/app.mjs must NOT call loop.play() on Studio origin");
    assert.equal(/\bloop\.step\s*\(/.test(clientJs), false, "public/app.mjs must NOT call loop.step() on Studio origin");
    assert.ok(indexHtml.includes('id="stage-play-iframe"'));
    assert.ok(indexHtml.includes('sandbox="allow-scripts"'));
  } finally {
    await close();
  }
});

test("Lap 5 P1 Fixes: Server reset restores pre-play snapshot & Paste Bridge exposes Lap 3-5 builder actions", async () => {
  const { server, baseUrl, tokens, close } = await startTempServer();
  try {
    // 1. Snapshot reset verification: load platformer, record initial player Y, step 15 frames (gravity moves player), reset -> exact restore
    const loadRes = await callAction(baseUrl, tokens.builder, "load_template", { id: "platformer" });
    assert.equal(loadRes.status, 200);
    const before = (await callAction(baseUrl, tokens.builder, "get_scene")).json.result.scene;
    const playerBefore = before.entities.find((e) => e.id === "player" || (e.tags || []).includes("player"));
    assert.ok(playerBefore, "platformer must have player entity");

    // Lift player slightly off the floor so gravity visibly moves them during step
    await callAction(baseUrl, tokens.builder, "update_entity", {
      id: playerBefore.id,
      patch: { transform: { ...playerBefore.transform, y: 120 } }
    });

    const stepRes = await callAction(baseUrl, tokens.builder, "step", { frames: 15 });
    assert.equal(stepRes.status, 200);
    const during = (await callAction(baseUrl, tokens.builder, "get_scene")).json.result.scene;
    const playerDuring = during.entities.find((e) => e.id === playerBefore.id);
    assert.ok(playerDuring.transform.y > 120, `Expected player to fall under gravity, got y=${playerDuring.transform.y}`);

    const resetRes = await callAction(baseUrl, tokens.builder, "reset");
    assert.equal(resetRes.status, 200);
    const after = (await callAction(baseUrl, tokens.builder, "get_scene")).json.result.scene;
    const playerAfter = after.entities.find((e) => e.id === playerBefore.id);
    assert.equal(playerAfter.transform.y, 120, `Expected reset() to restore pre-play snapshot y=120, got ${playerAfter.transform.y}`);

    // 2. Paste Bridge exposes Lap 3-5 builder actions & executes them cleanly
    const pbSession = server.pasteBridge.createSession({ lane: "game", goal: "Generate shape and export to Godot" });
    const handle = pbSession.session.handle;
    assert.ok(pbSession.pasteBlock.includes("shape_generate"));
    assert.ok(pbSession.pasteBlock.includes("photoshoot_render"));
    assert.ok(pbSession.pasteBlock.includes("engine_export_godot"));
    assert.ok(pbSession.pasteBlock.includes("engine_export_unity"));
    assert.ok(pbSession.pasteBlock.includes("recorder_start"));

    const reply = "```json\n" + JSON.stringify({
      protocol: "gamecraft-paste/v1",
      handle,
      seq: 1,
      calls: [
        { action: "shape_generate", params: { kind: "3d", shape: "gear", name: "pb_gear" } },
        { action: "engine_export_godot", params: { name: "pb_godot_demo" } }
      ]
    }) + "\n```";
    const turn = await server.pasteBridge.submit(reply, { expectedHandle: handle });
    assert.equal(turn.ok, true, `Paste Bridge turn failed: ${JSON.stringify(turn)}`);
    assert.equal(turn.results.length, 2);
    assert.equal(turn.results[0].ok, true);
    assert.equal(turn.results[1].ok, true);
  } finally {
    await close();
  }
});

test("Lap 5 P2 External Engines: Godot 4 (MIT) & Unity exporters, RBAC, zero role drift & platformer SHA", async () => {
  const { server, baseUrl, tokens, close } = await startTempServer();
  try {
    // 1. Engine status endpoint & action
    const stRes = await fetch(`${baseUrl}/api/engines/status`, {
      headers: { Authorization: `Bearer ${tokens.viewer}` }
    });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.ok(stJson.engines.engines.some((e) => e.id === "godot" && e.downloadUrl === "https://godotengine.org/download/"));
    assert.ok(stJson.engines.engines.some((e) => e.id === "unity" && e.downloadUrl === "https://unity.com/download"));

    // Viewer denied export actions (403)
    assert.equal((await callAction(baseUrl, tokens.viewer, "engine_export_godot")).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "engine_export_unity")).status, 403);

    // 2. Seed a 2D SVG sprite and a 3D STL model so both get packaged into the exports
    await callAction(baseUrl, tokens.builder, "shape_generate", { kind: "2d", shape: "shield", name: "hero_shield" });
    await callAction(baseUrl, tokens.builder, "shape_generate", { kind: "3d", shape: "column", name: "temple_col" });

    // 3. Export -> Godot 4 project
    const godot = await callAction(baseUrl, tokens.builder, "engine_export_godot", { name: "demo_platformer" });
    assert.equal(godot.status, 200);
    const gr = godot.json.result;
    assert.equal(gr.engine, "godot");
    assert.ok(fs.existsSync(gr.projectFile));
    assert.ok(fs.existsSync(gr.mainScene));
    assert.ok(fs.readFileSync(gr.projectFile, "utf8").includes('run/main_scene="res://scenes/Main.tscn"'));
    const tscnText = fs.readFileSync(gr.mainScene, "utf8");
    assert.ok(tscnText.includes('[node name="Main" type="Node2D"]'));
    assert.ok(tscnText.includes("size = Vector2(1280, 64)"), "Expected real ground collider dimensions in Main.tscn");
    assert.ok(gr.scripts.length >= 1);
    assert.ok(gr.assets.sprites.includes("hero_shield.svg"));
    assert.ok(gr.assets.models.includes("temple_col.stl"));

    // 4. Export -> Unity handoff package
    const unity = await callAction(baseUrl, tokens.builder, "engine_export_unity", { name: "demo_platformer" });
    assert.equal(unity.status, 200);
    const ur = unity.json.result;
    assert.equal(ur.engine, "unity");
    assert.ok(fs.existsSync(ur.manifestPath));
    assert.ok(fs.existsSync(ur.importerPath));
    const uManifest = JSON.parse(fs.readFileSync(ur.manifestPath, "utf8"));
    assert.ok(uManifest.entities.some((e) => e.width === 1280 && e.height === 64));
    assert.ok(fs.readFileSync(ur.importerPath, "utf8").includes('[MenuItem("GameCraft/Import Scene")]'));
    assert.ok(ur.assets.sprites.includes("hero_shield.svg"));
    assert.ok(ur.assets.models.includes("temple_col.stl"));

    // 5. Zero DEFAULT_ACTION_ROLES drift across all registered actions
    for (const def of server.registry.list()) {
      assert.ok(
        Array.isArray(DEFAULT_ACTION_ROLES[def.name]),
        `Missing DEFAULT_ACTION_ROLES entry for action "${def.name}"`
      );
    }

    // 6. Pristine platformer export SHA unchanged
    const html = buildStandaloneHtml(getTemplate("platformer"));
    const sha = crypto.createHash("sha256").update(html).digest("hex");
    assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");
  } finally {
    await close();
  }
});
