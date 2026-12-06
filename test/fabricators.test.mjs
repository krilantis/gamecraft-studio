import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/app.mjs";

function writeMockMcpBridge(dir) {
  const scriptPath = path.join(dir, "mock-artcraft-mcp.mjs");
  fs.writeFileSync(
    scriptPath,
    `import fs from "node:fs";
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.id === undefined) return;

  let result;
  if (msg.method === "initialize") {
    result = { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-artcraft-bridge", version: "0.1.0" } };
  } else if (msg.method === "tools/call") {
    const { name, arguments: args = {} } = msg.params || {};
    if (name === "artcraft_apps") {
      result = { content: [{ type: "text", text: JSON.stringify({ installed: ["vectorcraft", "photocraft"], missing: [], installed_count: 2 }) }] };
    } else if (name === "artcraft_discover") {
      result = { content: [{ type: "text", text: JSON.stringify({ app: args.app, matches: ["shape.create", "export.svg"] }) }] };
    } else if (name === "artcraft_run") {
      if (args.output) {
        fs.writeFileSync(args.output, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#38bdf8"/></svg>', "utf8");
      }
      result = { content: [{ type: "text", text: JSON.stringify({ exit_code: 0, steps_ran: (args.steps || []).length, output: args.output || null }) }] };
    } else if (name === "artcraft_cli") {
      result = { content: [{ type: "text", text: JSON.stringify({ exit_code: 0, app: args.app, args: args.args }) }] };
    } else if (name === "artcraft_help") {
      result = { content: [{ type: "text", text: JSON.stringify({ app: args.app, help: "Usage: vectorcraft [options]" }) }] };
    } else {
      result = { isError: true, content: [{ type: "text", text: "Unknown mock tool" }] };
    }
  } else {
    result = {};
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
});
`,
    "utf8"
  );
  return scriptPath;
}

test("Fabricator 1 (ArtCraft MCP Bridge): exposes 5 tools, round-trips MCP stdio, blocks path escape, and auto-imports generated assets", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-fab1-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const mockScript = writeMockMcpBridge(tmpDir);

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: "fab1-token",
    artcraftBridge: [process.execPath, mockScript],
    artcraftOutputDir: assetsDir
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer fab1-token"
  };

  try {
    // 1. All 5 ArtCraft actions registered
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const tool of ["artcraft_apps", "artcraft_discover", "artcraft_run", "artcraft_cli", "artcraft_help"]) {
      assert.ok(names.includes(tool), `Missing ArtCraft action: ${tool}`);
    }

    // 2. artcraft_apps
    const apps = await (await fetch(`${baseUrl}/api/agent/actions/artcraft_apps`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(apps.ok, true);
    assert.equal(apps.result.installed_count, 2);

    // 3. artcraft_discover
    const disc = await (await fetch(`${baseUrl}/api/agent/actions/artcraft_discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "vectorcraft", filter: "shape", limit: 5 })
    })).json();
    assert.ok(disc.result.matches.includes("shape.create"));

    // 4. artcraft_run generates SVG inside sandbox and auto-imports it into live scene
    const run = await (await fetch(`${baseUrl}/api/agent/actions/artcraft_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        app: "vectorcraft",
        steps: [{ id: "shape.create", params: { kind: "rect" } }],
        output: "knight.svg"
      })
    })).json();
    assert.equal(run.ok, true);
    assert.equal(run.result.bridge.exit_code, 0);
    assert.equal(run.result.importedAsset.name, "knight.svg");
    assert.ok(server.session.world.assets.some((a) => a.name === "knight.svg"), "Generated asset should attach to live scene");

    // 5. Path traversal escape is rejected with HTTP 400
    const esc = await fetch(`${baseUrl}/api/agent/actions/artcraft_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        app: "vectorcraft",
        steps: [],
        output: "../outside.svg"
      })
    });
    assert.equal(esc.status, 400);

    // 6. artcraft_cli & artcraft_help
    const cli = await (await fetch(`${baseUrl}/api/agent/actions/artcraft_cli`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "vectorcraft", args: ["info", "knight.svg"] })
    })).json();
    assert.equal(cli.result.bridge.exit_code, 0);

    const help = await (await fetch(`${baseUrl}/api/agent/actions/artcraft_help`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "vectorcraft" })
    })).json();
    assert.ok(help.result.help.includes("vectorcraft"));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function writeMockBlenderBin(dir) {
  const binPath = path.join(dir, "mock-blender");
  // Minimal 1x1 PNG bytes
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
  fs.writeFileSync(
    binPath,
    `#!${process.execPath}
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("Blender 5.2.0 (mock)");
  process.exit(0);
}
if (!argv.includes("--background") || !argv.includes("--factory-startup")) {
  console.error("Missing headless flags");
  process.exit(2);
}
const pyIdx = argv.indexOf("--python");
const scriptPath = pyIdx >= 0 ? argv[pyIdx + 1] : "";
const dashIdx = argv.indexOf("--");
const scriptArgs = dashIdx >= 0 ? argv.slice(dashIdx + 1) : [];

