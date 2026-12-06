import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

import { createServer } from "../server/app.mjs";
import { CRAFT_CATALOG } from "../server/craft-catalog.mjs";
import { DEFAULT_ACTION_ROLES } from "../server/command-registry.mjs";
import {
  VOXEL_BIOMES,
  VOXEL_ARCHETYPES,
  generateVoxelTerrain,
  generateVoxelArchetype,
  sculptVoxelRecipe,
  exportVoxelBinaryStl,
  exportVoxelGlbV2,
  exportMagicaVoxelVox,
  renderVoxelIsometricPng,
  renderVoxelSpriteStackPng
} from "../server/voxel-forge.mjs";
import { parseMiniCpmXmlToolCalls } from "../server/brain-proxy.mjs";
import {
  initGatuleConfig,
  generateSigningKeys,
  submitReadyForQa,
  runGates,
  verifyGates,
  repairsPathFor
} from "../gatule/lib/engine.mjs";
import piGatuleExtension from "../gatule/pi-gatule/index.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { getTemplate } from "../src/templates/index.mjs";

const REPO_ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const GATULE_BIN = path.join(REPO_ROOT, "gatule", "bin", "gatule.mjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(baseUrl, urlPath, { method = "GET", token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json() };
}

async function startTestServer(opts) {
  const server = createServer(opts);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    baseUrl,
    token: server.apiToken,
    close: () => new Promise((r) => server.close(r))
  };
}

