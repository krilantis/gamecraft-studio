import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createServer } from "../server/app.mjs";
import { getTemplate } from "../src/templates/index.mjs";

async function startTestServer() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-test-"));
  const projectsDir = path.join(tempRoot, "projects");
  const assetsDir = path.join(tempRoot, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // Seed one disk asset for /api/assets scanning
  fs.writeFileSync(
    path.join(assetsDir, "disk-star.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#fde047"/></svg>',
    "utf8"
  );

  const server = createServer({ projectsDir, assetsDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const authHeaders = {
    Authorization: `Bearer ${server.apiToken}`,
    "Content-Type": "application/json"
  };

  const cleanup = async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  return { server, baseUrl, authHeaders, projectsDir, assetsDir, cleanup };
}

describe("GameCraft HTTP server and standalone HTML export", () => {
  it("serves WebUI static assets, engine modules, healthz, and templates", async () => {
    const ctx = await startTestServer();
    try {
      const rootRes = await fetch(`${ctx.baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.match(rootRes.headers.get("content-type") || "", /text\/html/);
      const rootHtml = await rootRes.text();
      assert.ok(rootHtml.includes("GameCraft"));

      const cssRes = await fetch(`${ctx.baseUrl}/public/styles.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get("content-type") || "", /text\/css/);

      const appRes = await fetch(`${ctx.baseUrl}/public/app.mjs`);
      assert.equal(appRes.status, 200);
      assert.match(appRes.headers.get("content-type") || "", /application\/javascript/);

      const loopRes = await fetch(`${ctx.baseUrl}/src/engine/loop.mjs`);
      assert.equal(loopRes.status, 200);
      assert.match(loopRes.headers.get("content-type") || "", /application\/javascript/);
      const loopCode = await loopRes.text();
      assert.ok(loopCode.includes("export class GameLoop"));

      const healthRes = await fetch(`${ctx.baseUrl}/healthz`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
      assert.ok(health.node);

      const unauthTpl = await fetch(`${ctx.baseUrl}/api/templates`);
      assert.equal(unauthTpl.status, 401);

      const tplRes = await fetch(`${ctx.baseUrl}/api/templates`, { headers: ctx.authHeaders });
      assert.equal(tplRes.status, 200);
      const tplJson = await tplRes.json();
      assert.equal(tplJson.templates.length, 3);
      assert.deepEqual(
        tplJson.templates.map((t) => t.id).sort(),
        ["arena", "blank", "platformer"]
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("supports project CRUD and rejects path traversal", async () => {
    const ctx = await startTestServer();
    try {
      const scene = getTemplate("platformer");
      scene.name = "My Platformer";

      const createRes = await fetch(`${ctx.baseUrl}/api/projects`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({ id: "my_proj", scene })
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.id, "my_proj");
      assert.equal(created.scene.name, "My Platformer");

      const listRes = await fetch(`${ctx.baseUrl}/api/projects`, { headers: ctx.authHeaders });
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      assert.equal(listJson.projects.length, 1);
      assert.equal(listJson.projects[0].id, "my_proj");

      const getRes = await fetch(`${ctx.baseUrl}/api/projects/my_proj`, { headers: ctx.authHeaders });
      assert.equal(getRes.status, 200);
      const fetched = await getRes.json();
      assert.equal(fetched.scene.name, "My Platformer");

      scene.name = "Updated Platformer";
      const putRes = await fetch(`${ctx.baseUrl}/api/projects/my_proj`, {
        method: "PUT",
        headers: ctx.authHeaders,
        body: JSON.stringify({ scene })
      });
      assert.equal(putRes.status, 200);
      const updated = await putRes.json();
      assert.equal(updated.scene.name, "Updated Platformer");

      // Missing project -> 404
      const missingRes = await fetch(`${ctx.baseUrl}/api/projects/does_not_exist`, { headers: ctx.authHeaders });
      assert.equal(missingRes.status, 404);

      // Path traversal rejection -> 400 / 404
      const travEncoded = await fetch(`${ctx.baseUrl}/api/projects/..%2fevil`, { headers: ctx.authHeaders });
      assert.ok([400, 404].includes(travEncoded.status));

      const travPut = await fetch(`${ctx.baseUrl}/api/projects/..%2fevil`, {
        method: "PUT",
        headers: ctx.authHeaders,
        body: JSON.stringify({ scene })
      });
      assert.ok([400, 404].includes(travPut.status));

      const travRaw = await fetch(`${ctx.baseUrl}/api/projects/../evil`, { headers: ctx.authHeaders });
      assert.ok([400, 404].includes(travRaw.status));

      const staticTrav = await fetch(`${ctx.baseUrl}/public/..%2fpackage.json`);
      assert.equal(staticTrav.status, 403);
    } finally {
      await ctx.cleanup();
    }
  });

  it("lists assets and imports valid SVG/PNG while rejecting invalid payloads and unsafe paths", async () => {
    const ctx = await startTestServer();
    try {
      const listRes = await fetch(`${ctx.baseUrl}/api/assets`, { headers: ctx.authHeaders });
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      assert.ok(listJson.assets.some((a) => a.id === "preset_hero_gem"));
      assert.ok(listJson.assets.some((a) => a.name === "disk-star.svg"));

      // Valid SVG import
      const svgRes = await fetch(`${ctx.baseUrl}/api/assets/import`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({
          name: "ship.svg",
          kind: "svg",
          src: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#38bdf8"/></svg>'
        })
      });
      assert.equal(svgRes.status, 201);
      const svgJson = await svgRes.json();
      assert.ok(svgJson.asset.src.startsWith("data:image/svg+xml;utf8,"));

      // Valid PNG data URL import (1x1 transparent PNG)
      const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
      const pngRes = await fetch(`${ctx.baseUrl}/api/assets/import`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({
          name: "pixel.png",
          kind: "image",
          src: pngDataUrl
        })
      });
      assert.equal(pngRes.status, 201);
      const pngJson = await pngRes.json();
      assert.equal(pngJson.asset.src, pngDataUrl);

      // Invalid src rejected
      const badSrcRes = await fetch(`${ctx.baseUrl}/api/assets/import`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({
          name: "evil.svg",
          src: "javascript:alert(1)"
        })
      });
      assert.equal(badSrcRes.status, 400);

      // Path traversal in import path rejected
      const badPathRes = await fetch(`${ctx.baseUrl}/api/assets/import`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({
          path: "../package.json"
        })
      });
      assert.equal(badPathRes.status, 400);
    } finally {
      await ctx.cleanup();
    }
  });

  it("exports standalone playable HTML with embedded scene JSON and bundled runtime", async () => {
    const ctx = await startTestServer();
    try {
      const scene = getTemplate("arena");
      scene.name = "Exported Arena Test";

      const res = await fetch(`${ctx.baseUrl}/api/export/html`, {
        method: "POST",
        headers: ctx.authHeaders,
        body: JSON.stringify({ scene })
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") || "", /text\/html/);

      const html = await res.text();
      assert.ok(html.startsWith("<!doctype html>"));
      assert.ok(html.includes("<title>Exported Arena Test</title>"));
      assert.ok(html.includes('"name":"Exported Arena Test"'));

      // Bundled engine symbols
      for (const symbol of [
        "class World",
        "function stepPhysics",
        "class InputManager",
        "class AudioSystem",
        "class ScriptRunner",
        "class Renderer",
        "class GameLoop"
      ]) {
        assert.ok(html.includes(symbol), `Exported HTML missing ${symbol}`);
      }

      // No external script or stylesheet CDN dependencies
      assert.equal(/<script[^>]+src=/i.test(html), false);
      assert.equal(/<link[^>]+href=["']https?:\/\//i.test(html), false);

      // Verify bundled <script type="module"> parses cleanly as valid JS
      const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
      assert.ok(match, "Missing <script type=\"module\"> block");
      const scriptBody = match[1];
      assert.doesNotThrow(() => new vm.Script(scriptBody));
    } finally {
      await ctx.cleanup();
    }
  });
});
