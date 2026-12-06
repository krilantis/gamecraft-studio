import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createServer } from "../server/app.mjs";

function startServer(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-agent-test-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: opts.apiToken || "test-secret-token"
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        tmpDir,
        token: server.apiToken,
        baseUrl: `http://127.0.0.1:${addr.port}`
      });
    });
  });
}

test("Agent Control API enforces token auth and exposes command registry", async () => {
  const ctx = await startServer();
  try {
    // Unauthorized without token
    const unauth = await fetch(`${ctx.baseUrl}/api/agent/actions`);
    assert.equal(unauth.status, 401);

    // Wrong token
    const bad = await fetch(`${ctx.baseUrl}/api/agent/actions`, {
      headers: { Authorization: "Bearer wrong-token" }
    });
    assert.equal(bad.status, 401);

    // Valid Bearer token
    const okRes = await fetch(`${ctx.baseUrl}/api/agent/actions`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    });
    assert.equal(okRes.status, 200);
    const data = await okRes.json();
    assert.equal(data.ok, true);
    const names = data.actions.map((a) => a.name);
    assert.ok(names.includes("get_scene"));
    assert.ok(names.includes("spawn_entity"));
    assert.ok(names.includes("step"));
    assert.ok(names.includes("export_html"));
  } finally {
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("Agent Control API executes named actions end-to-end and broadcasts SSE events", async () => {
  const ctx = await startServer();
  const headers = {
    "Content-Type": "application/json",
    "x-api-token": ctx.token
  };

  try {
    // Open SSE stream via Authorization/x-api-token header (query-string ?token= is rejected)
    const sseChunks = [];
    const sseReq = http.get(`${ctx.baseUrl}/api/agent/events`, { headers: { "x-api-token": ctx.token } }, (res) => {
      assert.equal(res.statusCode, 200);
      res.on("data", (chunk) => sseChunks.push(chunk.toString("utf8")));
    });

    await new Promise((r) => setTimeout(r, 80));

    // Spawn entity via /api/agent/actions/spawn_entity
    const spawnRes = await fetch(`${ctx.baseUrl}/api/agent/actions/spawn_entity`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        entity: {
          id: "bot_1",
          name: "BotBox",
          transform: { x: 100, y: 100, w: 32, h: 32 },
          script: { code: "exports.onStart = (api) => { api.log('bot started'); };" }
        }
      })
    });
    assert.equal(spawnRes.status, 200);
    const spawnJson = await spawnRes.json();
    assert.equal(spawnJson.ok, true);
    assert.equal(spawnJson.result.entity.id, "bot_1");

    // Patch entity via /api/agent/action
    const patchRes = await fetch(`${ctx.baseUrl}/api/agent/action`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "update_entity",
        params: { id: "bot_1", patch: { transform: { x: 240 } } }
      })
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.result.entity.transform.x, 240);
    assert.equal(patchJson.result.entity.transform.y, 100);

    // Step simulation 10 frames and read logs
    const stepRes = await fetch(`${ctx.baseUrl}/api/agent/actions/step`, {
      method: "POST",
      headers,
      body: JSON.stringify({ frames: 10 })
    });
    assert.equal(stepRes.status, 200);
    const stepJson = await stepRes.json();
    assert.equal(stepJson.result.frames, 10);

    const logsRes = await fetch(`${ctx.baseUrl}/api/agent/actions/get_console_logs`, {
      method: "POST",
      headers,
      body: "{}"
    });
    const logsJson = await logsRes.json();
    assert.ok(logsJson.result.logs.some((l) => l.message.includes("bot started")));

    // Reset & delete entity
    await fetch(`${ctx.baseUrl}/api/agent/actions/reset`, { method: "POST", headers, body: "{}" });
    const delRes = await fetch(`${ctx.baseUrl}/api/agent/actions/delete_entity`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "bot_1" })
    });
    assert.equal(delRes.status, 200);

    // Export HTML
    const expRes = await fetch(`${ctx.baseUrl}/api/agent/actions/export_html`, {
      method: "POST",
      headers,
      body: "{}"
    });
    const expJson = await expRes.json();
    assert.ok(expJson.result.html.includes("<!doctype html>") || expJson.result.html.includes("<!DOCTYPE html>"));

    // Unknown action returns 404
    const unkRes = await fetch(`${ctx.baseUrl}/api/agent/actions/nope`, {
      method: "POST",
      headers,
      body: "{}"
    });
    assert.equal(unkRes.status, 404);

    await new Promise((r) => setTimeout(r, 80));
    sseReq.destroy();
    const joined = sseChunks.join("");
    assert.ok(joined.includes("event: connected"), "SSE should send connected event");
    assert.ok(joined.includes("event: scene_changed"), "SSE should broadcast scene_changed");
    assert.ok(joined.includes("BotBox"), "SSE scene_changed should include spawned BotBox");
  } finally {
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("get_state succeeds on all shipped templates (platformer, arena, blank) including entities without physics", async () => {
  const { createHash } = await import("node:crypto");
  const ctx = await startServer();
  const headers = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${ctx.token}`
  };

  try {
    for (const tplId of ["platformer", "arena", "blank"]) {
      const loadRes = await fetch(`${ctx.baseUrl}/api/agent/actions/load_template`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: tplId })
      });
      assert.equal(loadRes.status, 200);

      const stateRes = await fetch(`${ctx.baseUrl}/api/agent/actions/get_state`, {
        method: "POST",
        headers,
        body: "{}"
      });
      assert.equal(stateRes.status, 200, `get_state should return 200 on ${tplId}`);
      const stateJson = await stateRes.json();
      assert.equal(stateJson.ok, true);
      assert.ok(Array.isArray(stateJson.result.entities));
      assert.ok(stateJson.result.entities.length > 0, `${tplId} should have entities`);
      for (const ent of stateJson.result.entities) {
        assert.equal(typeof ent.x, "number");
        assert.equal(typeof ent.y, "number");
        assert.equal(typeof ent.vx, "number");
        assert.equal(typeof ent.vy, "number");
        assert.equal(typeof ent.grounded, "boolean");
      }

      if (tplId === "platformer") {
        const expRes = await fetch(`${ctx.baseUrl}/api/agent/actions/export_html`, {
          method: "POST",
          headers,
          body: "{}"
        });
        assert.equal(expRes.status, 200);
        const expJson = await expRes.json();
        const hash = createHash("sha256").update(expJson.result.html, "utf8").digest("hex");
        assert.ok(hash.startsWith("38737373"), `Expected platformer export_html sha256 to start with 38737373, got ${hash}`);
      }
    }

    // Custom audio import via import_asset (WAV base64) + syncs to session.audio
    const wavB64 = Buffer.from("RIFF$\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0D\xac\0\0\x88X\x01\0\x02\0\x10\0data\0\0\0\0", "binary").toString("base64");
    const audRes = await fetch(`${ctx.baseUrl}/api/agent/actions/import_asset`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "laser.wav", kind: "audio", content: wavB64, mimeType: "audio/wav" })
    });
    assert.equal(audRes.status, 200);
    const audJson = await audRes.json();
    assert.equal(audJson.result.asset.kind, "audio");
    assert.equal(ctx.server.session.audio.hasClip("laser"), true);
    assert.equal(ctx.server.session.audio.hasClip("laser.wav"), true);
  } finally {
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("Brain proxy refuses requests without agent token and never leaks provider key", async () => {
  const ctx = await startServer();
  // Configure a brain key directly on brainProxy
  ctx.server.brainProxy.brainUrl = "http://127.0.0.1:9999/v1/chat/completions";
  ctx.server.brainProxy.brainKey = "super-secret-provider-key";
  try {
    for (const [method, endpoint] of [
      ["GET", "/api/agent/brain/status"],
      ["POST", "/api/agent/brain/run"],
      ["POST", "/api/agent/brain/stop"]
    ]) {
      const res = await fetch(`${ctx.baseUrl}${endpoint}`, {
        method,
        headers: method === "POST" ? { "Content-Type": "application/json" } : {},
        body: method === "POST" ? "{}" : undefined
      });
      assert.equal(res.status, 401, `${method} ${endpoint} should require agent token`);
    }

    const statusRes = await fetch(`${ctx.baseUrl}/api/agent/brain/status`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    });
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.ok(!statusText.includes("super-secret-provider-key"), "Provider key must never be returned");
    const statusJson = JSON.parse(statusText);
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.hasKey, true);
  } finally {
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("Scripted fake brain round-trips spawn_entity, step, and get_state through BrainProxy", async () => {
  let turn = 0;
  let seenToolsCount = 0;
  let seenAuth = "";

  const fakeBrain = http.createServer((req, res) => {
    seenAuth = req.headers.authorization || "";
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seenToolsCount = Array.isArray(body.tools) ? body.tools.length : 0;
      turn += 1;
      let message;
      if (turn === 1) {
        message = {
          role: "assistant",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "spawn_entity",
                arguments: JSON.stringify({
                  entity: { id: "brain_bot", name: "BrainBot", transform: { x: 150, y: 120, w: 32, h: 32 } }
                })
              }
            }
          ]
        };
      } else if (turn === 2) {
        message = {
          role: "assistant",
          tool_calls: [
            {
              id: "call_2",
              type: "function",
              function: { name: "step", arguments: JSON.stringify({ frames: 5 }) }
            }
          ]
        };
      } else if (turn === 3) {
        message = {
          role: "assistant",
          tool_calls: [
            {
              id: "call_3",
              type: "function",
              function: { name: "get_state", arguments: "{}" }
            }
          ]
        };
      } else {
        message = { role: "assistant", content: "Spawned BrainBot, stepped 5 frames, and verified state." };
      }

      const payload = JSON.stringify({ choices: [{ message }] });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });

  await new Promise((r) => fakeBrain.listen(0, "127.0.0.1", r));
  const brainPort = fakeBrain.address().port;

  const ctx = await startServer();
  ctx.server.brainProxy.brainUrl = `http://127.0.0.1:${brainPort}/v1/chat/completions`;
  ctx.server.brainProxy.brainKey = "fake-provider-key";

  try {
    const runRes = await fetch(`${ctx.baseUrl}/api/agent/brain/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.token}`
      },
      body: JSON.stringify({ prompt: "Spawn BrainBot, step 5 frames, and check state." })
    });
    assert.equal(runRes.status, 200);
    const runJson = await runRes.json();
    assert.equal(runJson.ok, true);
    assert.equal(runJson.stopped, false);
    assert.equal(seenAuth, "Bearer fake-provider-key");
    assert.equal(seenToolsCount, ctx.server.registry.list("builder").length);
    assert.ok(seenToolsCount < ctx.server.registry.list("admin").length, "Builder Brain must not receive admin/gatekeeper tools");
    assert.deepEqual(
      runJson.steps.map((s) => [s.action, s.ok]),
      [["spawn_entity", true], ["step", true], ["get_state", true]]
    );
    assert.ok(runJson.reply.includes("BrainBot"));
    assert.ok(ctx.server.session.world.getEntity("brain_bot"));
  } finally {
    fakeBrain.close();
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("BrainProxy stop halts an active brain run mid-task", async () => {
  const slowBrain = http.createServer((_req, _res) => {
    // Intentionally hold open until aborted
  });
  await new Promise((r) => slowBrain.listen(0, "127.0.0.1", r));
  const brainPort = slowBrain.address().port;

  const ctx = await startServer();
  ctx.server.brainProxy.brainUrl = `http://127.0.0.1:${brainPort}/v1/chat/completions`;

  try {
    const runPromise = fetch(`${ctx.baseUrl}/api/agent/brain/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.token}`
      },
      body: JSON.stringify({ prompt: "Hang until stopped" })
    });

    await new Promise((r) => setTimeout(r, 80));
    const stopRes = await fetch(`${ctx.baseUrl}/api/agent/brain/stop`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.token}`
      },
      body: "{}"
    });
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.stopped, true);

    const runRes = await runPromise;
    assert.equal(runRes.status, 200);
    const runJson = await runRes.json();
    assert.equal(runJson.stopped, true);
  } finally {
    slowBrain.close();
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test("Step 1 Core Studio: set_input, import_asset content, discovery, update_scene, undo, DESIGN.md, history/clear, and Anthropic wire format", async () => {
  const seenRequests = [];
  const fakeAnthropic = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seenRequests.push({ headers: req.headers, body });
      const hasToolResult = body.messages.some(
        (m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result")
      );
      let resp;
      if (!hasToolResult && seenRequests.length === 1) {
        resp = {
          content: [
            {
              type: "tool_use",
              id: "tu_1",
              name: "spawn_entity",
              input: { entity: { id: "anth_ent", name: "AnthropicBox", transform: { x: 40, y: 40, w: 24, h: 24 } } }
            }
          ]
        };
      } else {
        resp = {
          content: [{ type: "text", text: "Done via Anthropic format." }]
        };
      }
      const payload = JSON.stringify(resp);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });

  await new Promise((r) => fakeAnthropic.listen(0, "127.0.0.1", r));
  const port = fakeAnthropic.address().port;

  const ctx = await startServer();
  ctx.server.brainProxy.brainUrl = `http://127.0.0.1:${port}/v1/messages`;
  ctx.server.brainProxy.brainKey = "anth-secret";
  ctx.server.brainProxy.brainFormat = "anthropic";

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${ctx.token}`
  };

  try {
    // 1. set_input works cleanly
    const inRes = await fetch(`${ctx.baseUrl}/api/agent/actions/set_input`, {
      method: "POST",
      headers,
      body: JSON.stringify({ key: "right", pressed: true })
    });
    assert.equal(inRes.status, 200);
    assert.equal(ctx.server.session.input.isDown("right"), true);

    // 2. import_asset accepts { name, content } with raw <svg>
    const impRes = await fetch(`${ctx.baseUrl}/api/agent/actions/import_asset`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "star.svg",
        content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="gold"/></svg>'
      })
    });
    assert.equal(impRes.status, 200);
    const impJson = await impRes.json();
    assert.equal(impJson.ok, true);
    assert.equal(impJson.result.asset.name, "star.svg");

    // 3. list_templates, list_projects, list_assets, update_scene
    const lt = await (await fetch(`${ctx.baseUrl}/api/agent/actions/list_templates`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(lt.result.templates.length, 3);

    const la = await (await fetch(`${ctx.baseUrl}/api/agent/actions/list_assets`, { method: "POST", headers, body: "{}" })).json();
    assert.ok(la.result.assets.some((a) => a.name === "star.svg"));

    const us = await (await fetch(`${ctx.baseUrl}/api/agent/actions/update_scene`, {
      method: "POST",
      headers,
      body: JSON.stringify({ bgColor: "#112233", gravityY: 420 })
    })).json();
    assert.equal(us.result.scene.bgColor, "#112233");
    assert.equal(us.result.scene.gravityY, 420);

    // 4. set_design_md & get_design_md
    await fetch(`${ctx.baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "# Palette\nUse #ff00aa neon pink." })
    });
    const gd = await (await fetch(`${ctx.baseUrl}/api/agent/actions/get_design_md`, { method: "POST", headers, body: "{}" })).json();
    assert.ok(gd.result.designMd.includes("#ff00aa"));

    // 5. Anthropic brain run injects DESIGN.md, spawns entity, saves history
    const run1 = await (await fetch(`${ctx.baseUrl}/api/agent/brain/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "Spawn AnthropicBox" })
    })).json();
    assert.equal(run1.ok, true);
    assert.equal(seenRequests[0].headers["x-api-key"], "anth-secret");
    assert.ok(seenRequests[0].body.system.includes("#ff00aa"), "DESIGN.md should be injected into system prompt");
    assert.ok(ctx.server.session.world.getEntity("anth_ent"), "AnthropicBox should exist");

    // 6. Second prompt carries conversation history
    const run2 = await (await fetch(`${ctx.baseUrl}/api/agent/brain/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "Follow-up prompt" })
    })).json();
    assert.equal(run2.ok, true);
    const lastReq = seenRequests[seenRequests.length - 1];
    assert.ok(lastReq.body.messages.some((m) => m.content === "Spawn AnthropicBox"), "History should persist across runs");

    // 7. Undo reverts the brain run(s)
    await fetch(`${ctx.baseUrl}/api/agent/actions/undo`, { method: "POST", headers, body: "{}" });
    const undo2 = await (await fetch(`${ctx.baseUrl}/api/agent/actions/undo`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(undo2.result.undone, true);
    assert.equal(ctx.server.session.world.getEntity("anth_ent"), null, "Undo should restore pre-brain scene");

    // 8. Clear history
    const clr = await (await fetch(`${ctx.baseUrl}/api/agent/brain/clear`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(clr.cleared, true);
    assert.equal(ctx.server.brainProxy.history.length, 0);
  } finally {
    fakeAnthropic.close();
    ctx.server.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});
