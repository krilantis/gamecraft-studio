import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "../server/app.mjs";
import { CRAFT_CATALOG, SUITE_PACKS, getCatalogApp, getCatalogSummary, listCatalogApps } from "../server/craft-catalog.mjs";
import { SuiteInstaller, assertSafeArchivePaths, parseSha256Sums, selectReleaseAssets } from "../server/suite-installer.mjs";

function makeTarGz(tmpDir, archiveName, filesMap) {
  const stageDir = path.join(tmpDir, `stage_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(stageDir, { recursive: true });
  for (const [rel, content] of Object.entries(filesMap)) {
    const full = path.join(stageDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (Buffer.isBuffer(content)) {
      fs.writeFileSync(full, content);
    } else {
      fs.writeFileSync(full, content, "utf8");
    }
    if (rel.includes("cli")) {
      fs.chmodSync(full, 0o755);
    }
  }
  const outArchive = path.join(tmpDir, archiveName);
  const res = spawnSync("tar", ["-czf", outArchive, "-C", stageDir, "."], { encoding: "utf8" });
  assert.equal(res.status, 0, `tar failed: ${res.stderr}`);
  return fs.readFileSync(outArchive);
}

test("Stage 1 Catalog: includes all 18 official + flagship community apps, packs, and asad-albadi/PixelCraft primary", () => {
  const summary = getCatalogSummary();
  assert.ok(summary.total >= 55, `Expected >=55 verified catalog apps, got ${summary.total}`);
  assert.equal(summary.byTier.official, 18, "Should have 18 official Crafting Apps including stencilcraft");

  const pc = getCatalogApp("pixelcraft");
  assert.equal(pc.repo, "asad-albadi/PixelCraft");
  assert.ok(pc.altRepos.includes("AsQqqq/PixelCraft"));
  assert.equal(pc.license, "MIT");

  for (const id of ["solidcraft", "fieldcraft", "pcbcraft", "camcraft", "surfacecraft", "bimcraft", "stencilcraft", "swapcraft", "datacraft", "ferrite", "kensaku", "transit", "beatcraft", "concat"]) {
    assert.ok(getCatalogApp(id), `Missing catalog app: ${id}`);
  }

  const cadPack = listCatalogApps({ pack: "3d-cad" });
  assert.ok(cadPack.some((a) => a.id === "solidcraft"));
  assert.ok(cadPack.some((a) => a.id === "fieldcraft"));
  assert.ok(cadPack.some((a) => a.id === "camcraft"));

  const webPack = listCatalogApps({ pack: "web-db" });
  assert.ok(webPack.some((a) => a.id === "figcraft"));
  assert.ok(webPack.some((a) => a.id === "datacraft"));
  assert.ok(webPack.some((a) => a.id === "ferrite"));

  const permissive = listCatalogApps({ pack: "permissive" });
  assert.ok(permissive.every((a) => a.copyleft === false));
  assert.ok(SUITE_PACKS.all && SUITE_PACKS.core);
  assert.equal(CRAFT_CATALOG.length, summary.total);
});

test("Stage 1 Installer security: SHA-256 checksum parsing, mismatch rejection, and zip-slip traversal block", () => {
  const sums = parseSha256Sums("a".repeat(64) + "  solidcraft-cli-0.52.0-linux-x86_64.tar.gz\n" + "b".repeat(64) + " *solidcraft-web.tar.gz\n");
  assert.equal(sums.get("solidcraft-cli-0.52.0-linux-x86_64.tar.gz"), "a".repeat(64));
  assert.equal(sums.get("solidcraft-web.tar.gz"), "b".repeat(64));

  assert.throws(() => assertSafeArchivePaths(["../evil.sh"], "/tmp/safe"), /parent traversal/i);
  assert.throws(() => assertSafeArchivePaths(["/etc/passwd"], "/tmp/safe"), /absolute path/i);
  assert.doesNotThrow(() => assertSafeArchivePaths(["bin/solidcraft-cli", "wasm/index.html"], "/tmp/safe"));

  const picked = selectReleaseAssets([
    { name: "SHA256SUMS.txt", size: 200 },
    { name: "solidcraft-cli-0.52.0-linux-x86_64.tar.gz", size: 1000 },
    { name: "solidcraft-0.52.0-linux-x86_64.tar.gz", size: 5000 },
    { name: "solidcraft-0.52.0-windows-x64.zip", size: 5000 },
    { name: "solidcraft-0.52.0-wasm-web.tar.gz", size: 2000 }
  ], { platform: "linux", arch: "x64", includeCli: true, includeDesktop: true, includeWasm: true });

  assert.equal(picked.checksumAsset.name, "SHA256SUMS.txt");
  assert.equal(picked.cliAsset.name, "solidcraft-cli-0.52.0-linux-x86_64.tar.gz");
  assert.equal(picked.desktopAsset.name, "solidcraft-0.52.0-linux-x86_64.tar.gz");
  assert.equal(picked.wasmAsset.name, "solidcraft-0.52.0-wasm-web.tar.gz");
});

test("Stage 1 End-to-End Fleet: SHA-256 install + WASM hosting + source archive + direct community CLI discovery & sandboxed run + craft-ai-mcp gateway", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-stage1-"));
  const projectsDir = path.join(tmpDir, "projects");
  const assetsDir = path.join(tmpDir, "assets");
  const toolsDir = path.join(tmpDir, "tools");
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // Build mock solidcraft-cli tarball + mock WASM bundle tarball + mock source tarball
  const mockSolidCli = `#!${process.execPath}
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "commands") {
  console.log(JSON.stringify({ commands: [{ id: "solid.box", params: ["w", "h", "d"] }, { id: "export.svg", params: ["output"] }] }));
  process.exit(0);
}
if (argv[0] === "run") {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { raw += c; });
  process.stdin.on("end", () => {
    const payload = raw ? JSON.parse(raw) : {};
    if (payload.output) {
      fs.writeFileSync(payload.output, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#f59e0b"/></svg>', "utf8");
    }
    console.log(JSON.stringify({ ok: true, engine: "solidcraft-mock", steps: (payload.steps || []).length }));
    process.exit(0);
  });
} else {
  console.log(JSON.stringify({ ok: true, argv }));
}
`;
  const cliTarBuf = makeTarGz(tmpDir, "solidcraft-cli-0.52.0-linux-x86_64.tar.gz", {
    "solidcraft-cli": mockSolidCli
  });
  const wasmTarBuf = makeTarGz(tmpDir, "solidcraft-0.52.0-wasm-web.tar.gz", {
    "index.html": "<!doctype html><html><body><h1>SolidCraft WASM Mock</h1></body></html>",
    "app.wasm": Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  });
  const srcTarBuf = makeTarGz(tmpDir, "solidcraft-source.tar.gz", {
    "README.md": "# SolidCraft Archived Source Snapshot"
  });

  const cliSha = crypto.createHash("sha256").update(cliTarBuf).digest("hex");
  const wasmSha = crypto.createHash("sha256").update(wasmTarBuf).digest("hex");
  const sumsText = `${cliSha}  solidcraft-cli-0.52.0-linux-x86_64.tar.gz\n${wasmSha}  solidcraft-0.52.0-wasm-web.tar.gz\n`;

  // Mock fetch implementation for SuiteInstaller
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/repos/tangency-labs/solidcraft/releases/latest")) {
      return new Response(JSON.stringify({
        tag_name: "v0.52.0",
        tarball_url: "https://mock.dl/solidcraft-source.tar.gz",
        assets: [
          { name: "SHA256SUMS.txt", size: sumsText.length, browser_download_url: "https://mock.dl/SHA256SUMS.txt" },
          { name: "solidcraft-cli-0.52.0-linux-x86_64.tar.gz", size: cliTarBuf.length, browser_download_url: "https://mock.dl/cli.tar.gz" },
          { name: "solidcraft-0.52.0-wasm-web.tar.gz", size: wasmTarBuf.length, browser_download_url: "https://mock.dl/wasm.tar.gz" }
        ]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u === "https://mock.dl/SHA256SUMS.txt") return new Response(sumsText, { status: 200 });
    if (u === "https://mock.dl/cli.tar.gz") return new Response(cliTarBuf, { status: 200 });
    if (u === "https://mock.dl/wasm.tar.gz") return new Response(wasmTarBuf, { status: 200 });
    if (u === "https://mock.dl/solidcraft-source.tar.gz") return new Response(srcTarBuf, { status: 200 });
    return new Response("not found", { status: 404 });
  };

  // Also test tampering rejection directly
  const badInstaller = new SuiteInstaller({
    toolsDir: path.join(tmpDir, "bad-tools"),
    platform: "linux",
    arch: "x64",
    fetchImpl: async (url) => {
      if (String(url) === "https://mock.dl/SHA256SUMS.txt") {
        return new Response("0".repeat(64) + "  solidcraft-cli-0.52.0-linux-x86_64.tar.gz\n", { status: 200 });
      }
      return mockFetch(url);
    }
  });
  await assert.rejects(() => badInstaller.installApp("solidcraft"), /SHA-256 mismatch/i);

  // Mock official craft-ai-mcp stdio gateway
  const mockCraftMcp = path.join(tmpDir, "mock-craft-ai-mcp");
  fs.writeFileSync(
    mockCraftMcp,
    `#!${process.execPath}
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id === undefined) return;
  let result = {};
  if (msg.method === "initialize") {
    result = { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "craft-ai-mcp", version: "0.20.4" } };
  } else if (msg.method === "tools/call") {
    const { name, arguments: args = {} } = msg.params || {};
    if (name === "find_tools") {
      result = { content: [{ type: "text", text: JSON.stringify({ app: args.app, tools: ["cad.extrude", "cad.export_stl"] }) }] };
    } else if (name === "call") {
      result = { content: [{ type: "text", text: JSON.stringify({ ok: true, via: "craft-ai-mcp", app: args.app, tool: args.tool }) }] };
    }
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
});
`,
    "utf8"
  );
  fs.chmodSync(mockCraftMcp, 0o755);

  const server = createServer({
    projectsDir,
    assetsDir,
    toolsDir,
    siblingSuiteDir: null,
    apiToken: "stage1-token",
    craftAiMcpBin: mockCraftMcp,
    fleetInstallerOptions: {
      fetchImpl: mockFetch,
      platform: "linux",
      arch: "x64"
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer stage1-token" };

  try {
    // 1. All 6 fleet actions registered
    const actionsRes = await (await fetch(`${baseUrl}/api/agent/actions`, { headers })).json();
    const names = actionsRes.actions.map((a) => a.name);
    for (const a of ["fleet_catalog", "fleet_status", "fleet_install", "fleet_discover", "fleet_run", "fleet_wasm_apps"]) {
      assert.ok(names.includes(a), `Missing fleet action: ${a}`);
    }

    // 2. Dry-run install plan for solidcraft
    const planRes = await (await fetch(`${baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apps: ["solidcraft"], includeWasm: true, includeSource: true, dryRun: true })
    })).json();
    assert.equal(planRes.ok, true);
    assert.equal(planRes.result.dryRun, true);
    assert.equal(planRes.result.results[0].plan.selected.cli, "solidcraft-cli-0.52.0-linux-x86_64.tar.gz");
    assert.equal(planRes.result.results[0].plan.selected.wasm, "solidcraft-0.52.0-wasm-web.tar.gz");

    // 3. Real SHA-256 verified install (CLI + WASM + Source archive)
    const instRes = await (await fetch(`${baseUrl}/api/agent/actions/fleet_install`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apps: ["solidcraft"], includeWasm: true, includeSource: true, dryRun: false, requireChecksums: true })
    })).json();
    assert.equal(instRes.ok, true);
    assert.equal(instRes.result.succeeded, 1);
    const rec = instRes.result.results[0].record;
    assert.ok(rec.cliPath && fs.existsSync(rec.cliPath), "CLI binary extracted");
    assert.ok(rec.wasmDir && fs.existsSync(path.join(rec.wasmDir, "index.html")), "WASM extracted");
    assert.ok(rec.sourceArchive && fs.existsSync(rec.sourceArchive), "Upstream source archived");

    // 4. Local WASM static host requires auth & serves index.html + app.wasm with application/wasm MIME, plus isolated preview origin works
    const unauthWasm = await fetch(`${baseUrl}/wasm-apps/solidcraft/`);
    assert.equal(unauthWasm.status, 401);

    const wasmHtmlRes = await fetch(`${baseUrl}/wasm-apps/solidcraft/`, { headers });
    assert.equal(wasmHtmlRes.status, 200);
    assert.ok((await wasmHtmlRes.text()).includes("SolidCraft WASM Mock"));

    const wasmBinRes = await fetch(`${baseUrl}/wasm-apps/solidcraft/app.wasm`, { headers });
    assert.equal(wasmBinRes.status, 200);
    assert.equal(wasmBinRes.headers.get("content-type"), "application/wasm");

    const isoWasm = await fetch(`${server.previewBaseUrl}/wasm/solidcraft/app.wasm`);
    assert.equal(isoWasm.status, 200);
    assert.equal(isoWasm.headers.get("content-type"), "application/wasm");

    const wasmEscRes = await fetch(`${baseUrl}/wasm-apps/solidcraft/../../manifest.json`, { headers });
    assert.ok([400, 403, 404].includes(wasmEscRes.status), `Expected traversal rejection, got ${wasmEscRes.status}`);

    // 5. fleet_discover hits direct installed community CLI
    const disc = await (await fetch(`${baseUrl}/api/agent/actions/fleet_discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "solidcraft", filter: "solid" })
    })).json();
    assert.equal(disc.ok, true);
    assert.equal(disc.result.route, "direct-cli");
    assert.equal(disc.result.data.commands[0].id, "solid.box");

    // 6. fleet_run executes community CLI in sandbox & auto-imports SVG into live scene
    const run = await (await fetch(`${baseUrl}/api/agent/actions/fleet_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        app: "solidcraft",
        steps: [{ id: "solid.box", params: { w: 10, h: 10, d: 10 } }],
        output: "bracket_preview.svg"
      })
    })).json();
    assert.equal(run.ok, true);
    assert.equal(run.result.route, "direct-cli");
    assert.equal(run.result.importedAsset.name, "bracket_preview.svg");
    assert.ok(server.session.world.assets.some((a) => a.name === "bracket_preview.svg"));

    // 7. Sandbox escape rejected with HTTP 400
    const esc = await fetch(`${baseUrl}/api/agent/actions/fleet_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "solidcraft", steps: [], output: "../escape.svg" })
    });
    assert.equal(esc.status, 400);

    // 8. Non-installed app falls back to official craft-ai-mcp gateway
    const mcpDisc = await (await fetch(`${baseUrl}/api/agent/actions/fleet_discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "cadcraft", filter: "extrude" })
    })).json();
    assert.equal(mcpDisc.ok, true);
    assert.equal(mcpDisc.result.route, "craft-ai-mcp");
    assert.ok(mcpDisc.result.data.tools.includes("cad.extrude"));

    const mcpRun = await (await fetch(`${baseUrl}/api/agent/actions/fleet_run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ app: "cadcraft", tool: "cad.extrude", toolArgs: { height: 12 } })
    })).json();
    assert.equal(mcpRun.ok, true);
    assert.equal(mcpRun.result.route, "craft-ai-mcp");
    assert.equal(mcpRun.result.data.via, "craft-ai-mcp");

    // 9. Authenticated /api/fleet/catalog & /api/fabricators reflect live installed + WASM state
    const cat = await (await fetch(`${baseUrl}/api/fleet/catalog?wasmOnly=1`, { headers })).json();
    assert.equal(cat.ok, true);
    assert.equal(cat.apps.length, 1);
    assert.equal(cat.apps[0].id, "solidcraft");

    const fabs = await (await fetch(`${baseUrl}/api/fabricators`, { headers })).json();
    assert.equal(fabs.fabricators.craftAiMcp.available, true);
    assert.equal(fabs.fabricators.fleet.installedCount, 1);
    assert.equal(fabs.fabricators.fleet.wasmReadyCount, 1);
    assert.equal(fabs.fabricators.fleet.sourceArchivedCount, 1);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