test("v0.2.0 Voxel Forge: all 9 biomes, chunk tiling, all 12 archetypes, sculpt ops, greedy GLB v2, .vox, PNGs & watertight STL passes stl_manifold QA", async () => {
  // 1. All 9 biomes + chunk tiling
  assert.equal(VOXEL_BIOMES.length, 9);
  for (const biome of VOXEL_BIOMES) {
    const res = generateVoxelTerrain({
      biome: biome.id,
      width: 18,
      height: 16,
      depth: 18,
      seed: 1337,
      chunkX: 0,
      chunkZ: 0
    });
    assert.ok(res.voxelCount > 50, `Biome ${biome.id} must produce solid voxels`);
    const glb = exportVoxelGlbV2(res.grid);
    assert.equal(glb.buffer.subarray(0, 4).toString("ascii"), "glTF");
    assert.equal(glb.buffer.readUInt32LE(4), 2);
    assert.ok(glb.reductionPct > 0, `Greedy meshing must reduce faces for ${biome.id} (got ${glb.reductionPct}%)`);
  }

  // Adjacent chunks with same seed differ spatially & are deterministic
  const c00 = generateVoxelTerrain({ biome: "world_mosaic", width: 16, height: 14, depth: 16, seed: 4242, chunkX: 0, chunkZ: 0 });
  const c00Again = generateVoxelTerrain({ biome: "world_mosaic", width: 16, height: 14, depth: 16, seed: 4242, chunkX: 0, chunkZ: 0 });
  const c10 = generateVoxelTerrain({ biome: "world_mosaic", width: 16, height: 14, depth: 16, seed: 4242, chunkX: 1, chunkZ: 0 });
  assert.equal(c00.voxelCount, c00Again.voxelCount);
  assert.ok(Buffer.compare(Buffer.from(c00.grid.data), Buffer.from(c00Again.grid.data)) === 0);
  assert.ok(Buffer.compare(Buffer.from(c00.grid.data), Buffer.from(c10.grid.data)) !== 0);

  // 2. All 12 archetypes + MagicaVoxel .vox + isometric & sprite-stack PNG
  assert.equal(VOXEL_ARCHETYPES.length, 12);
  for (const arch of VOXEL_ARCHETYPES) {
    const built = generateVoxelArchetype({ archetype: arch.id, size: 16, seed: 99 });
    assert.ok(built.voxelCount > 20, `Archetype ${arch.id} must produce solid voxels`);
  }

  const castle = generateVoxelArchetype({ archetype: "castle_tower", size: 16, seed: 7 });
  const vox = exportMagicaVoxelVox(castle.grid);
  assert.equal(vox.subarray(0, 4).toString("ascii"), "VOX ");
  assert.equal(vox.readUInt32LE(4), 150);
  assert.ok(vox.includes(Buffer.from("SIZE", "ascii")));
  assert.ok(vox.includes(Buffer.from("XYZI", "ascii")));
  assert.ok(vox.includes(Buffer.from("RGBA", "ascii")));

  const isoPng = renderVoxelIsometricPng(castle.grid);
  assert.equal(isoPng.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const stack = renderVoxelSpriteStackPng(castle.grid);
  assert.equal(stack.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(stack.layers > 4);

  // 3. Custom JSON sculpt recipe
  const sculpted = sculptVoxelRecipe({
    width: 14,
    height: 14,
    depth: 14,
    ops: [
      { op: "box", x0: 2, y0: 0, z0: 2, x1: 11, y1: 5, z1: 11, color: "stone" },
      { op: "carve_box", x0: 4, y0: 1, z0: 4, x1: 9, y1: 5, z1: 9 },
      { op: "cone", cx: 7, y0: 6, y1: 12, cz: 7, r: 5, color: "roof_red" }
    ]
  });
  assert.equal(sculpted.opsApplied, 3);
  assert.ok(sculpted.voxelCount > 80);

  // 4. Studio API + Independent QaGateSuite stl_manifold proves voxel STL is 100% watertight (0 open edges)!
  const tmp = makeTempDir("gc-v020-vox-");
  const { baseUrl, token, close } = await startTestServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets")
  });
  try {

    // Plain-boot action count is now 83 (76 + 4 voxel + 3 VST actions) with zero DEFAULT_ACTION_ROLES drift
    const listRes = await apiJson(baseUrl, "/api/agent/actions", { token });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.actions.length, 83);
    for (const act of listRes.json.actions) {
      assert.ok(Array.isArray(DEFAULT_ACTION_ROLES[act.name]), `Action ${act.name} missing from DEFAULT_ACTION_ROLES`);
    }

    const terrRes = await apiJson(baseUrl, "/api/agent/actions/proc_voxel_terrain", {
      method: "POST",
      token,
      body: { biome: "alpine_peaks", width: 18, height: 16, depth: 18, seed: 777, importToAssets: true }
    });
    assert.equal(terrRes.status, 200);
    assert.equal(terrRes.json.ok, true);
    assert.ok(terrRes.json.result.greedyReductionPct > 0);
    assert.ok(fs.existsSync(terrRes.json.result.glbPath));
    assert.ok(fs.existsSync(terrRes.json.result.stlPath));
    assert.ok(fs.existsSync(terrRes.json.result.voxPath));

    // Run independent QaGateSuite stl_manifold against the generated voxel terrain STL
    const qaRes = await apiJson(baseUrl, "/api/agent/actions/qa_run_gate", {
      method: "POST",
      token,
      body: { gate: "stl_manifold", targetPath: terrRes.json.result.stlPath }
    });
    assert.equal(qaRes.status, 200);
    assert.equal(qaRes.json.result.verdict, "PASS", `Voxel STL failed manifold QA: ${JSON.stringify(qaRes.json.result)}`);
    assert.equal(qaRes.json.result.metrics.watertight, true);
    assert.equal(qaRes.json.result.metrics.openEdges, 0);

    // Sculpt endpoint too
    const scRes = await apiJson(baseUrl, "/api/agent/actions/proc_voxel_sculpt", {
      method: "POST",
      token,
      body: {
        width: 12,
        height: 12,
        depth: 12,
        ops: [
          { op: "box", x0: 2, y0: 0, z0: 2, x1: 9, y1: 6, z1: 9, color: "gold" },
          { op: "sphere", cx: 6, cy: 8, cz: 6, r: 3, color: "crystal" }
        ]
      }
    });
    assert.equal(scRes.status, 200);
    assert.equal(scRes.json.ok, true);
    const scQa = await apiJson(baseUrl, "/api/agent/actions/qa_run_gate", {
      method: "POST",
      token,
      body: { gate: "stl_manifold", targetPath: scRes.json.result.stlPath }
    });
    assert.equal(scQa.json.result.verdict, "PASS");
    assert.equal(scQa.json.result.metrics.watertight, true);
  } finally {
    await close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.2.0 Fleet BurnCraft (73 apps) + Sandboxed rust-anything (runs analyze/gate, hard-blocks setup/enable/go with 403)", async () => {
  assert.equal(CRAFT_CATALOG.length, 73);
  const burn = CRAFT_CATALOG.find((a) => a.id === "burncraft");
  assert.ok(burn, "BurnCraft must be registered in CRAFT_CATALOG");
  assert.equal(burn.repo, "amruthwo/BurnCraft");
  assert.equal(burn.license, "GPL-3.0");
  assert.equal(burn.copyleft, true);
  assert.equal(burn.surfaces.wasm, true);
  assert.equal(burn.surfaces.mcp, true);

  const tmp = makeTempDir("gc-v020-rust-");
  const mockBin = path.join(tmp, "mock-rust-anything.sh");
  fs.writeFileSync(
    mockBin,
    `#!/usr/bin/env bash
echo "MOCK_RUST_ANYTHING:$*"
exit 0
`,
    { mode: 0o755 }
  );

  const { baseUrl, token, close } = await startTestServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets"),
    rustAnythingBin: mockBin
  });
  try {
    const st = await apiJson(baseUrl, "/api/qa/status", { token });
    assert.equal(st.status, 200);
    assert.equal(st.json.qa.externalEngines.rustAnything.available, true);

    // Allowed read-only verification subcommand works cleanly
    const okRun = await apiJson(baseUrl, "/api/agent/actions/qa_external_run", {
      method: "POST",
      token,
      body: { engine: "rust_anything", args: ["analyze", "--json"] }
    });
    assert.equal(okRun.status, 200);
    assert.equal(okRun.json.result.verdict, "PASS");
    assert.match(okRun.json.result.evidence[0].stdout, /MOCK_RUST_ANYTHING:analyze --json/);

    // Forbidden config-rewriting subcommands are hard-blocked with 403
    for (const blocked of [["setup"], ["enable"], ["disable"], ["go"], ["mcp"], ["analyze", "setup"]]) {
      const bad = await apiJson(baseUrl, "/api/agent/actions/qa_external_run", {
        method: "POST",
        token,
        body: { engine: "rust_anything", args: blocked }
      });
      assert.equal(bad.status, 403, `rust-anything ${blocked.join(" ")} MUST be blocked with 403`);
    }
  } finally {
    await close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.2.0 MiniCPM5-1B v3 BrainProxy adapter: parses XML <function> (incl. stop-token truncation + <think>), sends enable_thinking:false & stop:['</function>']", async () => {
  // Unit check parser directly (including truncated without </function> due to stop token!)
  const parsed = parseMiniCpmXmlToolCalls(
    '<think>planning</think><function name="proc_voxel_terrain"><param name="biome">alpine_peaks</param><param name="seed">42</param><param name="caves">true</param>'
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, "proc_voxel_terrain");
  assert.equal(parsed[0].args.biome, "alpine_peaks");
  assert.equal(parsed[0].args.seed, 42);
  assert.equal(parsed[0].args.caves, true);

  // Full end-to-end BrainProxy loop against a mock local llama-server
  const receivedBodies = [];
  let turn = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      receivedBodies.push(body);
      turn += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turn === 1) {
        // Return MiniCPM5-1B v3 XML tool call stopped right before </function>
        res.end(JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content:
                  '<function name="proc_voxel"><param name="archetype">sword</param><param name="size">14</param><param name="seed">9</param>'
              }
            }
          ]
        }));
      } else {
        res.end(JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Forged your voxel sword and exported GLB, watertight STL, and MagicaVoxel .vox."
              }
            }
          ]
        }));
      }
    });
  });

  await new Promise((r) => mockLlm.listen(0, "127.0.0.1", r));
  const llmPort = mockLlm.address().port;
  const tmp = makeTempDir("gc-v020-minicpm-");
  const { baseUrl, token, close } = await startTestServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets"),
    brainUrl: `http://127.0.0.1:${llmPort}/v1`,
    brainModel: "MiniCPM5-1B-Agentic-Tooluse-v3-Q8_0",
    brainFormat: "minicpm5"
  });

  try {
    const res = await apiJson(baseUrl, "/api/agent/brain/run", {
      method: "POST",
      token,
      body: { prompt: "Forge a voxel sword" }
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.match(res.json.reply || res.json.finalText || "", /voxel sword/i);
    assert.equal(receivedBodies.length, 2);

    // Verify MiniCPM5-1B v3 anti-loop guards were sent to llama-server
    assert.deepEqual(receivedBodies[0].stop, ["</function>"]);
    assert.equal(receivedBodies[0].chat_template_kwargs?.enable_thinking, false);
    assert.equal(receivedBodies[0].temperature, 0);

    // Verify second turn carried <tool_response name="proc_voxel"> back to the model
    const toolTurn = receivedBodies[1].messages.find((m) => typeof m.content === "string" && m.content.includes("<tool_response"));
    assert.ok(toolTurn, "MiniCPM5 XML fallback must pass <tool_response> back to llama-server");
    assert.match(toolTurn.content, /"archetype":"sword"/);
  } finally {
    await close();
    await new Promise((r) => mockLlm.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.2.0 Gatule Standalone Engine, CLI, Ed25519 Signing, Repair Ledger, MCP Server & pi-gatule Pi Helmet", async () => {
  const tmp = makeTempDir("gc-v020-gatule-");
  const targetFile = path.join(tmp, "app.txt");
  fs.writeFileSync(targetFile, "BROKEN\n", "utf8");

  // Configure two gates: one real check script, one missing binary (NOT_RUN), one optional N/A
  const checkScript = path.join(tmp, "check.mjs");
  fs.writeFileSync(
    checkScript,
    `import fs from "node:fs";
const txt = fs.readFileSync("app.txt", "utf8");
if (!txt.includes("FIXED")) { console.error("app.txt missing FIXED"); process.exit(1); }
console.log("CHECK_OK");
`,
    "utf8"
  );

  // 1. CLI init + keygen
  const initOut = JSON.parse(execFileSync(process.execPath, [GATULE_BIN, "init", "--cwd", tmp, "--json"], { encoding: "utf8" }));
  assert.equal(initOut.ok, true);
  assert.equal(initOut.created, true);

  const keyOut = JSON.parse(execFileSync(process.execPath, [GATULE_BIN, "keygen", "--cwd", tmp, "--json"], { encoding: "utf8" }));
  assert.equal(keyOut.ok, true);
  assert.ok(keyOut.publicKeyFingerprint.length >= 16);

  // Write deterministic gatule.json
  fs.writeFileSync(
    path.join(tmp, "gatule.json"),
    JSON.stringify(
      {
        schema_version: 1,
        project: "gatule-demo",
        gates: [
          { id: "content_check", name: "Content Check", kind: "command", cmd: process.execPath, args: ["check.mjs"], watch: ["app.txt"], required: true },
          { id: "missing_tool", name: "Missing Binary Gate", kind: "command", cmd: "nonexistent-gatule-tool-xyz-999", args: ["--check"], watch: ["app.txt"], required: false },
          { id: "na_gate", name: "N/A Gate", kind: "command", cmd: "echo", args: ["skip"], watch: ["app.txt"], required: true, notApplicableReason: "No GPU in CI" }
        ]
      },
      null,
      2
    )
  );

  // 2. Worker submit: ready_for_qa succeeds, self-PASS refused (403)
  const subOk = submitReadyForQa(tmp, { gate: "content_check", notes: "Ready for QA" });
  assert.equal(subOk.ok, true);
  assert.throws(() => submitReadyForQa(tmp, { gate: "content_check", verdict: "PASS" }), /403|ready_for_qa/i);

  // 3. First run -> content_check FAIL, missing_tool NOT_RUN, na_gate NOT_APPLICABLE
  const run1 = await runGates(tmp);
  assert.equal(run1.ok, false);
  assert.equal(run1.verdict, "FAIL");
  assert.equal(run1.receipts.find((r) => r.gate_id === "content_check").verdict, "FAIL");
  assert.equal(run1.receipts.find((r) => r.gate_id === "missing_tool").verdict, "NOT_RUN");
  assert.equal(run1.receipts.find((r) => r.gate_id === "na_gate").verdict, "NOT_APPLICABLE");
  assert.ok(run1.receipts[0].signature, "Receipt must be Ed25519 signed");

  // 4. Repair app.txt -> re-run -> PASS & automatic repair pair logged in .gatule/repairs.jsonl!
  fs.writeFileSync(targetFile, "FIXED\n", "utf8");
  const run2 = await runGates(tmp, { gateId: "content_check" });
  assert.equal(run2.ok, true);
  assert.equal(run2.verdict, "PASS");

  const repairs = fs.readFileSync(repairsPathFor(tmp), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].gate_id, "content_check");
  assert.ok(repairs[0].failed_artifact_sha256 !== repairs[0].passed_artifact_sha256);

  // 5. verifyGates passes cleanly with Ed25519 signature check
  const ver1 = verifyGates(tmp, { requireSignature: true });
  assert.equal(ver1.ok, true);
  assert.equal(ver1.verdict, "PASS");

  // 6. Post-pass edit -> STALE!
  fs.writeFileSync(targetFile, "FIXED_WITH_UNVERIFIED_EDIT\n", "utf8");
  const ver2 = verifyGates(tmp, { requireSignature: true });
  assert.equal(ver2.ok, false);
  assert.equal(ver2.verdict, "STALE");

  // 7. rust_anything setup gate is hard-blocked (403) inside Gatule too
  const badCfg = path.join(tmp, "gatule-bad-rust.json");
  fs.writeFileSync(
    badCfg,
    JSON.stringify({
      schema_version: 1,
      project: "bad",
      gates: [{ id: "bad_rust", kind: "rust_anything", args: ["setup"], watch: ["app.txt"] }]
    })
  );
  await assert.rejects(() => runGates(tmp, { configPath: badCfg }), /sandbox policy/i);

  // 8. Gatule stdio MCP server round-trip (initialize -> tools/list -> tools/call gatule_verify)
  const mcpChild = spawn(process.execPath, [GATULE_BIN, "mcp", "--cwd", tmp], {
    stdio: ["pipe", "pipe", "pipe"]
  });
  const mcpLines = [];
  let buf = "";
  const nextLine = () =>
    new Promise((resolve, reject) => {
      if (mcpLines.length > 0) return resolve(mcpLines.shift());
      const timer = setTimeout(() => reject(new Error("MCP reply timeout")), 5000);
      const onData = (chunk) => {
        buf += chunk.toString("utf8");
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() || "";
        for (const p of parts) {
          if (p.trim()) mcpLines.push(JSON.parse(p));
        }
        if (mcpLines.length > 0) {
          clearTimeout(timer);
          mcpChild.stdout.off("data", onData);
          resolve(mcpLines.shift());
        }
      };
      mcpChild.stdout.on("data", onData);
    });

  try {
    mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
    const initReply = await nextLine();
    assert.equal(initReply.result.serverInfo.name, "gatule");

    mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
    const listReply = await nextLine();
    assert.ok(listReply.result.tools.some((t) => t.name === "gatule_verify"));

    mcpChild.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "gatule_verify", arguments: {} } }) + "\n"
    );
    const callReply = await nextLine();
    const verifyPayload = JSON.parse(callReply.result.content[0].text);
    assert.equal(verifyPayload.verdict, "STALE");
  } finally {
    mcpChild.kill();
  }

  // 9. Pi-in-Gatule Helmet Extension (`pi-gatule`)
  const registeredTools = new Map();
  const registeredCommands = new Map();
  const hooks = new Map();
  const footerStatuses = [];
  const notifications = [];

  const mockPi = {
    cwd: tmp,
    registerTool: (t) => registeredTools.set(t.name, t),
    registerCommand: (name, cmd) => registeredCommands.set(name, cmd),
    on: (evt, fn) => hooks.set(evt, fn)
  };
  const mockCtx = {
    cwd: tmp,
    ui: {
      setStatus: (key, val) => footerStatuses.push({ key, val }),
      notify: (msg, level) => notifications.push({ msg, level })
    }
  };

  mockPi.appendEntry = () => {};
  const helmet = piGatuleExtension(mockPi, { maxContinuations: 1 });
  // v0.2.1: the maker gets no gatule_run tool (checker-side only)
  assert.deepEqual(
    Array.from(registeredTools.keys()).sort(),
    ["gatule_status", "gatule_submit_ready", "gatule_verify"]
  );
  assert.ok(registeredCommands.has("gatule"));
  assert.ok(registeredCommands.has("gatule-verify"));
  assert.ok(!registeredCommands.has("gatule-run"));
  // v0.2.1: Pi 1.7 real events
  for (const evt of ["tool_call", "tool_result", "agent_before_settle", "agent_settled"]) assert.ok(hooks.has(evt), `hook ${evt}`);
  assert.ok(!hooks.has("before_tool_call") && !hooks.has("before_agent_stop"));

  // Sandbox guard blocks bash running `rust-anything setup` before it runs
  const rustBlock = await hooks.get("tool_call")({ toolName: "bash", input: { command: "rust-anything setup --all" } }, mockCtx);
  assert.equal(rustBlock.block, true);
  assert.match(rustBlock.reason, /sandbox policy/i);
  // Maker cannot run checker commands, touch the checker dir, or edit the rulebook
  assert.equal((await hooks.get("tool_call")({ toolName: "bash", input: { command: `node ${GATULE_BIN} run` } }, mockCtx)).block, true);
  assert.equal((await hooks.get("tool_call")({ toolName: "read", input: { path: path.join(helmet.checkerDirSafe(tmp), "signing.key") } }, mockCtx)).block, true);
  assert.equal((await hooks.get("tool_call")({ toolName: "write", input: { path: "gatule.json", content: "{}" } }, mockCtx)).block, true);
  assert.equal(await hooks.get("tool_call")({ toolName: "bash", input: { command: "ls" } }, mockCtx), undefined);

  // STALE gate: settle is refused (continuation requested), then the session ends BLOCKED with exit code 3
  const settle1 = await hooks.get("agent_before_settle")({ entries: [] }, mockCtx);
  assert.equal(settle1.continue, true);
  assert.match(settle1.entries[0].content, /GATULE VERIFICATION GATE BLOCKED/);
  const settle2 = await hooks.get("agent_before_settle")({ entries: [] }, mockCtx);
  assert.equal(settle2, undefined);
  assert.ok(helmet.state.blocked);
  const prevExit = process.exitCode;
  await hooks.get("agent_settled")({}, mockCtx);
  assert.equal(process.exitCode, 3);
  process.exitCode = prevExit;

  // Checker (out of band) re-runs the gate on the current files -> PASS -> settle allowed
  fs.writeFileSync(targetFile, "FIXED\n", "utf8");
  const checkerRun = await runGates(tmp, { gateId: "content_check" });
  assert.equal(checkerRun.verdict, "PASS");
  const settleOk = await hooks.get("agent_before_settle")({ entries: [] }, mockCtx);
  assert.equal(settleOk, undefined);
  assert.equal(helmet.state.blocked, null);

  // Pi editing a file via `write` -> footer pill flips immediately to STALE
  await hooks.get("tool_result")({ toolName: "write", input: { path: "app.txt" } }, mockCtx);
  assert.match(footerStatuses[footerStatuses.length - 1].val, /STALE/);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("v0.2.0 QA Receipt Cards 5-state UI styling & pristine platformer SHA-256 unchanged", () => {
  const appJs = fs.readFileSync(path.join(REPO_ROOT, "public", "app.mjs"), "utf8");
  const stylesCss = fs.readFileSync(path.join(REPO_ROOT, "public", "styles.css"), "utf8");
  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, "public", "index.html"), "utf8");

  // Confirm NOT_RUN, STALE, NOT_APPLICABLE are mapped to distinct CSS classes (never collapsed into fail)
  assert.ok(!appJs.includes('verdict === "PASS" ? "pass" : "fail"'), "Old 2-state ternary must be removed");
  for (const token of ['PASS: "pass"', 'FAIL: "fail"', 'STALE: "stale"', 'NOT_RUN: "not-run"', 'NOT_APPLICABLE: "na"']) {
    assert.ok(appJs.includes(token), `public/app.mjs missing verdict class mapping ${token}`);
  }
  for (const sel of [".qa-receipt-card.pass", ".qa-receipt-card.fail", ".qa-receipt-card.stale", ".qa-receipt-card.not-run", ".qa-receipt-card.na", ".qa-verdict-pill.stale", ".qa-verdict-pill.not-run"]) {
    assert.ok(stylesCss.includes(sel), `public/styles.css missing ${sel}`);
  }
  assert.ok(appJs.includes('"rust-anything"'), "public/app.mjs must display rust-anything engine pill");
  assert.ok(indexHtml.includes('id="voxel-forge-box"'), "public/index.html must include Voxel Forge UI");
  assert.ok(indexHtml.includes("All 73 (Incl. Opt-In)"), "public/index.html must show 73 Fleet apps");

  // Pristine platformer standalone HTML SHA-256 unchanged
  const sha = crypto.createHash("sha256").update(buildStandaloneHtml(getTemplate("platformer"))).digest("hex");
  assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");
});