if (scriptPath.endsWith("gamecraft_bake_spritesheet.py")) {
  const cfg = JSON.parse(scriptArgs[0]);
  fs.writeFileSync(cfg.output, Buffer.from("${pngB64}", "base64"));
  console.log("GAMECRAFT_BAKE_REPORT:" + JSON.stringify({
    ok: true,
    output: cfg.output,
    frameW: cfg.frameW,
    frameH: cfg.frameH,
    cols: cfg.angles * cfg.frames,
    rows: 1,
    totalFrames: cfg.angles * cfg.frames
  }));
  process.exit(0);
}
if (scriptPath.endsWith("gamecraft_verify_glb.py")) {
  console.log("GAMECRAFT_GLB_REPORT:" + JSON.stringify({
    ok: true,
    path: scriptArgs[0],
    meshes: 3,
    vertices: 240,
    triangles: 420,
    armatures: 1,
    bones: 12,
    actions: ["Walk", "Idle"],
    bounds: { min: [-1, -1, 0], max: [1, 1, 2], size: [2, 2, 2] }
  }));
  process.exit(0);
}
if (scriptArgs[0] && scriptArgs[0].endsWith(".png")) {
  fs.writeFileSync(scriptArgs[0], Buffer.from("${pngB64}", "base64"));
}
console.log("Ran mock blender script:", scriptPath);
`,
    "utf8"
  );
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

test("Fabricator 2 (Headless Blender Runner): status, script exec, 2.5D spritesheet bake + auto-import, GLB verify, and sandbox guard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-fab2-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const mockBlender = writeMockBlenderBin(tmpDir);

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: "fab2-token",
    blenderBin: mockBlender,
    blenderOutputDir: assetsDir
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer fab2-token"
  };

  try {
    // 1. All 4 Blender actions registered
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const tool of ["blender_status", "blender_run_script", "blender_bake_spritesheet", "blender_verify_glb"]) {
      assert.ok(names.includes(tool), `Missing Blender action: ${tool}`);
    }

    // 2. blender_status
    const st = await (await fetch(`${baseUrl}/api/agent/actions/blender_status`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(st.result.available, true);
    assert.ok(st.result.version.includes("Blender 5.2.0"));

    // 3. blender_run_script with auto-imported PNG output
    const runOut = path.join(assetsDir, "turret.png");
    const run = await (await fetch(`${baseUrl}/api/agent/actions/blender_run_script`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        script: "import bpy\nprint('hello')",
        args: [runOut],
        output: "turret.png"
      })
    })).json();
    assert.equal(run.ok, true);
    assert.equal(run.result.ok, true);
    assert.equal(run.result.importedAsset.name, "turret.png");

    // 4. blender_bake_spritesheet generates PNG, auto-imports, and returns ready-to-use spritePatch
    const bake = await (await fetch(`${baseUrl}/api/agent/actions/blender_bake_spritesheet`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        output: "mech_walk.png",
        frameW: 64,
        frameH: 64,
        angles: 8,
        frames: 2
      })
    })).json();
    assert.equal(bake.ok, true);
    assert.equal(bake.result.report.totalFrames, 16);
    assert.equal(bake.result.spritePatch.frameW, 64);
    assert.equal(bake.result.spritePatch.kind, "image");
    assert.ok(server.session.world.assets.some((a) => a.name === "mech_walk.png"));

    // 5. blender_verify_glb parses fresh-import JSON report
    fs.writeFileSync(path.join(assetsDir, "mech.glb"), "glTF-mock");
    const ver = await (await fetch(`${baseUrl}/api/agent/actions/blender_verify_glb`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "mech.glb" })
    })).json();
    assert.equal(ver.ok, true);
    assert.equal(ver.result.ok, true);
    assert.equal(ver.result.report.bones, 12);
    assert.deepEqual(ver.result.report.actions, ["Walk", "Idle"]);

    // 6. Sandbox escape rejected with HTTP 400
    const esc = await fetch(`${baseUrl}/api/agent/actions/blender_bake_spritesheet`, {
      method: "POST",
      headers,
      body: JSON.stringify({ output: "../evil.png" })
    });
    assert.equal(esc.status, 400);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Fabricator 3 (Procedural Cutscene & Style Kit): lists 7 styles, builds deterministic HTML with DESIGN.md palette, and serves preview URL", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-fab3-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: "fab3-token"
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer fab3-token"
  };

  try {
    // 1. List 7 procedural styles
    const st = await (await fetch(`${baseUrl}/api/agent/actions/cutscene_styles`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(st.ok, true);
    assert.equal(st.result.styles.length, 7);
    assert.ok(st.result.formats.includes("9:16"));
    assert.ok(st.result.formats.includes("16:9"));

    // 2. Attach DESIGN.md palette and build isometric cutscene
    await fetch(`${baseUrl}/api/agent/actions/set_design_md`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "Accent #ff5500, Secondary #00ccff" })
    });

    const built = await (await fetch(`${baseUrl}/api/agent/actions/cutscene_build`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "launch_trailer",
        title: "GameCraft Launch",
        style: "isometric",
        format: "16:9",
        useDesignPalette: true,
        beats: [
          { title: "Act I", subtitle: "Build anywhere", duration: 2, shape: "diamond" },
          { title: "Act II", subtitle: "Ship single-file HTML", duration: 2, shape: "rect" }
        ]
      })
    })).json();
    assert.equal(built.ok, true);
    assert.equal(built.result.id, "launch_trailer");
    assert.equal(built.result.duration, 4);
    assert.ok(built.result.html.includes("#ff5500"), "Should apply DESIGN.md hex accent");

    // 3. Preview URL serves standalone cutscene HTML (with auth + CSP sandbox)
    const prev = await fetch(`${baseUrl}${built.result.previewUrl}`, { headers });
    assert.equal(prev.status, 200);
    assert.match(prev.headers.get("content-security-policy") || "", /sandbox/i);
    const prevHtml = await prev.text();
    assert.ok(prevHtml.includes("__GAMECRAFT_CUTSCENE__"));

    // 4. cutscene_list includes launch_trailer
    const list = await (await fetch(`${baseUrl}/api/agent/actions/cutscene_list`, { method: "POST", headers, body: "{}" })).json();
    assert.ok(list.result.cutscenes.some((c) => c.id === "launch_trailer"));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function writeMockAsepriteBin(dir) {
  const binPath = path.join(dir, "mock-aseprite");
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
  fs.writeFileSync(
    binPath,
    `#!${process.execPath}
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("Aseprite 1.3.18.6-dev (mock)");
  process.exit(0);
}
if (!argv.includes("-b")) {
  console.error("Missing -b headless batch flag");
  process.exit(2);
}
const scriptIdx = argv.indexOf("--script");
const params = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--script-param" && argv[i + 1]) {
    if (scriptIdx !== -1 && i > scriptIdx) {
      console.error("--script-param must appear BEFORE --script");
      process.exit(3);
    }
    const kv = argv[++i];
    const eq = kv.indexOf("=");
    if (eq > 0) params[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
}
const scriptPath = scriptIdx >= 0 ? argv[scriptIdx + 1] : "";
if (scriptPath.endsWith("starter_template.lua")) {
  fs.writeFileSync(params.output, "ASE_MOCK");
  console.log("GAMECRAFT_ASEPRITE_JSON:" + JSON.stringify({ ok: true, kind: params.kind || "character", width: Number(params.width) || 32, height: Number(params.height) || 32, frames: 10, layers: 4 }));
  process.exit(0);
}
if (scriptPath.endsWith("export_sheet.lua")) {
  fs.writeFileSync(params.sheet, Buffer.from("${pngB64}", "base64"));
  if (params.data) {
    fs.writeFileSync(params.data, JSON.stringify({ frames: [{ frame: { x: 0, y: 0, w: 32, h: 32 }, duration: 120 }] }));
  }
  console.log("GAMECRAFT_ASEPRITE_JSON:" + JSON.stringify({ ok: true, frameW: 32, frameH: 32, frames: 4 }));
  process.exit(0);
}
if (scriptPath.endsWith("border_check.lua")) {
  console.log("GAMECRAFT_ASEPRITE_JSON:" + JSON.stringify({ ok: true, clean: true, partialAlphaPixels: 0, borderOpaquePixels: 0, samples: [] }));
  process.exit(0);
}
console.log("GAMECRAFT_ASEPRITE_JSON:" + JSON.stringify({ ok: true, custom: true }));
`,
    "utf8"
  );
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

test("Step 3 Fabricator 4 (Headless Aseprite + Lua Library): auto-lists 5 scripts, enforces param-before-script order, exports sheet + spritePatch, and guards sandbox", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-fab4-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const mockAse = writeMockAsepriteBin(tmpDir);

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: "fab4-token",
    asepriteBin: mockAse,
    asepriteOutputDir: assetsDir
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer fab4-token"
  };

  try {
    // 1. All 4 Aseprite actions registered + /api/fabricators shows online
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const tool of ["aseprite_status", "aseprite_list_scripts", "aseprite_run_lua", "aseprite_export_sheet"]) {
      assert.ok(names.includes(tool), `Missing Aseprite action: ${tool}`);
    }
    const fabStatus = await (await fetch(`${baseUrl}/api/fabricators`, { headers })).json();
    assert.equal(fabStatus.fabricators.aseprite.available, true);
    assert.equal(fabStatus.fabricators.aseprite.scripts.length, 5);

    // 2. aseprite_list_scripts confirms all 5 .lua files exist on disk
    const ls = await (await fetch(`${baseUrl}/api/agent/actions/aseprite_list_scripts`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(ls.result.scripts.length, 5);
    assert.ok(ls.result.scripts.every((s) => s.exists === true));

    // 3. aseprite_run_lua with starter_template library script
    const starter = await (await fetch(`${baseUrl}/api/agent/actions/aseprite_run_lua`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        scriptName: "starter_template",
        params: { kind: "character", width: 32, height: 32, output: "hero.aseprite" }
      })
    })).json();
    assert.equal(starter.ok, true);
    assert.equal(starter.result.ok, true);
    assert.equal(starter.result.report.frames, 10);

    // 4. aseprite_export_sheet exports PNG + JSON, auto-imports, and returns spritePatch
    const exp = await (await fetch(`${baseUrl}/api/agent/actions/aseprite_export_sheet`, {
      method: "POST",
      headers,
      body: JSON.stringify({ input: "hero.aseprite", sheet: "hero_sheet.png" })
    })).json();
    assert.equal(exp.ok, true);
    assert.equal(exp.result.ok, true);
    assert.equal(exp.result.importedAsset.name, "hero_sheet.png");
    assert.equal(exp.result.spritePatch.frameW, 32);
    assert.ok(server.session.world.assets.some((a) => a.name === "hero_sheet.png"));

    // 5. Sandbox escape blocked with HTTP 400
    const esc = await fetch(`${baseUrl}/api/agent/actions/aseprite_run_lua`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        scriptName: "border_check",
        params: { input: "../outside.aseprite" }
      })
    });
    assert.equal(esc.status, 400);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function writeMockPixelcraftBin(dir) {
  const binPath = path.join(dir, "mock-pixelcraft-cli");
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
  fs.writeFileSync(
    binPath,
    `#!${process.execPath}
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("pixelcraft-cli 0.1.0 (mock)");
  process.exit(0);
}
if (argv[0] === "commands") {
  console.log(JSON.stringify({ commands: [{ id: "pixel.draw", params: ["x", "y", "color"] }, { id: "sheet.export", params: ["output"] }] }));
  process.exit(0);
}
if (argv[0] === "run") {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { raw += c; });
  process.stdin.on("end", () => {
    const payload = raw ? JSON.parse(raw) : {};
    if (payload.output) {
      fs.writeFileSync(payload.output, Buffer.from("${pngB64}", "base64"));
    }
    console.log(JSON.stringify({ ok: true, stepsRan: (payload.steps || []).length, output: payload.output || null }));
    process.exit(0);
  });
} else {
  console.log(JSON.stringify({ ok: true, cliArgs: argv }));
}
`,
    "utf8"
  );
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

test("Step 4 Fabricator 5 (PixelCraft CLI Adapter): status, dynamic command discovery, run + auto-import, cli, and sandbox guard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-fab5-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const mockPc = writeMockPixelcraftBin(tmpDir);

  const server = createServer({
    projectsDir,
    assetsDir,
    apiToken: "fab5-token",
    pixelcraftBin: mockPc,
    pixelcraftOutputDir: assetsDir
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer fab5-token"
  };

  try {
    // 1. All 4 PixelCraft actions registered + /api/fabricators shows online
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const tool of ["pixelcraft_status", "pixelcraft_commands", "pixelcraft_run", "pixelcraft_cli"]) {
      assert.ok(names.includes(tool), `Missing PixelCraft action: ${tool}`);
    }
    const fabStatus = await (await fetch(`${baseUrl}/api/fabricators`, { headers })).json();
    assert.equal(fabStatus.fabricators.pixelcraft.available, true);

    // 2. pixelcraft_status & pixelcraft_commands (with filter)
    const st = await (await fetch(`${baseUrl}/api/agent/actions/pixelcraft_status`, { method: "POST", headers, body: "{}" })).json();
    assert.equal(st.result.available, true);
    assert.ok(st.result.version.includes("pixelcraft-cli"));

    const cmds = await (await fetch(`${baseUrl}/api/agent/actions/pixelcraft_commands`, {
      method: "POST",
      headers,
      body: JSON.stringify({ filter: "pixel" })
    })).json();
    assert.equal(cmds.result.data.commands.length, 1);
    assert.equal(cmds.result.data.commands[0].id, "pixel.draw");

    // 3. pixelcraft_run writes PNG inside sandbox and auto-imports into live scene
    const run = await (await fetch(`${baseUrl}/api/agent/actions/pixelcraft_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        steps: [{ id: "pixel.draw", params: { x: 4, y: 4, color: "#4ade80" } }],
        output: "slime_pc.png"
      })
    })).json();
    assert.equal(run.ok, true);
    assert.equal(run.result.importedAsset.name, "slime_pc.png");
    assert.ok(server.session.world.assets.some((a) => a.name === "slime_pc.png"));

    // 4. pixelcraft_cli + sandbox escape rejection
    const cli = await (await fetch(`${baseUrl}/api/agent/actions/pixelcraft_cli`, {
      method: "POST",
      headers,
      body: JSON.stringify({ args: ["info", "slime_pc.png"] })
    })).json();
    assert.equal(cli.result.ok, true);

    const esc = await fetch(`${baseUrl}/api/agent/actions/pixelcraft_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ steps: [], output: "../escape.png" })
    });
    assert.equal(esc.status, 400);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
