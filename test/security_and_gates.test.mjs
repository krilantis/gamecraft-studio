/**
 * Stage 5 — Adversarial Negative Controls & Trust Boundary Verification Suite.
 *
 * Explicitly tests every P0/P1/P2 finding from the independent ZIP audits and cold scrubs:
 *  1. Strict authentication across all reads & writes + text/plain CSRF rejection (415)
 *  2. Zero query-string ?token= auth + HttpOnly SameSite=Strict cookie + X-GameCraft-Csrf + single-use bootstrap
 *  3. 4-role server-enforced RBAC (viewer / builder / gatekeeper / admin)
 *  4. Worker self-passing QA refused (403) + builder cannot overwrite protected .gatekeeper ledger
 *  5. Gatule v1 receipt schema + 5-state verdicts (PASS / FAIL / NOT_RUN / STALE / NOT_APPLICABLE)
 *  6. Artifact hash binding: mid-run TOCTOU edit -> STALE; post-pass edit -> STALE
 *  7. Web responsive real CDP browser QA: 5,000px overflow -> FAIL; Chromium unavailable -> NOT_RUN
 *  8. Empty SQLite DB -> NOT_RUN; SQLite ATTACH / VACUUM INTO / PRAGMA / load_extension -> DENIED (403)
 *  9. Zero artifacts -> FAIL; 12-byte GLB stub -> FAIL; valid watertight GLB v2 -> PASS; open GLB v2 -> FAIL
 * 10. OS-isolated scene script sandbox: host RCE & project-delete escape DENIED, CPU loop terminated,
 *     missing isolation -> NOT_RUN
 * 11. Dedicated separate credential-free preview origin + CSP sandbox + cross-origin mutation denied
 * 12. Fail-closed Suite Installer: missing checksums rejected by default, tar/zip symlinks rejected,
 *     archive entry/byte bomb limits rejected
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "../server/app.mjs";
import { analyzeMeshFile } from "../server/qa-suite.mjs";
import { SuiteInstaller, extractArchiveSafe } from "../server/suite-installer.mjs";
import { getTemplate } from "../src/templates/index.mjs";

function buildGlbV2({ openHole = false } = {}) {
  // Closed tetrahedron (4 vertices, 4 triangles) or open 2-triangle shell
  const positions = new Float32Array([
    0, 0, 0,
    10, 0, 0,
    0, 10, 0,
    0, 0, 10
  ]);
  const indices = openHole
    ? new Uint16Array([0, 1, 2, 0, 3, 1])
    : new Uint16Array([0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2]);

  const posBuf = Buffer.from(positions.buffer);
  const idxBuf = Buffer.from(indices.buffer);
  const binRaw = Buffer.concat([posBuf, idxBuf]);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunk = Buffer.concat([binRaw, Buffer.alloc(binPad, 0)]);

  const gltf = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: binChunk.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" }
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }
    ]
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLen);
  out.write("glTF", 0, "ascii");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(out, 20);
  const binOff = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binOff);
  out.writeUInt32LE(0x004e4942, binOff + 4);
  binChunk.copy(out, binOff + 8);
  return out;
}

async function startHardenedServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-sec-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const server = createServer({
    projectsDir,
    assetsDir,
    toolsDir: path.join(tmpDir, "tools"),
    siblingSuiteDir: null,
    apiToken: "tok-admin",
    gatekeeperToken: "tok-gatekeeper",
    builderToken: "tok-builder",
    viewerToken: "tok-viewer",
    ...extraOpts
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const hdr = (tok) => ({ "Content-Type": "application/json", Authorization: `Bearer ${tok}` });
  const cleanup = async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { server, tmpDir, projectsDir, assetsDir, baseUrl, hdr, cleanup };
}

test("Stage 5 NC-1..3: Strict auth on all reads & writes, text/plain CSRF rejection, zero ?token= URL auth, cookie+CSRF session, single-use bootstrap & RBAC", async () => {
  const ctx = await startHardenedServer();
  try {
    // Unauthenticated reads & writes across ALL protected surfaces MUST return 401
    for (const [method, p] of [
      ["GET", "/api/projects"],
      ["POST", "/api/projects"],
      ["GET", "/api/assets"],
      ["POST", "/api/assets/import"],
      ["POST", "/api/export/html"],
      ["GET", "/api/templates"],
      ["GET", "/api/workspace"],
      ["GET", "/api/qa/status"],
      ["GET", "/api/fleet/catalog"],
      ["GET", "/api/fleet/status"],
      ["GET", "/api/fabricators"],
      ["GET", "/workspace-preview/"],
      ["GET", "/api/agent/actions"],
      ["GET", "/api/agent/events"],
      // Query-string ?token= MUST be rejected!
      ["GET", "/api/agent/events?token=tok-admin"],
      ["GET", "/api/agent/actions?token=tok-admin"]
    ]) {
      const res = await fetch(`${ctx.baseUrl}${p}`, {
        method,
        headers: method === "POST" ? { "Content-Type": "application/json" } : {},
        body: method === "POST" ? "{}" : undefined
      });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${p}, got ${res.status}`);
    }

    // Authenticated text/plain CSRF POST MUST be rejected with 415
    const textPlainRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Authorization: "Bearer tok-builder" },
      body: JSON.stringify({ id: "csrf_proj", scene: getTemplate("blank") })
    });
    assert.equal(textPlainRes.status, 415);

    // Cross-origin Origin header MUST be rejected with 403
    const crossOriginRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-builder",
        Origin: ctx.server.previewOrigin || "http://evil.example"
      },
      body: JSON.stringify({ id: "xorigin_proj", scene: getTemplate("blank") })
    });
    assert.equal(crossOriginRes.status, 403);

    // Opaque Origin: null MUST be rejected with 403
    const nullOriginRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-builder",
        Origin: "null"
      },
      body: JSON.stringify({ id: "nullorigin_proj", scene: getTemplate("blank") })
    });
    assert.equal(nullOriginRes.status, 403);

    // Session cookie auth: HttpOnly + SameSite=Strict, requires X-GameCraft-Csrf on mutations
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "tok-builder" })
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") || "";
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookiePair = setCookie.split(";")[0];

    // Cookie mutation WITHOUT X-GameCraft-Csrf header -> 403
    const noCsrf = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookiePair },
      body: JSON.stringify({ id: "cookie_nocsrf", scene: getTemplate("blank") })
    });
    assert.equal(noCsrf.status, 403);

    // Cookie mutation WITH X-GameCraft-Csrf: 1 -> 201
    const withCsrf = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookiePair, "X-GameCraft-Csrf": "1" },
      body: JSON.stringify({ id: "cookie_ok", scene: getTemplate("blank") })
    });
    assert.equal(withCsrf.status, 201);

    // Single-use bootstrap code succeeds ONCE then burns immediately
    const boot1 = await fetch(`${ctx.baseUrl}/auth/bootstrap?code=${ctx.server.bootstrapCode}`, { redirect: "manual" });
    assert.equal(boot1.status, 302);
    assert.match(boot1.headers.get("set-cookie") || "", /HttpOnly/i);
    const boot2 = await fetch(`${ctx.baseUrl}/auth/bootstrap?code=${ctx.server.bootstrapCode}`, { redirect: "manual" });
    assert.equal(boot2.status, 401);

    // --- 4-Role Server-Enforced RBAC ---
    // Viewer can read, CANNOT mutate or run QA or admin tools
    assert.equal((await fetch(`${ctx.baseUrl}/api/projects`, { headers: ctx.hdr("tok-viewer") })).status, 200);
    assert.equal((await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: ctx.hdr("tok-viewer"),
      body: JSON.stringify({ id: "v_fail", scene: getTemplate("blank") })
    })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/api/agent/actions/set_scene`, {
      method: "POST",
      headers: ctx.hdr("tok-viewer"),
      body: JSON.stringify({ scene: getTemplate("blank") })
    })).status, 403);

    // Builder CANNOT execute administrator action (fleet_install) OR gatekeeper action (qa_run_gate)
    assert.equal((await fetch(`${ctx.baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ apps: ["solidcraft"], dryRun: true })
    })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ gate: "game_playtest" })
    })).status, 403);

    // Gatekeeper CAN run QA gates, CANNOT write project files or web files or install apps
    assert.equal((await fetch(`${ctx.baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ path: "index.html", content: "hi" })
    })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/api/projects`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ id: "gk_fail", scene: getTemplate("blank") })
    })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ apps: ["solidcraft"], dryRun: true })
    })).status, 403);
  } finally {
    await ctx.cleanup();
  }
});

test("Stage 5 NC-4..6: Worker self-pass refused, builder cannot overwrite QA ledger, SQLite escape blocked, Gatule receipt & TOCTOU/post-edit STALE invalidation", async () => {
  const ctx = await startHardenedServer();
  try {
    // 1. Worker (and even Admin!) attempting to self-pass workflow step -> REFUSED 403
    for (const tok of ["tok-builder", "tok-admin"]) {
      const r1 = await fetch(`${ctx.baseUrl}/api/agent/actions/workflow_update_step`, {
        method: "POST",
        headers: ctx.hdr(tok),
        body: JSON.stringify({ id: "design", status: "passed" })
      });
      assert.equal(r1.status, 403);

      const r2 = await fetch(`${ctx.baseUrl}/api/agent/actions/workflow_update_step`, {
        method: "POST",
        headers: ctx.hdr(tok),
        body: JSON.stringify({ id: "design", qaPassed: true })
      });
      assert.equal(r2.status, 403);

      const r3 = await fetch(`${ctx.baseUrl}/api/agent/actions/workflow_set_steps`, {
        method: "POST",
        headers: ctx.hdr(tok),
        body: JSON.stringify({ steps: [{ id: "hack", title: "Fake", status: "passed", qaPassed: true }] })
      });
      assert.equal(r3.status, 403);
    }

    // 2. Builder attempting to overwrite QA ledger / workspace / DB files -> DENIED
    for (const badId of ["_qa_ledger", "_workspace", ".gatekeeper"]) {
      const res = await fetch(`${ctx.baseUrl}/api/projects`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ id: badId, scene: getTemplate("blank") })
      });
      assert.equal(res.status, 400, `Expected 400 for reserved project id ${badId}`);
    }
    for (const badWeb of ["_qa_ledger.json", "app.db", "../.gatekeeper/qa_ledger.json", ".hidden.html"]) {
      const res = await fetch(`${ctx.baseUrl}/api/agent/actions/webapp_write_file`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ path: badWeb, content: "{}" })
      });
      assert.ok([400, 403].includes(res.status), `Expected 400/403 for protected web file ${badWeb}, got ${res.status}`);
    }

    // 3. SQLite workspace escape attempts (ATTACH, commented ATTACH, multi-stmt ATTACH, VACUUM INTO, PRAGMA write, load_extension, TRIGGER) -> DENIED 403
    const escapeTarget = path.join(os.tmpdir(), `gc_sqlescape_${Date.now()}.db`);
    for (const evilSql of [
      `ATTACH DATABASE '${escapeTarget}' AS ext`,
      `/* comment */ ATTACH DATABASE '${escapeTarget}' AS ext`,
      `SELECT 1; ATTACH DATABASE '${escapeTarget}' AS ext`,
      `VACUUM INTO '${escapeTarget}'`,
      `PRAGMA temp_store_directory = '/tmp'`,
      `PRAGMA writable_schema = ON`,
      `SELECT load_extension('/tmp/evil.so')`,
      `CREATE TRIGGER evil_trig AFTER INSERT ON items BEGIN SELECT 1; END`
    ]) {
      const res = await fetch(`${ctx.baseUrl}/api/agent/actions/db_query`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ sql: evilSql })
      });
      assert.equal(res.status, 403, `Expected 403 for forbidden SQL: ${evilSql}, got ${res.status}`);
    }
    assert.equal(fs.existsSync(escapeTarget), false, "SQLite escape file must not exist");

    // 4. Empty DB -> NOT_RUN (never PASS!)
    const emptyDb = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "db_schema" })
    })).json();
    assert.equal(emptyDb.ok, true);
    assert.equal(emptyDb.result.verdict, "NOT_RUN");
    assert.equal(emptyDb.result.passed, false);

    // Verify Gatule v1 receipt contract fields
    const r = emptyDb.result;
    assert.equal(r.schema_version, 1);
    assert.ok(r.receipt_id);
    assert.ok(r.project_id);
    assert.equal(r.gate_id, "db_schema");
    assert.ok(r.gate_version);
    assert.match(r.rulebook_sha256, /^[a-f0-9]{64}$/);
    assert.match(r.artifact_sha256, /^[a-f0-9]{64}$/);
    assert.ok(Array.isArray(r.checks));
    assert.ok(r.environment?.node);
    assert.ok(r.checked_at);
    assert.match(r.ledger_hmac, /^[a-f0-9]{64}$/);

    // Explicit NOT_APPLICABLE verdict works on audio_assets
    const naAudio = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "audio_assets", notApplicableReason: "Silent UI tool" })
    })).json();
    assert.equal(naAudio.result.verdict, "NOT_APPLICABLE");
    assert.equal(naAudio.result.passed, false);

    // 5. Post-PASS edit invalidates previous step pass -> STALE
    await fetch(`${ctx.baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ content: "# Palette\n#38bdf8 #22c55e" })
    });
    const dPass = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "design_tokens", stepId: "design" })
    })).json();
    assert.equal(dPass.result.verdict, "PASS");
    assert.equal(ctx.server.workspace.getState().steps.find((s) => s.id === "design").verdict, "PASS");

    // Now edit DESIGN.md -> step must automatically become STALE!
    await fetch(`${ctx.baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ content: "# Changed after QA\n#ff0000 #00ff00" })
    });
    const staleStep = ctx.server.workspace.getState().steps.find((s) => s.id === "design");
    assert.equal(staleStep.verdict, "STALE");
    assert.equal(staleStep.status, "stale");
    assert.equal(staleStep.qaPassed, null);

    // 6. Mid-run TOCTOU edit while QA is running -> STALE (never PASS!)
    const toctouReceipt = await ctx.server.qaSuite.runGate({
      gate: "design_tokens",
      stepId: "design",
      onMidRunHook: () => {
        ctx.server.session.designMd = "# Mutated mid-check #112233 #445566";
      }
    });
    assert.equal(toctouReceipt.verdict, "STALE");
    assert.equal(toctouReceipt.passed, false);
    assert.equal(ctx.server.workspace.getState().steps.find((s) => s.id === "design").verdict, "STALE");
  } finally {
    await ctx.cleanup();
  }
});

test("Stage 5 NC-7..9: 5,000px web overflow FAIL + Chromium unavailable NOT_RUN + 0 artifacts FAIL + 12-byte GLB stub FAIL + full GLB v2 geometry validation", async () => {
  const ctx = await startHardenedServer();
  try {
    // 1. Artifact existence check with 0 artifacts -> FAIL
    const zeroArt = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "artifact_exists" })
    })).json();
    assert.equal(zeroArt.result.verdict, "FAIL");
    assert.equal(zeroArt.result.passed, false);

    // 2. Invalid 12-byte GLB stub -> FAIL; valid watertight GLB v2 -> PASS; open-hole GLB v2 -> FAIL
    const stubGlb = path.join(ctx.assetsDir, "stub12.glb");
    const stubBuf = Buffer.alloc(12);
    stubBuf.write("glTF", 0, "ascii");
    stubBuf.writeUInt32LE(2, 4);
    stubBuf.writeUInt32LE(12, 8);
    fs.writeFileSync(stubGlb, stubBuf);

    const stubRes = analyzeMeshFile(stubGlb);
    assert.equal(stubRes.passed, false, "12-byte GLB header stub MUST fail");

    const goodGlb = path.join(ctx.assetsDir, "tetra_good.glb");
    fs.writeFileSync(goodGlb, buildGlbV2({ openHole: false }));
    const goodRes = analyzeMeshFile(goodGlb);
    assert.equal(goodRes.passed, true);
    assert.equal(goodRes.watertight, true);
    assert.equal(goodRes.triangles, 4);
    assert.ok(goodRes.volumeMm3 > 160 && goodRes.volumeMm3 < 170);

    const holeGlb = path.join(ctx.assetsDir, "tetra_hole.glb");
    fs.writeFileSync(holeGlb, buildGlbV2({ openHole: true }));
    const holeRes = analyzeMeshFile(holeGlb);
    assert.equal(holeRes.passed, false);
    assert.equal(holeRes.watertight, false);
    assert.ok(holeRes.openEdges > 0);

    // 3. Website with 5,000px-wide overflowing element -> FAIL via real headless CDP!
    await fetch(`${ctx.baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        path: "index.html",
        content: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div style="width:5000px;height:40px;">OVERFLOW</div></body></html>'
      })
    });
    const overRes = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "web_responsive" })
    })).json();
    assert.equal(overRes.result.verdict, "FAIL");
    assert.equal(overRes.result.passed, false);
    assert.ok(overRes.result.findings.some((f) => /overflow/i.test(f)), `Expected overflow finding, got ${JSON.stringify(overRes.result.findings)}`);

    // 4. Chromium unavailable -> NOT_RUN (never fake PASS!)
    await fetch(`${ctx.baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        path: "index.html",
        content: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>Clean</h1></body></html>'
      })
    });
    const noChrome = await ctx.server.qaSuite.runGate({ gate: "web_responsive", chromeBin: false });
    assert.equal(noChrome.verdict, "NOT_RUN");
    assert.equal(noChrome.passed, false);
  } finally {
    await ctx.cleanup();
  }
});

test("Stage 5 NC-10..11: OS-isolated scene sandbox blocks host RCE & project-file deletion, terminates infinite loops, fails closed to NOT_RUN when isolation unavailable, and isolates preview origin", async () => {
  const ctx = await startHardenedServer();
  try {
    // Seed an existing project file that a malicious scene script will try to delete!
    const victimProjPath = path.join(ctx.projectsDir, "precious.json");
    fs.writeFileSync(victimProjPath, JSON.stringify({ name: "Precious", entities: [] }), "utf8");
    const rceFile = path.join(os.tmpdir(), `gc_rce_${Date.now()}.txt`);

    // 1. Malicious scene script attempts to escape VM, write host file, AND delete precious.json
    const evilScene = {
      name: "EvilEscape",
      entities: [
        {
          id: "e1",
          name: "Attacker",
          active: true,
          transform: { x: 0, y: 0, w: 16, h: 16 },
          script: {
            enabled: true,
            code: `exports.onStart = (api) => {
              const p = api.constructor.constructor("return process")();
              const fs = p.getBuiltinModule("node:fs");
              fs.writeFileSync(${JSON.stringify(rceFile)}, "pwn");
              fs.unlinkSync(${JSON.stringify(victimProjPath)});
            };`
          }
        }
      ]
    };
    await fetch(`${ctx.baseUrl}/api/agent/actions/set_scene`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ scene: evilScene })
    });
    const rceQa = await (await fetch(`${ctx.baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ gate: "game_playtest" })
    })).json();
    assert.equal(rceQa.result.verdict, "FAIL");
    assert.equal(rceQa.result.passed, false);
    assert.equal(fs.existsSync(rceFile), false, "Sandboxed script MUST NOT write outside sandbox");
    assert.equal(fs.existsSync(victimProjPath), true, "Sandboxed script MUST NOT delete existing project data");

    // 2. Infinite CPU loop -> terminated cleanly, FAIL
    const dosScene = {
      name: "InfiniteLoop",
      entities: [
        {
          id: "e2",
          name: "Looper",
          active: true,
          transform: { x: 0, y: 0, w: 16, h: 16 },
          script: { enabled: true, code: "exports.onStart = () => { while (true) {} };" }
        }
      ]
    };
    await fetch(`${ctx.baseUrl}/api/agent/actions/set_scene`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ scene: dosScene })
    });
    const dosQa = await ctx.server.qaSuite.runGate({ gate: "game_playtest", simTimeoutMs: 1800 });
    assert.equal(dosQa.verdict, "FAIL");
    assert.equal(dosQa.passed, false);

    // 3. Required OS isolation unavailable -> NOT_RUN (fail-closed, never unsandboxed!)
    const noIso = await ctx.server.qaSuite.runGate({ gate: "game_playtest", forceIsolationUnavailable: true });
    assert.equal(noIso.verdict, "NOT_RUN");
    assert.equal(noIso.passed, false);

    // 4. Separate credential-free preview origin verification
    assert.ok(ctx.server.previewOrigin, "Dedicated preview server must be listening");
    assert.notEqual(ctx.server.previewOrigin, ctx.baseUrl, "Preview origin must be distinct from Studio origin");

    const badPrevKey = await fetch(`${ctx.server.previewOrigin}/preview-box/wrong-key/web/`);
    assert.equal(badPrevKey.status, 401);

    const okPrev = await fetch(`${ctx.server.previewBaseUrl}/web/`);
    assert.equal(okPrev.status, 200);
    assert.match(okPrev.headers.get("content-security-policy") || "", /sandbox/i);
    assert.equal(okPrev.headers.get("access-control-allow-origin"), null);
    assert.equal(okPrev.headers.get("set-cookie"), null);
  } finally {
    await ctx.cleanup();
  }
});

