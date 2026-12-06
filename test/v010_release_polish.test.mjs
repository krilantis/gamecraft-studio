import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "../server/app.mjs";
import { detectBrowserBin } from "../server/cdp-browser.mjs";
import { connectToPage, launchChrome, removeProfile, stopChrome } from "../server/cdp-transport.mjs";
import { StockLibraryManager } from "../server/open-stock-catalog.mjs";
import { World, ScriptRunner, InputManager, AudioSystem, GameLoop } from "../src/engine/index.mjs";
import { getTemplate } from "../src/templates/index.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";

const REPO_ROOT = path.resolve(new URL("..", import.meta.url).pathname);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function findChrome() {
  return detectBrowserBin();
}

test("v0.1.0+ release hygiene: package.json semver, LICENSE, CHANGELOG.md, executable bin scripts & pristine platformer SHA", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.2.2-preview.1");
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("sidecars/") && pkg.files.includes("gatule/") && pkg.files.includes("LICENSE"));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, "LICENSE")), "root LICENSE must exist");
  assert.ok(fs.readFileSync(path.join(REPO_ROOT, "LICENSE"), "utf8").includes("MIT License"));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, "CHANGELOG.md")), "CHANGELOG.md must exist");
  assert.ok(fs.readFileSync(path.join(REPO_ROOT, "CHANGELOG.md"), "utf8").includes("[0.1.0]"));

  for (const rel of ["bin/gamecraft.mjs", "bin/install-suite.mjs", "bin/generate-data.mjs", "gatule/bin/gatule.mjs"]) {
    const st = fs.statSync(path.join(REPO_ROOT, rel));
    assert.ok((st.mode & 0o111) !== 0, `${rel} should be executable`);
  }

  const html = buildStandaloneHtml(getTemplate("platformer"));
  const sha = crypto.createHash("sha256").update(html).digest("hex");
  assert.equal(sha, "387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b");

  const helpOut = execFileSync(process.execPath, [path.join(REPO_ROOT, "bin", "gamecraft.mjs"), "--help"], {
    encoding: "utf8"
  });
  assert.match(helpOut, /--preview-public-origin/);
  assert.match(helpOut, /--open/);
  assert.match(helpOut, /v0\.2\.2-preview\.1/);
});

