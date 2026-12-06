import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/app.mjs";
import { analyzeMeshFile } from "../server/qa-suite.mjs";

function writeWatertightTetraStl(filePath) {
  // 4 triangles forming a closed tetrahedron (every edge shared by exactly 2 triangles)
  const stl = `solid tetra
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
facet normal 0 -1 0
  outer loop
    vertex 0 0 0
    vertex 0 0 10
    vertex 10 0 0
  endloop
endfacet
facet normal -1 0 0
  outer loop
    vertex 0 0 0
    vertex 0 10 0
    vertex 0 0 10
  endloop
endfacet
facet normal 1 1 1
  outer loop
    vertex 10 0 0
    vertex 0 0 10
    vertex 0 10 0
  endloop
endfacet
endsolid tetra
`;
  fs.writeFileSync(filePath, stl, "utf8");
}

function writeOpenHoleStl(filePath) {
  // Missing one face -> 3 open boundary edges -> MUST FAIL watertight check
  const stl = `solid broken
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
facet normal 0 -1 0
  outer loop
    vertex 0 0 0
    vertex 0 0 10
    vertex 10 0 0
  endloop
endfacet
endsolid broken
`;
  fs.writeFileSync(filePath, stl, "utf8");
}

test("Stage 3 STL Manifold Analyzer: passes closed tetrahedron and catches open-edge holes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stl-"));
  try {
    const goodPath = path.join(tmpDir, "good.stl");
    const badPath = path.join(tmpDir, "hole.stl");
    writeWatertightTetraStl(goodPath);
    writeOpenHoleStl(badPath);

    const good = analyzeMeshFile(goodPath);
    assert.equal(good.passed, true);
    assert.equal(good.watertight, true);
    assert.equal(good.triangles, 4);
    assert.equal(good.openEdges, 0);
    assert.equal(good.nonManifoldEdges, 0);
    assert.ok(good.volumeMm3 > 160 && good.volumeMm3 < 170, `Expected ~166.67 mm3, got ${good.volumeMm3}`);

    const bad = analyzeMeshFile(badPath);
    assert.equal(bad.passed, false);
    assert.equal(bad.watertight, false);
    assert.ok(bad.openEdges > 0, "Should report open boundary edges");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Stage 3 Unified QA Gate Suite: Playtest, STL, Web Bundle, SQLite, DESIGN.md, Sprite (+pixely), Craft Anything, REA, Step Auto-Update & Ledger", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stage3-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // Create test STL + valid PNG + unsafe SVG with <script>
  writeWatertightTetraStl(path.join(assetsDir, "bracket.stl"));
  writeOpenHoleStl(path.join(assetsDir, "broken.stl"));
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
  fs.writeFileSync(path.join(assetsDir, "hero.png"), Buffer.from(pngB64, "base64"));
  fs.writeFileSync(path.join(assetsDir, "xss.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>alert(1)</script></svg>', "utf8");

  // Mock external Craft Anything, REA, and pixely CLI binaries
  const mockCa = path.join(tmpDir, "mock-craft-anything");
  fs.writeFileSync(mockCa, `#!${process.execPath}\nconsole.log(JSON.stringify({ tool: "craft-anything", inspected: process.argv.slice(2), ok: true }));\n`, "utf8");
  fs.chmodSync(mockCa, 0o755);

  const mockRea = path.join(tmpDir, "mock-rea");
  fs.writeFileSync(mockRea, `#!${process.execPath}\nconsole.log(JSON.stringify({ tool: "rea", targets: process.argv.slice(2), findings: [] }));\n`, "utf8");
  fs.chmodSync(mockRea, 0o755);

  const mockPixely = path.join(tmpDir, "mock-pixely");
  fs.writeFileSync(mockPixely, `#!${process.execPath}\nconsole.log(JSON.stringify({ model: "pixely-v0.3", passed: true, overall_score: 0.94, jaggies: 0.02, banding: 0.01 }));\n`, "utf8");
  fs.chmodSync(mockPixely, 0o755);

  const server = createServer({
    projectsDir,
    assetsDir,
    toolsDir: path.join(tmpDir, "tools"),
    siblingSuiteDir: null,
    apiToken: "stage3-token",
    craftAnythingBin: mockCa,
    reaBin: mockRea,
    pixelyCmd: mockPixely
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer stage3-token" };

  try {
    // 1. All 5 QA actions registered + external tools online
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const a of ["qa_status", "qa_run_gate", "qa_run_lane_suite", "qa_ledger", "qa_external_run"]) {
      assert.ok(names.includes(a), `Missing Stage 3 QA action: ${a}`);
    }

    const st = await (await fetch(`${baseUrl}/api/qa/status`, { headers })).json();
    assert.equal(st.ok, true);
    assert.equal(st.qa.externalEngines.craftAnything.available, true);
    assert.equal(st.qa.externalEngines.rea.available, true);
    assert.equal(st.qa.externalEngines.pixely.available, true);

    // 2. Game playtest gate passes on starter platformer & auto-updates workflow step
    const gp = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "game_playtest", stepId: "playtest" })
    })).json();
    assert.equal(gp.ok, true);
    assert.equal(gp.result.passed, true);
    assert.equal(gp.result.metrics.simulatedFrames, 60);
    const wsAfter = server.workspace.getState();
    assert.equal(wsAfter.steps.find((s) => s.id === "playtest").status, "passed");

    // 3. DESIGN.md gate fails when empty, then passes once tokens added
    const dFail = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "design_tokens", stepId: "design" })
    })).json();
    assert.equal(dFail.result.passed, false);

    await fetch(`${baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "# Brand\nPrimary: #38bdf8\nAccent: #22c55e\n" })
    });
    const dPass = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "design_tokens", stepId: "design" })
    })).json();
    assert.equal(dPass.result.passed, true);
    assert.equal(dPass.result.metrics.paletteColors.length, 2);

    // 4. STL manifold gate: passes bracket.stl, fails broken.stl
    const stlOk = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "stl_manifold", targetPath: "bracket.stl" })
    })).json();
    assert.equal(stlOk.result.passed, true);

    const stlBad = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "stl_manifold", targetPath: "broken.stl" })
    })).json();
    assert.equal(stlBad.result.passed, false);

    // 5. Sprite hygiene gate: passes hero.png + calls mock pixely CNN; fails xss.svg
    const pngQa = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "sprite_hygiene", targetPath: "hero.png" })
    })).json();
    assert.equal(pngQa.result.passed, true);
    assert.equal(pngQa.result.metrics.pixely.overall_score, 0.94);

    const svgQa = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "sprite_hygiene", targetPath: "xss.svg" })
    })).json();
    assert.equal(svgQa.result.passed, false);
    assert.ok(svgQa.result.findings.some((f) => f.includes("<script>")));

    // 6. Web bundle + SQLite integrity gate via web-db lane suite
    await fetch(`${baseUrl}/api/agent/actions/db_query`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sql: "CREATE TABLE checks (id INTEGER PRIMARY KEY, name TEXT)" })
    });
    const laneQa = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_lane_suite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ lane: "web-db" })
    })).json();
    assert.equal(laneQa.ok, true);
    assert.equal(laneQa.result.allPassed, true);

    // Write broken web link and confirm web_bundle catches it
    await fetch(`${baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "index.html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><script src="missing.js"></script></body></html>' })
    });
    const webBad = await (await fetch(`${baseUrl}/api/agent/actions/qa_run_gate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ gate: "web_bundle" })
    })).json();
    assert.equal(webBad.result.passed, false);
    assert.ok(webBad.result.findings.some((f) => f.includes("missing.js")));

    // 7. External Craft Anything & REA tools execute cleanly and block path escape
    const caRun = await (await fetch(`${baseUrl}/api/agent/actions/qa_external_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ engine: "craft_anything", args: ["inspect"], targetPath: "hero.png" })
    })).json();
    assert.equal(caRun.ok, true);
    assert.equal(caRun.result.passed, true);
    assert.equal(caRun.result.metrics.tool, "craft-anything");

    const reaRun = await (await fetch(`${baseUrl}/api/agent/actions/qa_external_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ engine: "rea", args: ["audit"], targetPath: "bracket.stl" })
    })).json();
    assert.equal(reaRun.ok, true);
    assert.equal(reaRun.result.metrics.tool, "rea");

    const escRes = await fetch(`${baseUrl}/api/agent/actions/qa_external_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ engine: "rea", args: ["../etc/passwd"] })
    });
    assert.equal(escRes.status, 400);

    // 8. Auditable QA ledger persisted with accurate counts
    const ledger = await (await fetch(`${baseUrl}/api/agent/actions/qa_ledger`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(ledger.ok, true);
    assert.ok(ledger.result.totalRuns >= 10);
    assert.ok(ledger.result.passedRuns >= 6);
    assert.ok(ledger.result.failedRuns >= 4);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
