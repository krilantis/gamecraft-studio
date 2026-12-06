/**
 * Paste Bridge (gamecraft-paste/v1) — Functional & Adversarial Verification Suite.
 *
 * Verifies:
 *  - Compact, lane-scoped block emission & multi-turn chat-AI relay
 *  - Strict builder-only execution (even when invoked by an admin session; never gatekeeper/admin)
 *  - Unchanged QA verdict authority (only QaGateSuite writes verdicts)
 *  - HTTP auth, RBAC, and CSRF enforcement on /api/agent/paste/*
 *  - Adversarial negative controls:
 *      1. Malformed blocks (no fence, broken JSON, multi-fence, bad schema, prototype pollution)
 *      2. Out-of-role calls (mixed-batch atomicity, qa_run_gate, fleet_install, verdict self-pass, SQL ATTACH)
 *      3. Replayed & out-of-order sequence numbers (including concurrent double-paste race)
 *      4. Oversized blocks (raw input, extracted block, HTTP envelope, >12 calls, deep nesting)
 *      5. Unknown actions (mixed-batch atomicity + retry on same seq) & unknown/mismatched/closed handles
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/app.mjs";
import { PASTE_PROTOCOL, PASTE_LIMITS } from "../server/paste-bridge.mjs";

async function startStudioServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-paste-"));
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
  const hdr = (tok) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${tok}`
  });
  const cleanup = async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { server, tmpDir, projectsDir, assetsDir, baseUrl, hdr, cleanup };
}

function wrapFence(obj, { prefix = "Here are the actions:\n\n", suffix = "\n\nLet me know the results.", tag = "json" } = {}) {
  return `${prefix}\`\`\`${tag}\n${JSON.stringify(obj, null, 2)}\n\`\`\`${suffix}`;
}

test("Paste Bridge happy path: lane-scoped compact blocks, multi-turn builder relay, lane switch & HTTP auth/CSRF", async () => {
  const ctx = await startStudioServer();
  try {
    // 1. Auth & role guards on /api/agent/paste/*
    const unauth = await fetch(`${ctx.baseUrl}/api/agent/paste/sessions`);
    assert.equal(unauth.status, 401);

    const viewerCreate = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-viewer"),
      body: JSON.stringify({ lane: "web-db" })
    });
    assert.equal(viewerCreate.status, 403);

    const gatekeeperCreate = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-gatekeeper"),
      body: JSON.stringify({ lane: "web-db" })
    });
    assert.equal(gatekeeperCreate.status, 403);

    // text/plain CSRF refused with 415
    const csrfPlain = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Authorization: "Bearer tok-builder" },
      body: JSON.stringify({ lane: "web-db" })
    });
    assert.equal(csrfPlain.status, 415);

    // Switch workspace to web-db first
    await fetch(`${ctx.baseUrl}/api/agent/actions/workspace_set`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "web-db" })
    });

    // 2. Start lane-scoped paste session (as builder)
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "web-db", goal: "Build a bookmark notes app" })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.match(created.session.handle, /^pb_[a-f0-9]{12}$/);
    assert.equal(created.session.role, "builder");
    assert.equal(created.session.lane, "web-db");
    assert.equal(created.session.nextSeq, 1);

    // Block must stay compact and lane-scoped (NOT the full 48+ action dump; zero admin/gatekeeper actions)
    const initialBlock = created.pasteBlock;
    assert.ok(initialBlock.length < 3000, `Initial block should be compact, got ${initialBlock.length} chars`);
    assert.ok(initialBlock.includes("[GAMECRAFT-PASTE v1 | REQUEST]"));
    assert.ok(initialBlock.includes(`handle: ${created.session.handle}`));
    assert.ok(initialBlock.includes("expect_seq: 1"));
    assert.ok(initialBlock.includes("webapp_write_file("));
    assert.ok(initialBlock.includes("db_query("));
    assert.ok(!initialBlock.includes("spawn_entity("), "web-db block should not dump game-only actions");
    assert.ok(!initialBlock.includes("qa_run_gate("), "must never advertise gatekeeper actions");
    assert.ok(!initialBlock.includes("fleet_install("), "must never advertise admin actions");

    // Verify private #builderToken is not enumerable on server.pasteBridge
    assert.equal(Object.keys(ctx.server.pasteBridge).includes("builderToken"), false);

    // 3. Turn 1: prose + fenced JSON block creates DB table, writes web page, submits ready_for_qa
    const turn1Text = wrapFence({
      protocol: PASTE_PROTOCOL,
      handle: created.session.handle,
      seq: 1,
      calls: [
        {
          action: "db_query",
          params: { sql: "CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, title TEXT NOT NULL)" }
        },
        {
          action: "db_query",
          params: { sql: "INSERT INTO bookmarks (title) VALUES (?)", params: ["GameCraft Docs"] }
        },
        {
          action: "webapp_write_file",
          params: { path: "index.html", content: "<!doctype html><html><body><h1>Bookmarks</h1></body></html>" }
        },
        {
          action: "workflow_update_step",
          params: { id: "schema", status: "ready_for_qa", notes: "Created bookmarks table with seed row" }
        }
      ]
    });

    const sub1Res = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: created.session.handle, text: turn1Text })
    });
    assert.equal(sub1Res.status, 200);
    const sub1 = await sub1Res.json();
    assert.equal(sub1.ok, true);
    assert.equal(sub1.executed, true);
    assert.equal(sub1.role, "builder");
    assert.equal(sub1.seq, 1);
    assert.equal(sub1.nextSeq, 2);
    assert.equal(sub1.results.length, 4);
    assert.ok(sub1.results.every((r) => r.ok));
    assert.ok(sub1.pasteBlock.includes("[GAMECRAFT-PASTE v1 | RESULT]"));
    assert.ok(sub1.pasteBlock.includes("completed_seq: 1"));
    assert.ok(sub1.pasteBlock.includes("expect_seq: 2"));
    assert.ok(!sub1.pasteBlock.includes("LANE ACTIONS ("), "follow-up result blocks should stay compact without re-dumping action table");

    // Verify real disk & DB state changed
    const htmlContent = fs.readFileSync(path.join(ctx.projectsDir, "_webapp", "index.html"), "utf8");
    assert.ok(htmlContent.includes("<h1>Bookmarks</h1>"));
    const dbCheck = await ctx.server.workspace.queryDatabase("SELECT title FROM bookmarks");
    assert.equal(dbCheck.rows[0].title, "GameCraft Docs");

    // 4. Turn 2: switching lane via workspace_set updates session lane and emits new lane actions
    const turn2Text = wrapFence({
      protocol: PASTE_PROTOCOL,
      handle: created.session.handle,
      seq: 2,
      calls: [
        { action: "workspace_set", params: { lane: "game" } },
        { action: "spawn_entity", params: { name: "PasteHero", x: 64, y: 96, w: 32, h: 32, type: "player" } }
      ]
    }, { tag: "gamecraft-paste" });

    const sub2Res = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: created.session.handle, text: turn2Text })
    });
    assert.equal(sub2Res.status, 200);
    const sub2 = await sub2Res.json();
    assert.equal(sub2.ok, true);
    assert.equal(sub2.lane, "game");
    assert.equal(sub2.nextSeq, 3);
    assert.ok(sub2.pasteBlock.includes("LANE CHANGED -> game ACTIONS"));
    assert.ok(sub2.pasteBlock.includes("spawn_entity("));
    assert.ok(ctx.server.session.world.entities.some((e) => e.name === "PasteHero"));

    // 5. Cookie-authenticated browser session requires X-GameCraft-Csrf: 1
    const sessRes = await fetch(`${ctx.baseUrl}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "tok-admin" })
    });
    const cookieHeader = sessRes.headers.get("set-cookie").split(";")[0];

    const noCsrf = await fetch(`${ctx.baseUrl}/api/agent/paste/block`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ handle: created.session.handle })
    });
    assert.equal(noCsrf.status, 403);

    const withCsrf = await fetch(`${ctx.baseUrl}/api/agent/paste/block`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader, "X-GameCraft-Csrf": "1" },
      body: JSON.stringify({ handle: created.session.handle })
    });
    assert.equal(withCsrf.status, 200);
    const reEmit = await withCsrf.json();
    assert.equal(reEmit.ok, true);
    assert.ok(reEmit.pasteBlock.includes("expect_seq: 3"));
  } finally {
    await ctx.cleanup();
  }
});

test("Paste Bridge Adversarial NC-1: Malformed blocks return paste-able error block with zero execution", async () => {
  const ctx = await startStudioServer();
  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "game" })
    });
    const { session } = await createRes.json();
    const initialEntityCount = ctx.server.session.world.entities.length;

    const malformedPayloads = [
      // Empty
      "   ",
      // Bare JSON without fence
      JSON.stringify({ protocol: PASTE_PROTOCOL, handle: session.handle, seq: 1, calls: [{ action: "spawn_entity", params: { name: "Bare" } }] }),
      // Unterminated fence
      `\`\`\`json\n{"handle":"${session.handle}","seq":1,"calls":[{"action":"get_state"}]}`,
      // Invalid JSON inside fence
      "```json\n{ handle: broken json }\n```",
      // Multiple JSON fences (ambiguous)
      `${wrapFence({ handle: session.handle, seq: 1, calls: [{ action: "get_state" }] })}\n${wrapFence({ handle: session.handle, seq: 1, calls: [{ action: "get_state" }] })}`,
      // Unsupported protocol
      wrapFence({ protocol: "other/v9", handle: session.handle, seq: 1, calls: [{ action: "get_state" }] }),
      // Invalid handle format
      wrapFence({ handle: "not-a-handle", seq: 1, calls: [{ action: "get_state" }] }),
      // Non-positive / non-integer seq
      wrapFence({ handle: session.handle, seq: 0, calls: [{ action: "get_state" }] }),
      wrapFence({ handle: session.handle, seq: 1.5, calls: [{ action: "get_state" }] }),
      wrapFence({ handle: session.handle, seq: "1", calls: [{ action: "get_state" }] }),
      // Empty calls array
      wrapFence({ handle: session.handle, seq: 1, calls: [] }),
      // Missing action / array params
      wrapFence({ handle: session.handle, seq: 1, calls: [{ params: {} }] }),
      wrapFence({ handle: session.handle, seq: 1, calls: [{ action: "get_state", params: ["bad"] }] }),
      // Prototype pollution key
      `\`\`\`json\n{"protocol":"gamecraft-paste/v1","handle":"${session.handle}","seq":1,"calls":[{"action":"spawn_entity","params":{"name":"P","__proto__":{"polluted":true}}}]}\n\`\`\``
    ];

    for (const bad of malformedPayloads) {
      const res = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ handle: session.handle, text: bad })
      });
      assert.equal(res.status, 400, `Expected 400 for malformed payload: ${bad.slice(0, 60)}`);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.code, "MALFORMED_BLOCK");
      assert.equal(body.executed, false);
      assert.ok(body.pasteBlock.includes("[GAMECRAFT-PASTE v1 | ERROR]"));
      assert.ok(body.pasteBlock.includes("executed: false (0 calls ran)"));
    }

    // Zero mutations occurred & seq 1 is still unconsumed
    assert.equal(ctx.server.session.world.entities.length, initialEntityCount);
    assert.equal(ctx.server.pasteBridge.getSession(session.handle).nextSeq, 1);
    assert.equal(({}).polluted, undefined);
  } finally {
    await ctx.cleanup();
  }
});

test("Paste Bridge Adversarial NC-2: Out-of-role calls & verdict forging refused (even from admin caller; atomic zero execution)", async () => {
  const ctx = await startStudioServer();
  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-admin"),
      body: JSON.stringify({ lane: "game" })
    });
    const { session } = await createRes.json();
    const initialEntityCount = ctx.server.session.world.entities.length;

    // 1. Mixed batch: valid builder call + gatekeeper qa_run_gate -> ZERO calls execute, even with admin HTTP token!
    for (const forbiddenAction of ["qa_run_gate", "qa_run_lane_suite", "qa_external_run", "fleet_install", "fleet_run"]) {
      for (const callerTok of ["tok-builder", "tok-admin"]) {
        const res = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
          method: "POST",
          headers: ctx.hdr(callerTok),
          body: JSON.stringify({
            handle: session.handle,
            text: wrapFence({
              protocol: PASTE_PROTOCOL,
              handle: session.handle,
              seq: 1,
              calls: [
                { action: "spawn_entity", params: { name: "SneakyBeforeForbidden", x: 10, y: 10 } },
                { action: forbiddenAction, params: {} }
              ]
            })
          })
        });
        assert.equal(res.status, 403, `${forbiddenAction} via ${callerTok} must return 403`);
        const body = await res.json();
        assert.equal(body.ok, false);
        assert.equal(body.code, "FORBIDDEN_ACTION");
        assert.equal(body.executed, false);
        assert.equal(body.role, "builder");
        assert.ok(body.pasteBlock.includes("[GAMECRAFT-PASTE v1 | ERROR]"));
        assert.ok(body.pasteBlock.includes("code: FORBIDDEN_ACTION"));
        assert.ok(body.pasteBlock.includes("executed: false (0 calls ran)"));
      }
    }

    // Confirm atomic zero execution: SneakyBeforeForbidden was NEVER spawned and seq is still 1
    assert.equal(ctx.server.session.world.entities.length, initialEntityCount);
    assert.equal(ctx.server.pasteBridge.getSession(session.handle).nextSeq, 1);

    // 2. Verdict-forging attempt via builder-permitted workflow_update_step(status='passed')
    const forgeRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-admin"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 1,
          calls: [
            { action: "workflow_update_step", params: { id: "design", status: "passed", qaPassed: true } }
          ]
        })
      })
    });
    assert.equal(forgeRes.status, 200);
    const forge = await forgeRes.json();
    assert.equal(forge.ok, false);
    assert.equal(forge.results[0].ok, false);
    assert.equal(forge.results[0].status, 403);
    assert.ok(forge.pasteBlock.includes("ERROR (403)"));

    // Step verdict MUST remain NOT_RUN / qaPassed null (only QaGateSuite can issue verdicts)
    const wsState = ctx.server.workspace.getState();
    const designStep = wsState.steps.find((s) => s.id === "design");
    assert.notEqual(designStep.status, "passed");
    assert.equal(designStep.verdict, "NOT_RUN");
    assert.equal(designStep.qaPassed, null);

    // 3. SQLite ATTACH escape attempted via Paste Bridge db_query -> refused with 403, zero external file
    const escapePath = path.join(ctx.tmpDir, "paste-escaped.db");
    const sqlRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 2,
          calls: [
            { action: "db_query", params: { sql: `ATTACH DATABASE '${escapePath}' AS pwn` } }
          ]
        })
      })
    });
    const sqlBody = await sqlRes.json();
    assert.equal(sqlBody.ok, false);
    assert.equal(sqlBody.results[0].status, 403);
    assert.equal(fs.existsSync(escapePath), false);
  } finally {
    await ctx.cleanup();
  }
});

test("Paste Bridge Adversarial NC-3: Replayed sequence (sequential & concurrent) and out-of-order seq are strict no-ops", async () => {
  const ctx = await startStudioServer();
  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "game" })
    });
    const { session } = await createRes.json();
    const beforeCount = ctx.server.session.world.entities.length;

    const seq1Payload = wrapFence({
      protocol: PASTE_PROTOCOL,
      handle: session.handle,
      seq: 1,
      calls: [{ action: "spawn_entity", params: { name: "OnceOnlyHero", x: 32, y: 32 } }]
    });

    // First paste of seq 1 succeeds
    const firstRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle, text: seq1Payload })
    });
    assert.equal(firstRes.status, 200);
    const first = await firstRes.json();
    assert.equal(first.ok, true);
    assert.equal(first.nextSeq, 2);
    assert.equal(ctx.server.session.world.entities.length, beforeCount + 1);

    // Pasting the exact same seq 1 block again -> 409 REPLAYED_SEQUENCE, zero double execution
    const replayRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle, text: seq1Payload })
    });
    assert.equal(replayRes.status, 409);
    const replay = await replayRes.json();
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "REPLAYED_SEQUENCE");
    assert.equal(replay.replayed, true);
    assert.equal(replay.executed, false);
    assert.equal(replay.expectedSeq, 2);
    assert.ok(replay.pasteBlock.includes("[GAMECRAFT-PASTE v1 | ERROR]"));
    assert.ok(replay.pasteBlock.includes("code: REPLAYED_SEQUENCE"));
    assert.ok(replay.pasteBlock.includes("expect_seq: 2"));
    assert.equal(ctx.server.session.world.entities.length, beforeCount + 1, "replay must NEVER spawn a second entity");

    // Out-of-order future seq 7 -> 409 SEQUENCE_MISMATCH, zero execution
    const futureRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 7,
          calls: [{ action: "spawn_entity", params: { name: "FutureHero", x: 10, y: 10 } }]
        })
      })
    });
    assert.equal(futureRes.status, 409);
    const future = await futureRes.json();
    assert.equal(future.code, "SEQUENCE_MISMATCH");
    assert.equal(future.executed, false);
    assert.equal(ctx.server.session.world.entities.length, beforeCount + 1);

    // Concurrent double-paste race on seq 2: exactly ONE executes, ONE is rejected as REPLAYED_SEQUENCE
    const seq2Payload = wrapFence({
      protocol: PASTE_PROTOCOL,
      handle: session.handle,
      seq: 2,
      calls: [{ action: "spawn_entity", params: { name: "RaceHero", x: 48, y: 48 } }]
    });
    const [rA, rB] = await Promise.all([
      fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ handle: session.handle, text: seq2Payload })
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
        method: "POST",
        headers: ctx.hdr("tok-builder"),
        body: JSON.stringify({ handle: session.handle, text: seq2Payload })
      }).then(async (r) => ({ status: r.status, body: await r.json() }))
    ]);
    const statuses = [rA.status, rB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(
      ctx.server.session.world.entities.filter((e) => e.name === "RaceHero").length,
      1,
      "concurrent double-paste must execute exactly once"
    );
  } finally {
    await ctx.cleanup();
  }
});

test("Paste Bridge Adversarial NC-4: Oversized raw input, block, HTTP body, call count, and deep nesting rejected cleanly", async () => {
  const ctx = await startStudioServer();
  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "web-db" })
    });
    const { session } = await createRes.json();

    // 1. Raw input > 64 KiB
    const hugeProse = `${"A".repeat(PASTE_LIMITS.maxInputBytes + 1024)}\n${wrapFence({
      handle: session.handle,
      seq: 1,
      calls: [{ action: "get_state" }]
    })}`;
    const rawRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle, text: hugeProse })
    });
    assert.equal(rawRes.status, 413);
    const rawBody = await rawRes.json();
    assert.equal(rawBody.code, "OVERSIZED_BLOCK");
    assert.equal(rawBody.executed, false);
    assert.ok(rawBody.pasteBlock.includes("[GAMECRAFT-PASTE v1 | ERROR]"));

    // 2. Extracted JSON block > 48 KiB (within 64 KiB raw input)
    const hugeBlock = wrapFence({
      protocol: PASTE_PROTOCOL,
      handle: session.handle,
      seq: 1,
      calls: [{ action: "set_design_md", params: { content: "X".repeat(PASTE_LIMITS.maxBlockBytes + 512) } }]
    }, { prefix: "", suffix: "" });
    assert.ok(Buffer.byteLength(hugeBlock, "utf8") < PASTE_LIMITS.maxInputBytes);
    const blkRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle, text: hugeBlock })
    });
    assert.equal(blkRes.status, 413);
    const blkBody = await blkRes.json();
    assert.equal(blkBody.code, "OVERSIZED_BLOCK");
    assert.equal(blkBody.executed, false);

    // 3. HTTP envelope > 256 KiB -> clean 413 JSON with paste-able error block (no socket crash)
    const hugeHttp = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle, text: "Z".repeat(PASTE_LIMITS.maxHttpBytes + 4096) })
    });
    assert.equal(hugeHttp.status, 413);
    const httpBody = await hugeHttp.json();
    assert.equal(httpBody.code, "OVERSIZED_BLOCK");
    assert.equal(httpBody.executed, false);
    assert.ok(httpBody.pasteBlock.includes("code: OVERSIZED_BLOCK"));

    // 4. Too many calls per turn (> 12)
    const tooManyCalls = Array.from({ length: PASTE_LIMITS.maxCallsPerTurn + 1 }, () => ({ action: "get_state", params: {} }));
    const callsRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({ protocol: PASTE_PROTOCOL, handle: session.handle, seq: 1, calls: tooManyCalls })
      })
    });
    assert.equal(callsRes.status, 413);
    const callsBody = await callsRes.json();
    assert.equal(callsBody.code, "OVERSIZED_BLOCK");
    assert.equal(callsBody.executed, false);

    // 5. Excessive JSON nesting depth (> 16)
    let nested = { leaf: true };
    for (let i = 0; i < PASTE_LIMITS.maxJsonDepth + 3; i++) {
      nested = { child: nested };
    }
    const depthRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({ protocol: PASTE_PROTOCOL, handle: session.handle, seq: 1, calls: [{ action: "get_state", params: nested }] })
      })
    });
    assert.equal(depthRes.status, 413);
    const depthBody = await depthRes.json();
    assert.equal(depthBody.code, "OVERSIZED_BLOCK");
    assert.equal(depthBody.executed, false);

    // Seq 1 was never consumed
    assert.equal(ctx.server.pasteBridge.getSession(session.handle).nextSeq, 1);
  } finally {
    await ctx.cleanup();
  }
});

test("Paste Bridge Adversarial NC-5: Unknown actions (atomic zero execution + retry on same seq) & unknown/mismatched/closed handles", async () => {
  const ctx = await startStudioServer();
  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/agent/paste/session`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ lane: "game" })
    });
    const { session } = await createRes.json();
    const initialEntityCount = ctx.server.session.world.entities.length;

    // 1. Mixed batch with valid builder action + unknown action -> ZERO calls execute, seq 1 preserved
    const unknownRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 1,
          calls: [
            { action: "spawn_entity", params: { name: "GhostBeforeUnknown", x: 1, y: 1 } },
            { action: "nonexistent_super_action", params: {} }
          ]
        })
      })
    });
    assert.equal(unknownRes.status, 400);
    const unknownBody = await unknownRes.json();
    assert.equal(unknownBody.ok, false);
    assert.equal(unknownBody.code, "UNKNOWN_ACTION");
    assert.equal(unknownBody.executed, false);
    assert.ok(unknownBody.pasteBlock.includes("[GAMECRAFT-PASTE v1 | ERROR]"));
    assert.ok(unknownBody.pasteBlock.includes("nonexistent_super_action"));
    assert.equal(ctx.server.session.world.entities.length, initialEntityCount, "first valid call must NOT run when second call is unknown");
    assert.equal(ctx.server.pasteBridge.getSession(session.handle).nextSeq, 1);

    // AI can immediately retry seq 1 with a valid block and succeed
    const retryRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 1,
          calls: [{ action: "spawn_entity", params: { name: "RetryHero", x: 20, y: 20 } }]
        })
      })
    });
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(retryBody.ok, true);
    assert.equal(retryBody.nextSeq, 2);
    assert.ok(ctx.server.session.world.entities.some((e) => e.name === "RetryHero"));

    // 2. Unknown handle -> 404 UNKNOWN_HANDLE
    const badHandleRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: "pb_deadbeefcafe",
          seq: 1,
          calls: [{ action: "get_state", params: {} }]
        })
      })
    });
    assert.equal(badHandleRes.status, 404);
    const badHandleBody = await badHandleRes.json();
    assert.equal(badHandleBody.code, "UNKNOWN_HANDLE");
    assert.equal(badHandleBody.executed, false);
    assert.ok(badHandleBody.pasteBlock.includes("code: UNKNOWN_HANDLE"));

    // 3. Expected handle mismatch -> 400 HANDLE_MISMATCH
    const mismatchRes = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        handle: session.handle,
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: "pb_deadbeefcafe",
          seq: 2,
          calls: [{ action: "get_state", params: {} }]
        })
      })
    });
    assert.equal(mismatchRes.status, 400);
    const mismatchBody = await mismatchRes.json();
    assert.equal(mismatchBody.code, "HANDLE_MISMATCH");
    assert.equal(mismatchBody.executed, false);

    // 4. Closing a session invalidates subsequent pastes on that handle
    const closeRes = await fetch(`${ctx.baseUrl}/api/agent/paste/close`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({ handle: session.handle })
    });
    assert.equal(closeRes.status, 200);
    const afterClose = await fetch(`${ctx.baseUrl}/api/agent/paste/submit`, {
      method: "POST",
      headers: ctx.hdr("tok-builder"),
      body: JSON.stringify({
        text: wrapFence({
          protocol: PASTE_PROTOCOL,
          handle: session.handle,
          seq: 2,
          calls: [{ action: "get_state", params: {} }]
        })
      })
    });
    assert.equal(afterClose.status, 404);
    assert.equal((await afterClose.json()).code, "UNKNOWN_HANDLE");
  } finally {
    await ctx.cleanup();
  }
});