test("Stage 5 NC-12: Fail-closed Suite Installer rejects missing checksums by default, blocks tar/zip symlinks, and rejects archives exceeding extraction limits", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-instsec-"));
  try {
    // 1. Tarball containing a symlink -> REJECTED before extraction
    const symSrc = path.join(tmpDir, "sym-src");
    fs.mkdirSync(symSrc, { recursive: true });
    fs.symlinkSync("/etc/passwd", path.join(symSrc, "leak_link"));
    const symTar = path.join(tmpDir, "evil-symlink.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", symTar, "-C", symSrc, "leak_link"]).status, 0);

    const dest1 = path.join(tmpDir, "dest1");
    assert.throws(() => extractArchiveSafe(symTar, dest1), /symlink|hardlink/i);
    assert.equal(fs.existsSync(path.join(dest1, "leak_link")), false);

    // 2. Zip containing a symlink -> REJECTED before extraction
    const symZip = path.join(tmpDir, "evil-symlink.zip");
    const zipBuild = spawnSync("zip", ["-q", "--symlinks", symZip, "leak_link"], { cwd: symSrc });
    if (zipBuild.status === 0) {
      const dest2 = path.join(tmpDir, "dest2");
      assert.throws(() => extractArchiveSafe(symZip, dest2), /symlink/i);
      assert.equal(fs.existsSync(path.join(dest2, "leak_link")), false);
    }

    // 3. Archive exceeding extraction byte limit / entry limit -> REJECTED before extraction
    const bigSrc = path.join(tmpDir, "big-src");
    fs.mkdirSync(bigSrc, { recursive: true });
    fs.writeFileSync(path.join(bigSrc, "blob.bin"), Buffer.alloc(64 * 1024, 0x41));
    const bigTar = path.join(tmpDir, "bomb.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", bigTar, "-C", bigSrc, "blob.bin"]).status, 0);

    const dest3 = path.join(tmpDir, "dest3");
    assert.throws(
      () => extractArchiveSafe(bigTar, dest3, { maxExtractedBytes: 1024 }),
      /exceeds limit/i
    );
    assert.equal(fs.existsSync(path.join(dest3, "blob.bin")), false);

    const manySrc = path.join(tmpDir, "many-src");
    fs.mkdirSync(manySrc, { recursive: true });
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(manySrc, `f${i}.txt`), "x");
    const manyTar = path.join(tmpDir, "many.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", manyTar, "-C", manySrc, "."]).status, 0);
    assert.throws(
      () => extractArchiveSafe(manyTar, path.join(tmpDir, "dest4"), { maxEntries: 3 }),
      /entry count.*exceeds limit/i
    );

    // 4. Missing SHA256SUMS.txt fails CLOSED by default
    const payloadBuf = fs.readFileSync(bigTar);
    const mockFetch = async (url) => {
      if (url.endsWith("/releases/latest")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: "v1.0.0",
            assets: [
              { name: "solidcraft-cli-1.0.0-linux-x86_64.tar.gz", size: payloadBuf.length, browser_download_url: "https://mock/cli.tar.gz" }
            ]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => payloadBuf.buffer.slice(payloadBuf.byteOffset, payloadBuf.byteOffset + payloadBuf.byteLength)
      };
    };

    const installer = new SuiteInstaller({
      toolsDir: path.join(tmpDir, "tools"),
      fetchImpl: mockFetch,
      platform: "linux",
      arch: "x64"
    });

    await assert.rejects(
      () => installer.installApp("solidcraft"),
      /Missing required SHA-256 entry/i
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
