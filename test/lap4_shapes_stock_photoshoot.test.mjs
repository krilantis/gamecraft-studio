import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server/app.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import { analyzeMeshFile } from "../server/qa-suite.mjs";
import { SHAPES_2D, SHAPES_3D, generateParametric2D, generateParametric3D } from "../server/shape-library.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { getTemplate } from "../src/templates/index.mjs";

async function startTempServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-lap4-test-"));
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

test("Lap 4 Shapes: all 10 parametric 3D shapes pass watertight STL manifold QA & all 12 2D shapes emit valid SVGs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-shapes-qa-"));
  try {
    for (const def of SHAPES_3D) {
      const built = generateParametric3D(def.id, def.defaults);
      assert.ok(built.triangleCount >= 6, `${def.id} should have triangles`);
      assert.ok(built.volume > 0, `${def.id} should have positive volume`);
      const stlPath = path.join(tmpDir, `${def.id}.stl`);
      fs.writeFileSync(stlPath, built.mesh.toBinaryStl(`test ${def.id}`));
      const report = analyzeMeshFile(stlPath);
      assert.equal(report.passed, true, `3D shape "${def.id}" failed manifold QA: ${JSON.stringify(report)}`);
      assert.equal(report.watertight, true, `3D shape "${def.id}" not watertight`);
      assert.equal(report.openEdges, 0, `3D shape "${def.id}" has open edges`);
      assert.equal(report.nonManifoldEdges, 0, `3D shape "${def.id}" has non-manifold edges`);
      const obj = built.mesh.toObj(def.id);
      assert.ok(obj.includes("\nv ") && obj.includes("\nf "), `${def.id} OBJ should contain vertices and faces`);
    }

    for (const def of SHAPES_2D) {
      const built = generateParametric2D(def.id, def.defaults);
      assert.ok(built.svg.startsWith("<svg ") && built.svg.endsWith("</svg>"), `2D shape "${def.id}" invalid SVG`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Lap 4 End-to-End: shape_generate -> headless 3D->2D photoshoot_render (8 PNGs + spritesheet + SRT + hero sprite) & Open Stock filing", async () => {
  const { server, baseUrl, projectsDir, toolsDir, tokens, close } = await startTempServer();
  try {
    // 1. Catalog endpoints
    const catRes = await fetch(`${baseUrl}/api/stock/catalog`, {
      headers: { Authorization: `Bearer ${tokens.viewer}` }
    });
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    assert.ok(catJson.stock.sources.some((s) => s.homepage === "https://opendesignercloud.com/stock/"));
    assert.ok(catJson.stock.sources.some((s) => s.id === "kenney-cc0"));
    assert.ok(catJson.stock.sources.some((s) => s.id === "polyhaven-cc0"));
    assert.ok(catJson.stock.sources.some((s) => s.id === "quaternius-cc0"));

    const psStatusRes = await fetch(`${baseUrl}/api/photoshoot/status`, {
      headers: { Authorization: `Bearer ${tokens.viewer}` }
    });
    assert.equal(psStatusRes.status, 200);
    const psStatus = (await psStatusRes.json()).photoshoot;
    assert.equal(psStatus.activeBackend, "builtin-cpu-rasterizer");

    // 2. Generate parametric 3D gear & 2D shield as builder
    const gen3d = await callAction(baseUrl, tokens.builder, "shape_generate", {
      kind: "3d",
      shape: "gear",
      name: "hero_gear",
      params: { teeth: 10, outerRadius: 16, innerRadius: 12, height: 5 }
    });
    assert.equal(gen3d.status, 200);
    assert.equal(gen3d.json.result.filename, "hero_gear.stl");
    assert.ok(fs.existsSync(gen3d.json.result.path));

    const gen2d = await callAction(baseUrl, tokens.builder, "shape_generate", {
      kind: "2d",
      shape: "shield",
      name: "emblem_shield",
      importToAssets: true
    });
    assert.equal(gen2d.status, 200);
    assert.equal(gen2d.json.result.asset.name, "emblem_shield.svg");

    // 3. Headless 3D -> 2D Photoshoot (8 angles + stitched spritesheet + SRT + hero sprite auto-import)
    const shoot = await callAction(baseUrl, tokens.builder, "photoshoot_render", {
      artifact: "hero_gear.stl",
      angles: 8,
      width: 96,
      height: 96,
      makeSpriteSheet: true,
      importHeroToAssets: true
    });
    assert.equal(shoot.status, 200, `photoshoot_render failed: ${JSON.stringify(shoot.json)}`);
    const sr = shoot.json.result;
    assert.equal(sr.backend, "builtin-cpu-rasterizer");
    assert.equal(sr.frameCount, 8);
    assert.ok(sr.dir.startsWith(path.join(projectsDir, ".recordings")));
    assert.ok(fs.existsSync(path.join(sr.dir, "frames", "0001.png")));
    assert.ok(fs.existsSync(path.join(sr.dir, "frames", "0008.png")));
    assert.ok(fs.existsSync(sr.spriteSheetPath));
    assert.ok(fs.existsSync(sr.captionsPath));
    assert.equal(sr.heroAsset.name, "hero_gear_hero.png");

    // Verify PNG header & stitched spritesheet width (96 * 8 = 768)
    const sheetBuf = fs.readFileSync(sr.spriteSheetPath);
    assert.equal(sheetBuf.subarray(0, 4).toString("hex"), "89504e47");
    assert.equal(sheetBuf.readUInt32BE(16), 96 * 8);
    assert.equal(sheetBuf.readUInt32BE(20), 96);

    const srt = fs.readFileSync(sr.captionsPath, "utf8");
    assert.ok(srt.includes("3D -> 2D Photoshoot: hero_gear (0 deg)"));
    assert.ok(srt.includes("3D -> 2D Photoshoot: hero_gear (315 deg)"));

    // 4. Local open-stock filing + LICENSE-RECEIPT.json + import into Studio
    const filed = await callAction(baseUrl, tokens.builder, "stock_file_asset", {
      section: "vectors",
      packName: "odc_icons",
      filename: "gem.svg",
      contentText: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><polygon points="16,2 30,16 16,30 2,16" fill="#38bdf8"/></svg>',
      sourceUrl: "https://opendesignercloud.com/stock/",
      license: "CC0 1.0",
      credit: "Open Designer Cloud Stock"
    });
    assert.equal(filed.status, 200);
    assert.ok(filed.json.result.path.startsWith(path.join(toolsDir, "packs", "vectors", "odc_icons")));
    assert.ok(fs.existsSync(filed.json.result.receiptPath));
    const receipt = JSON.parse(fs.readFileSync(filed.json.result.receiptPath, "utf8"));
    assert.equal(receipt.license, "CC0 1.0");
    assert.equal(receipt.files["gem.svg"].sha256, filed.json.result.sha256);

    const imported = await callAction(baseUrl, tokens.builder, "stock_import", {
      section: "vectors",
      packName: "odc_icons",
      filename: "gem.svg"
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.json.result.target, "scene_asset");
    assert.equal(imported.json.result.asset.name, "gem.svg");

    // 5. Verify zero DEFAULT_ACTION_ROLES drift across all registered actions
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

test("Lap 4 Adversarial: RBAC, SSRF / HTTP / SHA-256 stock_download guards, CLI flags, sidecar source & platformer SHA", async () => {
  const fakeSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#34d399"/></svg>';
  const fakeSha = crypto.createHash("sha256").update(fakeSvg).digest("hex");

  const { baseUrl, tokens, close } = await startTempServer({
    allowLocalhostStockForTest: false,
    stockFetch: async () => new Response(fakeSvg, { status: 200, headers: { "content-type": "image/svg+xml" } })
  });
  try {
    // 1. Viewer denied mutating Lap 4 actions
    assert.equal((await callAction(baseUrl, tokens.viewer, "shape_generate", { kind: "2d", shape: "star" })).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "photoshoot_render", { artifact: "x.stl" })).status, 403);
    assert.equal((await callAction(baseUrl, tokens.viewer, "stock_file_asset", { section: "vectors", filename: "a.svg", contentText: "<svg/>" })).status, 403);

    // 2. Builder denied admin-only stock_download
    const builderDl = await callAction(baseUrl, tokens.builder, "stock_download", {
      url: "https://opendesignercloud.com/stock/icon.svg",
      section: "vectors"
    });
    assert.equal(builderDl.status, 403);

    // 3. Non-HTTPS URL rejected
    const httpDl = await callAction(baseUrl, tokens.admin, "stock_download", {
      url: "http://opendesignercloud.com/stock/icon.svg",
      section: "vectors"
    });
    assert.equal(httpDl.status, 400);

    // 4. Loopback / SSRF IP rejected
    const ssrfDl = await callAction(baseUrl, tokens.admin, "stock_download", {
      url: "https://127.0.0.1/secret.svg",
      section: "vectors"
    });
    assert.equal(ssrfDl.status, 403);

    const ssrfMeta = await callAction(baseUrl, tokens.admin, "stock_download", {
      url: "https://169.254.169.254/latest/meta-data/icon.svg",
      section: "vectors"
    });
    assert.equal(ssrfMeta.status, 403);

    // 5. Invalid extension rejected
    const badExt = await callAction(baseUrl, tokens.builder, "stock_file_asset", {
      section: "vectors",
      filename: "evil.sh",
      contentText: "#!/bin/sh\nrm -rf /"
    });
    assert.equal(badExt.status, 400);
  } finally {
    await close();
  }

  // 6. Test SHA-256 verification pass & mismatch with mock fetch
  const srv2 = await startTempServer({
    allowLocalhostStockForTest: true,
    stockFetch: async () => new Response(fakeSvg, { status: 200, headers: { "content-type": "image/svg+xml" } })
  });
  try {
    const badHash = await callAction(srv2.baseUrl, srv2.tokens.admin, "stock_download", {
      url: "https://example.test/icon.svg",
      section: "vectors",
      packName: "verified_pack",
      expectedSha256: "0000000000000000000000000000000000000000000000000000000000000000"
    });
    assert.equal(badHash.status, 422);

    const okDl = await callAction(srv2.baseUrl, srv2.tokens.admin, "stock_download", {
      url: "https://example.test/icon.svg",
      section: "vectors",
      packName: "verified_pack",
      expectedSha256: fakeSha
    });
    assert.equal(okDl.status, 200);
    assert.equal(okDl.json.result.sha256, fakeSha);
  } finally {
    await srv2.close();
  }

  // 7. CLI --list-stock & --build-photoshoot --dry-run + sidecar source files exist
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  assert.ok(fs.existsSync(path.join(root, "sidecars", "craft-photoshoot", "Cargo.toml")));
  assert.ok(fs.existsSync(path.join(root, "sidecars", "craft-photoshoot", "src", "main.rs")));

  const listStock = spawnSync(process.execPath, [path.join(root, "bin", "install-suite.mjs"), "--list-stock"], { encoding: "utf8" });
  assert.equal(listStock.status, 0);
  assert.ok(listStock.stdout.includes("opendesignercloud.com/stock/"));

  const dryBuild = spawnSync(process.execPath, [path.join(root, "bin", "install-suite.mjs"), "--build-photoshoot", "--dry-run"], { encoding: "utf8" });
  assert.equal(dryBuild.status, 0);
  assert.ok(dryBuild.stdout.includes("gamecraft-photoshoot"));

  // 8. Pristine platformer export SHA unchanged
  const html = buildStandaloneHtml(getTemplate("platformer"));
  const sha = crypto.createHash("sha256").update(html).digest("hex");
  assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");
});
