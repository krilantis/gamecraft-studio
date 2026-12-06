import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/app.mjs";
import { WORKSPACE_LANES, VALID_VIEWPORT_MODES } from "../server/workspaces.mjs";

test("Stage 2 Modular Workspaces, Guided Step-by-Step Workflow, Live Web Preview & Built-in SQLite DB", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stage2-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const server = createServer({
    projectsDir,
    assetsDir,
    toolsDir: path.join(tmpDir, "tools"),
    siblingSuiteDir: null,
    apiToken: "stage2-token"
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer stage2-token" };

  try {
    // 1. All 9 Stage 2 actions registered
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const a of [
      "workspace_list", "workspace_get", "workspace_set",
      "viewport_set_mode", "workflow_set_steps", "workflow_update_step",
      "webapp_write_file", "webapp_list_files", "db_query"
    ]) {
      assert.ok(names.includes(a), `Missing Stage 2 action: ${a}`);
    }

    // 2. All 6 workspace lanes and 6 viewport modes exposed
    assert.equal(Object.keys(WORKSPACE_LANES).length, 6);
    assert.equal(VALID_VIEWPORT_MODES.length, 6);

    // 3. Switch to web-db lane -> auto-switches viewport to "web" and loads 5 guided steps
    const sw = await (await fetch(`${baseUrl}/api/agent/actions/workspace_set`, {
      method: "POST",
      headers,
      body: JSON.stringify({ lane: "web-db" })
    })).json();
    assert.equal(sw.ok, true);
    assert.equal(sw.result.lane, "web-db");
    assert.equal(sw.result.viewportMode, "web");
    assert.equal(sw.result.steps.length, 5);
    assert.equal(sw.result.steps[0].status, "in_progress");

    // 4. Worker attempting to self-pass QA is REFUSED (403); worker may submit ready_for_qa
    const selfPassRes = await fetch(`${baseUrl}/api/agent/actions/workflow_update_step`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "spec", qaPassed: true, notes: "DESIGN.md verified" })
    });
    assert.equal(selfPassRes.status, 403);

    const submitRes = await (await fetch(`${baseUrl}/api/agent/actions/workflow_update_step`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "spec", status: "ready_for_qa", notes: "Ready for gatekeeper" })
    })).json();
    assert.equal(submitRes.ok, true);
    assert.equal(submitRes.result.steps[0].status, "ready_for_qa");
    assert.equal(submitRes.result.steps[0].verdict, "NOT_RUN");

    // 5. Custom guided workflow steps
    const custom = await (await fetch(`${baseUrl}/api/agent/actions/workflow_set_steps`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        steps: [
          { id: "s1", title: "Create Inventory Table", toolHint: "db_query", qaGate: "db_schema", guidance: "Create products table in SQLite" },
          { id: "s2", title: "Build Dashboard UI", toolHint: "webapp_write_file", qaGate: "web_responsive", guidance: "Build clean mobile-first UI" }
        ]
      })
    })).json();
    assert.equal(custom.ok, true);
    assert.equal(custom.result.steps.length, 2);

    // 6. Real SQLite DB creation, insert, and parameterized SELECT
    const createRes = await (await fetch(`${baseUrl}/api/agent/actions/db_query`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, qty INTEGER NOT NULL)"
      })
    })).json();
    assert.equal(createRes.ok, true);
    assert.ok(createRes.result.tables.includes("items"));

    const insRes = await (await fetch(`${baseUrl}/api/agent/actions/db_query`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        sql: "INSERT INTO items (title, qty) VALUES (?, ?)",
        params: ["NFC Bracket", 12]
      })
    })).json();
    assert.equal(insRes.ok, true);
    assert.equal(insRes.result.changes, 1);

    const selRes = await (await fetch(`${baseUrl}/api/agent/actions/db_query`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sql: "SELECT * FROM items" })
    })).json();
    assert.equal(selRes.ok, true);
    assert.equal(selRes.result.rowCount, 1);
    assert.equal(selRes.result.rows[0].title, "NFC Bracket");
    assert.equal(selRes.result.rows[0].qty, 12);

    // 7. Write live web page to sandboxed web workspace & fetch via authenticated route + isolated preview origin
    const wr = await (await fetch(`${baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "index.html",
        content: "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"></head><body><h1>Inventory Live</h1></body></html>"
      })
    })).json();
    assert.equal(wr.ok, true);

    const unauthPrev = await fetch(`${baseUrl}/workspace-preview/`);
    assert.equal(unauthPrev.status, 401);

    const prev = await fetch(`${baseUrl}/workspace-preview/`, { headers });
    assert.equal(prev.status, 200);
    assert.ok((await prev.text()).includes("Inventory Live"));

    const isoPrev = await fetch(`${server.previewBaseUrl}/web/`);
    assert.equal(isoPrev.status, 200);
    assert.ok((await isoPrev.text()).includes("Inventory Live"));

    // 8. Web path traversal blocked with HTTP 400
    const esc = await fetch(`${baseUrl}/api/agent/actions/webapp_write_file`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "../evil.html", content: "bad" })
    });
    assert.equal(esc.status, 400);

    // 9. Authenticated /api/workspace reflects live state + DB tables (unauth returns 401)
    const unauthWs = await fetch(`${baseUrl}/api/workspace`);
    assert.equal(unauthWs.status, 401);

    const pub = await (await fetch(`${baseUrl}/api/workspace`, { headers })).json();
    assert.equal(pub.ok, true);
    assert.equal(pub.workspace.lane, "web-db");
    assert.equal(pub.database.tables[0].name, "items");
    assert.equal(pub.database.tables[0].rows, 1);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