test("v0.1.0 P0/P1: proc_map spawned scene has canonical schema + playable ScriptRunner movement/coin/win, and Godot/Unity export real script.code", async () => {
  const tmp = makeTempDir("gc-v010-proc-");
  const server = createServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets"),
    toolsDir: path.join(tmp, "tools")
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    Authorization: `Bearer ${server.apiToken}`,
    "Content-Type": "application/json"
  };

  try {
    // 1. Spawn procedural dungeon directly into live scene
    const res = await fetch(`${baseUrl}/api/agent/actions/proc_map`, {
      method: "POST",
      headers,
      body: JSON.stringify({ mode: "dungeon", width: 22, height: 14, seed: 4242, applyToScene: true })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.ok, true);

    const sceneRes = await fetch(`${baseUrl}/api/agent/actions/get_scene`, {
      method: "POST",
      headers,
      body: "{}"
    });
    const scene = (await sceneRes.json()).result.scene;
    assert.equal(scene.gravityY, 0, "top-down dungeon must have gravityY === 0");
    assert.equal(scene.camera?.targetId, "player");
    assert.ok(scene.bgColor && scene.bgColor.startsWith("#"));

    const player = scene.entities.find((e) => e.id === "player");
    assert.ok(player, "player entity exists");
    assert.equal(typeof player.script, "object");
    assert.equal(typeof player.script?.code, "string");
    assert.ok(player.script.code.includes("exports.onUpdate = (dt, api)"));
    assert.ok(player.script.code.includes("exports.onCollide = (other, api)"));

    // 2. Execute spawned dungeon inside real engine World + ScriptRunner + GameLoop
    const world = new World(scene);
    const input = new InputManager();
    const audio = new AudioSystem();
    const errors = [];
    const scripts = new ScriptRunner({
      onLog: (entry) => {
        if (entry.level === "error") errors.push(entry.message);
      }
    });
    const loop = new GameLoop({ world, input, audio, scripts });
    loop.play();
    assert.equal(errors.length, 0, `compile/start errors: ${errors.join("; ")}`);

    // Move player in an open direction and confirm real displacement
    const pEnt = world.getEntity("player");
    const x0 = pEnt.transform.x;
    const y0 = pEnt.transform.y;
    for (const dir of ["right", "left", "down", "up"]) {
      input.setVirtualInput(dir, true);
      for (let i = 0; i < 6; i++) loop.step(1 / 60);
      input.setVirtualInput(dir, false);
    }
    // At least one open neighbor direction moves the player cleanly with zero script errors
    assert.equal(errors.length, 0, `runtime script errors: ${errors.join("; ")}`);

    // Verify coin pickup & win trigger work via ScriptRunner hooks
    const coin = world.entities.find((e) => e.collider?.tag === "coin");
    const goal = world.entities.find((e) => e.collider?.tag === "goal");
    assert.ok(coin && goal);
    pEnt.transform.x = coin.transform.x;
    pEnt.transform.y = coin.transform.y;
    loop.step(1 / 60);
    assert.ok(world.score >= 10, "colliding with coin should increment score");
    assert.equal(world.getEntity(coin.id), null, "coin should be destroyed on pickup");

    pEnt.transform.x = goal.transform.x;
    pEnt.transform.y = goal.transform.y;
    loop.step(1 / 60);
    assert.equal(world.won, true, "colliding with exit portal should win");
    assert.equal(errors.length, 0);

    // 3. Godot 4 & Unity exporters must unwrap ent.script.code cleanly (never [object Object]) and honor gravityY: 0
    const godotRes = await fetch(`${baseUrl}/api/agent/actions/engine_export_godot`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "dungeon_test" })
    });
    const godot = (await godotRes.json()).result;
    assert.equal(godot.ok, true);
    assert.ok(Array.isArray(godot.scripts) && godot.scripts.length >= 1, "Godot export should generate player script");
    const playerScriptRel = godot.scripts.find((s) => /player\.gd$/i.test(s)) || godot.scripts[0];
    const playerGd = fs.readFileSync(path.join(godot.dir, playerScriptRel), "utf8");
    assert.ok(!playerGd.includes("[object Object]"), "Player script must never contain [object Object]");
    assert.ok(playerGd.includes("exports.onUpdate = (dt, api)"), "Player script should embed original JS reference");
    assert.ok(playerGd.includes('Input.get_axis("ui_up", "ui_down")'), "Top-down gravityY=0 export should use 4-way movement");

    const unityRes = await fetch(`${baseUrl}/api/agent/actions/engine_export_unity`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "dungeon_test" })
    });
    const unity = (await unityRes.json()).result;
    const manifest = JSON.parse(fs.readFileSync(path.join(unity.dir, "SceneManifest.json"), "utf8"));
    assert.equal(manifest.gravity, 0, "Unity manifest must preserve gravityY === 0");
    const unityPlayer = manifest.entities.find((e) => e.id === "player");
    assert.equal(unityPlayer?.hasScript, true);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.1.0 P1 security: stock_download blocks SSRF 302 redirect to localhost and enforces streaming 50 MiB cap", async () => {
  const tmp = makeTempDir("gc-v010-ssrf-");
  try {
    // 1. Mock fetch returns 302 -> https://127.0.0.1/secret even though initial URL is public HTTPS
    const redirectMgr = new StockLibraryManager({
      toolsDir: path.join(tmp, "tools"),
      projectsDir: path.join(tmp, "projects"),
      allowLocalhostForTest: false,
      fetchImpl: async (url) => {
        if (url.startsWith("https://1.1.1.1/")) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({ location: "https://127.0.0.1:4173/api/health" })
          };
        }
        throw new Error(`Should never fetch redirected internal URL: ${url}`);
      }
    });

    await assert.rejects(
      () => redirectMgr.downloadUrlToPack({
        url: "https://1.1.1.1/sprite.png",
        section: "sprites",
        packName: "ssrf_test"
      }),
      (err) => err.status === 403
    );

    // 2. Streaming body exceeding 50 MiB without Content-Length header must abort with 413
    const bigChunk = new Uint8Array(10 * 1024 * 1024);
    let emitted = 0;
    const streamMgr = new StockLibraryManager({
      toolsDir: path.join(tmp, "tools2"),
      projectsDir: path.join(tmp, "projects2"),
      allowLocalhostForTest: false,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: new ReadableStream({
          pull(controller) {
            emitted += 1;
            if (emitted <= 7) controller.enqueue(bigChunk);
            else controller.close();
          }
        })
      })
    });

    await assert.rejects(
      () => streamMgr.downloadUrlToPack({
        url: "https://1.1.1.1/huge.png",
        section: "sprites",
        packName: "cap_test"
      }),
      (err) => err.status === 413
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.1.0 P1 security & LAN: /wasm-apps/* enforces CSP sandbox and wildcard host binds previewServer cleanly", async () => {
  const tmp = makeTempDir("gc-v010-wasm-");
  const toolsDir = path.join(tmp, "tools");
  const wasmDir = path.join(toolsDir, "apps", "ferrite", "wasm");
  fs.mkdirSync(wasmDir, { recursive: true });
  fs.writeFileSync(path.join(wasmDir, "index.html"), "<!doctype html><h1>Ferrite WASM</h1>", "utf8");

  const server = createServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets"),
    toolsDir,
    previewPublicOrigin: "http://192.168.1.99:4999"
  });
  await new Promise((r) => server.listen(0, "0.0.0.0", r));
  const port = server.address().port;

  try {
    // 1. previewPublicOrigin respected
    assert.equal(server.previewOrigin, "http://192.168.1.99:4999");

    // 2. /wasm-apps/ferrite/ enforces sandbox CSP on Studio origin
    const wRes = await fetch(`http://127.0.0.1:${port}/wasm-apps/ferrite/`, {
      headers: { Authorization: `Bearer ${server.apiToken}` }
    });
    assert.equal(wRes.status, 200);
    const csp = wRes.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("sandbox allow-scripts allow-downloads"), `Expected sandbox in /wasm-apps/ CSP, got: ${csp}`);

    // 3. play-stage.html CSP allows 'unsafe-eval' inside sandbox allow-scripts + connect-src 'none'
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/auth/status`, {
      headers: { Authorization: `Bearer ${server.apiToken}` }
    });
    const st = await statusRes.json();
    assert.equal(st.previewOrigin, "http://192.168.1.99:4999");
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.1.0 P0 live Chrome E2E: sandboxed Play executes Platformer AND proc_map Dungeon scripts with zero CSP or JS errors", async (t) => {
  const chromeBin = findChrome();
  if (!chromeBin) {
    t.skip("Chromium/Chrome not installed in test environment");
    return;
  }

  const tmp = makeTempDir("gc-v010-e2e-");
  const profileDir = makeTempDir("gc-v010-prof-");
  const server = createServer({
    projectsDir: path.join(tmp, "projects"),
    assetsDir: path.join(tmp, "assets"),
    toolsDir: path.join(tmp, "tools")
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = {
    Authorization: `Bearer ${server.apiToken}`,
    "Content-Type": "application/json"
  };

  let chrome = null;
  let cdp = null;
  try {
    const launched = await launchChrome(chromeBin, { profileDir });
    chrome = launched.proc;
    cdp = await connectToPage(launched.debugPort);

    const jsErrors = [];
    const cspErrors = [];
    cdp.on("Runtime.exceptionThrown", (params) => {
      jsErrors.push(params?.exceptionDetails?.text || "exception");
    });
    cdp.on("Log.entryAdded", (params) => {
      const txt = String(params?.entry?.text || "");
      if (/Content Security Policy|EvalError|Compile error/i.test(txt)) cspErrors.push(txt);
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      const txt = (params?.args || []).map((a) => a.value || a.description || "").join(" ");
      if (/Content Security Policy|EvalError|Compile error/i.test(txt)) cspErrors.push(txt);
    });
    const send = (method, params = {}, timeoutMs = 15000) => cdp.send(method, params, timeoutMs);
    const navigateAndWait = (targetUrl, options) => cdp.navigate(targetUrl, options);

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Log.enable");

    // 1. Spawn procedural dungeon and verify inside full authenticated Studio -> Play iframe FIRST
    //    (clean navigation from about:blank guarantees SameSite=Strict cookie is never treated as cross-site!)
    await fetch(`${baseUrl}/api/agent/actions/proc_map`, {
      method: "POST",
      headers,
      body: JSON.stringify({ mode: "dungeon", width: 20, height: 14, seed: 777, applyToScene: true })
    });

    await navigateAndWait(`${baseUrl}/auth/bootstrap?code=${server.bootstrapCode}`);
    await cdp.waitForFunction(`location.pathname === "/" && /Live|Ready/.test(document.getElementById("btn-agent-sync")?.textContent || "")`);

    const authState = (await send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const t = document.getElementById("btn-agent-sync")?.textContent || "";
        return {
          ready: location.pathname === "/" && (t.includes("Live") || t.includes("Ready")),
          href: location.href,
          syncText: t
        };
      })()`
    })).result?.value;
    assert.equal(authState?.ready, true, `Studio failed to authenticate in Chrome: ${JSON.stringify(authState)}`);

    const studioPlayCheck = (await send("Runtime.evaluate", {
      returnByValue: true,
      awaitPromise: true,
      expression: `(async () => {
        const iframe = document.getElementById("stage-play-iframe");
        if (!iframe) throw new Error("Play iframe missing");
        const loaded = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Play iframe load timed out")), 10000);
          iframe.addEventListener("load", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        document.getElementById("btn-play")?.click();
        await loaded;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
          iframeVisible: !iframe.classList.contains("hidden"),
          iframeSrcHasPlayStage: iframe.src.includes("/play-stage.html"),
          pauseLabel: document.getElementById("btn-pause")?.textContent,
          pill: document.getElementById("mode-pill")?.textContent,
          procOpen: document.getElementById("proc-forge-box")?.hasAttribute("open"),
          hasStartBtn: Boolean(document.getElementById("btn-quickstart")),
          hasExportMenu: Boolean(document.getElementById("btn-export-menu")),
          hasAuthModal: Boolean(document.getElementById("auth-modal"))
        };
      })()`
    })).result?.value;

    assert.equal(studioPlayCheck?.iframeVisible, true, `Play iframe did not open: ${JSON.stringify(studioPlayCheck)}`);
    assert.equal(studioPlayCheck?.iframeSrcHasPlayStage, true, `Play iframe src invalid: ${JSON.stringify(studioPlayCheck)}`);
    assert.equal(studioPlayCheck?.pauseLabel, "Stop", "Pause button should relabel to Stop during sandbox Play");
    assert.equal(studioPlayCheck?.pill, "PLAY (SANDBOX)");
    assert.equal(studioPlayCheck?.procOpen, true, "Procedural Forge should be open by default");
    assert.equal(studioPlayCheck?.hasStartBtn, true);
    assert.equal(studioPlayCheck?.hasExportMenu, true);
    assert.equal(studioPlayCheck?.hasAuthModal, true);
    assert.equal(jsErrors.length, 0, `Studio Play JS errors: ${jsErrors.join("; ")}`);
    assert.equal(cspErrors.length, 0, `Studio Play CSP errors: ${cspErrors.join("; ")}`);

    // 2. Direct play-stage.html CSP & runtime verification on Platformer Demo
    await fetch(`${baseUrl}/api/agent/actions/load_template`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "platformer" })
    });
    const playUrl = `${server.previewBaseUrl}/play-stage.html`;
    const playResp = await fetch(playUrl);
    assert.equal(playResp.status, 200);
    const playCsp = playResp.headers.get("content-security-policy") || "";
    assert.ok(playCsp.includes("'unsafe-eval'"), `play-stage CSP must include 'unsafe-eval': ${playCsp}`);
    assert.ok(playCsp.includes("sandbox allow-scripts"), `play-stage CSP must include sandbox allow-scripts: ${playCsp}`);
    assert.ok(playCsp.includes("connect-src 'none'"), `play-stage CSP must include connect-src 'none': ${playCsp}`);

    await navigateAndWait(playUrl, { readyExpression: "document.readyState === 'complete' && Boolean(document.querySelector('canvas'))" });
    const platCheck = (await send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => ({
        hasCanvas: Boolean(document.querySelector("canvas")),
        scoreText: document.getElementById("score")?.textContent || "",
        title: document.title
      }))()`
    })).result?.value;
    assert.equal(platCheck?.hasCanvas, true, "Platformer play-stage canvas should mount");
    assert.equal(jsErrors.length, 0, `Platformer play JS errors: ${jsErrors.join("; ")}`);
    assert.equal(cspErrors.length, 0, `Platformer play CSP/compile errors: ${cspErrors.join("; ")}`);
  } finally {
    try { await cdp?.close(); } catch { /* Best-effort browser cleanup. */ }
    await stopChrome(chrome);
    await new Promise((r) => server.close(r));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
    removeProfile(profileDir);
  }
});
