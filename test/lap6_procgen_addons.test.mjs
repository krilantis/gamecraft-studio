import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import {
  generatePixelSprite,
  generateProceduralMap,
  generateProceduralSfx,
  generateSeamlessTexture
} from "../server/procgen-kit.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { getTemplate } from "../src/templates/index.mjs";

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-lap6-test-"));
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

test("Lap 6 Pure-JS Determinism: seeded pixel sprites, WAV SFX, seamless textures + normal maps & BFS-verified solvable maps", () => {
  // 1. Seeded sprite determinism (identical seed -> byte-identical PNG & sheet)
  const s1 = generatePixelSprite({ archetype: "hero", palette: "emerald", seed: 42, scale: 2, frames: 4 });
  const s2 = generatePixelSprite({ archetype: "hero", palette: "emerald", seed: 42, scale: 2, frames: 4 });
  assert.ok(s1.heroPng.equals(s2.heroPng), "Same seed must produce byte-identical sprite PNG");
  assert.ok(s1.sheetPng.equals(s2.sheetPng), "Same seed must produce byte-identical 4-frame sheet");
  assert.equal(s1.heroPng.subarray(0, 4).toString("hex"), "89504e47");
  assert.equal(s1.sheetPng.readUInt32BE(16), 32 * 4);
  assert.equal(s1.sheetPng.readUInt32BE(20), 32);

  // 2. Real RIFF/WAVE PCM WAV header
  const sfx = generateProceduralSfx({ preset: "laser", seed: 7 });
  assert.equal(sfx.wavBuffer.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(sfx.wavBuffer.subarray(8, 12).toString("ascii"), "WAVE");
  assert.ok(sfx.wavBuffer.length > 2000);

  // 3. Seamless texture + normal map PNGs
  const tex = generateSeamlessTexture({ style: "brick", size: 64, seed: 99, includeNormalMap: true });
  assert.equal(tex.albedoPng.readUInt32BE(16), 64);
  assert.equal(tex.normalPng.readUInt32BE(16), 64);

  // 4. Solvable dungeon, cave, and overworld maps (BFS path verified > 0)
  for (const mode of ["dungeon", "cave", "overworld"]) {
    const m = generateProceduralMap({ mode, width: 24, height: 14, seed: 2026 });
    assert.equal(m.solvable, true, `${mode} map must be BFS-solvable`);
    assert.ok(m.shortestPathLength > 0);
    assert.equal(m.previewPng.subarray(0, 4).toString("hex"), "89504e47");
  }
});

test("Lap 6 End-to-End: proc_sprite/sfx/texture/map API + audio QA PASS + live playable dungeon + Paste Bridge + SpriteBooth bridge", async () => {
  // Set up a mock local SpriteBooth output directory
  const sbTmp = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-sb-mock-"));
  const sbOut = path.join(sbTmp, "output");
  fs.mkdirSync(sbOut, { recursive: true });
  const mockSprite = generatePixelSprite({ archetype: "slime", palette: "arcane", seed: 5, scale: 2, frames: 1 });
  fs.writeFileSync(path.join(sbOut, "moss_scout_sheet.png"), mockSprite.heroPng);

  const { server, baseUrl, tokens, close } = await startTempServer({ spriteboothDir: sbTmp });
  try {
    // 1. Procedural sprite + WAV SFX + texture + live playable dungeon map via Agent API
    const sp = await callAction(baseUrl, tokens.builder, "proc_sprite", {
      archetype: "monster",
      palette: "ember",
      seed: 101,
      scale: 2,
      frames: 4,
      importToAssets: true
    });
    assert.equal(sp.status, 200);
    assert.ok(fs.existsSync(sp.json.result.heroPath));
    assert.ok(fs.existsSync(sp.json.result.sheetPath));
    assert.ok(sp.json.result.asset.name.endsWith(".png"));

    const wav = await callAction(baseUrl, tokens.builder, "proc_sfx", {
      preset: "coin",
      seed: 101,
      importToAssets: true
    });
    assert.equal(wav.status, 200);
    assert.ok(wav.json.result.filename.endsWith(".wav"));

    // Verify our synthesized WAV passes Gatekeeper audio_assets magic-byte QA!
    const audioQa = await callAction(baseUrl, tokens.gatekeeper, "qa_run_gate", { gate: "audio_assets" });
    assert.equal(audioQa.status, 200);
    assert.equal(audioQa.json.result.verdict, "PASS");

    const tex = await callAction(baseUrl, tokens.builder, "proc_texture", {
      style: "dungeon_floor",
      size: 64,
      seed: 101,
      includeNormalMap: true
    });
    assert.equal(tex.status, 200);
    assert.ok(fs.existsSync(tex.json.result.albedoPath));
    assert.ok(fs.existsSync(tex.json.result.normalPath));

    const map = await callAction(baseUrl, tokens.builder, "proc_map", {
      mode: "dungeon",
      width: 24,
      height: 14,
      seed: 777,
      applyToScene: true
    });
    assert.equal(map.status, 200);
    assert.equal(map.json.result.solvable, true);
    assert.equal(map.json.result.appliedToScene, true);
    assert.ok(map.json.result.appliedSceneEntities >= 10);

    // 2. Tier B MIT Addons catalog + SpriteBooth detection & import + traversal guard
    const addonsRes = await fetch(`${baseUrl}/api/addons/catalog`, {
      headers: { Authorization: `Bearer ${tokens.viewer}` }
    });
    assert.equal(addonsRes.status, 200);
    const addonsJson = await addonsRes.json();
    assert.ok(addonsJson.addons.some((a) => a.id === "gaea" && a.url.includes("v2.0.0-beta6")));
    assert.ok(addonsJson.addons.some((a) => a.id === "dungeon-crawler-3d"));
    assert.ok(addonsJson.addons.some((a) => a.id === "material-maker"));
    assert.ok(addonsJson.addons.some((a) => a.id === "pixelorama"));
    assert.ok(addonsJson.addons.some((a) => a.id === "ez-tree"));
    assert.equal(addonsJson.spritebooth.detected, true);
    assert.ok(addonsJson.spritebooth.outputFiles.some((f) => f.name === "moss_scout_sheet.png"));

    const sbImp = await callAction(baseUrl, tokens.builder, "spritebooth_import", {
      filename: "moss_scout_sheet.png"
    });
    assert.equal(sbImp.status, 200);
    assert.equal(sbImp.json.result.asset.name, "moss_scout_sheet.png");

    // Traversal rejected
    const sbTrav = await callAction(baseUrl, tokens.builder, "spritebooth_import", {
      filename: "../secret.png"
    });
    assert.equal(sbTrav.status, 400);

    // 3. Viewer RBAC denied on all mutating Lap 6 actions
    assert.equal((await callAction(baseUrl, tokens.viewer, "proc_sprite")).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "proc_sfx")).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "proc_texture")).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "proc_map")).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "spritebooth_import", { filename: "moss_scout_sheet.png" })).status, 403);

    // 4. Paste Bridge executes proc_sprite + proc_sfx in a single turn
    const pb = server.pasteBridge.createSession({ lane: "game", goal: "Forge sprite and coin sound" });
    assert.ok(pb.pasteBlock.includes("proc_sprite"));
    assert.ok(pb.pasteBlock.includes("proc_sfx"));
    assert.ok(pb.pasteBlock.includes("proc_map"));
    const reply = "```json\n" + JSON.stringify({
      protocol: "gamecraft-paste/v1",
      handle: pb.session.handle,
      seq: 1,
      calls: [
        { action: "proc_sprite", params: { archetype: "ship", palette: "cyber", seed: 12 } },
        { action: "proc_sfx", params: { preset: "laser", seed: 12 } }
      ]
    }) + "\n```";
    const turn = await server.pasteBridge.submit(reply, { expectedHandle: pb.session.handle });
    assert.equal(turn.ok, true);
    assert.equal(turn.results.length, 2);
    assert.equal(turn.results[0].ok, true);
    assert.equal(turn.results[1].ok, true);

    // 5. Zero DEFAULT_ACTION_ROLES drift + pristine platformer SHA unchanged
    for (const def of server.registry.list()) {
      assert.ok(
        Array.isArray(DEFAULT_ACTION_ROLES[def.name]),
        `Missing DEFAULT_ACTION_ROLES entry for action "${def.name}"`
      );
    }
    const html = buildStandaloneHtml(getTemplate("platformer"));
    const sha = crypto.createHash("sha256").update(html).digest("hex");
    assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");
  } finally {
    await close();
    fs.rmSync(sbTmp, { recursive: true, force: true });
  }
});
