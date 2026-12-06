/**
 * Universal Craft Fleet Router for GameCraft Studio.
 * Unifies:
 *  1) Official Storytold `craft-ai-mcp` 4-tool Rust MCP gateway,
 *  2) Optional `artcraft-command-bridge` 5-tool Node MCP gateway,
 *  3) Direct installed CLI/MCP discovery & sandboxed execution for all 72 official + community Craft apps,
 *  4) Local WASM app hosting registry and SHA-256 post-install downloader (`SuiteInstaller`).
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { CRAFT_CATALOG, SUITE_PACKS, getCatalogApp, getCatalogSummary, listCatalogApps } from "./craft-catalog.mjs";
import { ArtCraftBridgeClient } from "./artcraft-bridge.mjs";
import { SuiteInstaller, detectLocalLauncherDirs } from "./suite-installer.mjs";
import { importAssetFromPayload } from "./storage.mjs";

const MAX_LOG_CHARS = 8000;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;

function truncate(str, max = MAX_LOG_CHARS) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

function whichFirst(names = []) {
  const pathEnv = process.env.PATH || "";
  if (!pathEnv) return null;
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === "win32";
  const exts = isWin ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const name of names) {
    if (!name) continue;
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${name}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
          }
        } catch {
          // ignore unreadable PATH entries
        }
      }
    }
  }
  return null;
}

export function detectCraftAiMcpBin(explicitBin = null, toolsDir = null) {
  const configured = String(explicitBin || process.env.GAMECRAFT_CRAFT_MCP_BIN || "").trim();
  if (configured) return configured;

  const candidates = [];
  if (toolsDir) {
    candidates.push(
      path.join(toolsDir, "apps", "craft-launcher", "bin", "craft-ai-mcp"),
      path.join(toolsDir, "apps", "craft-ai-integrations", "bin", "craft-ai-mcp")
    );
  }
  const home = os.homedir();
  candidates.push(
    path.join(home, ".local", "share", "ArtCraft", "mcp", "bin", "craft-ai-mcp"),
    path.join(home, "Library", "Application Support", "ArtCraft", "mcp", "bin", "craft-ai-mcp")
  );
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return whichFirst(["craft-ai-mcp"]);
}

export function resolveFleetPath(baseDir, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const root = path.resolve(baseDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new CommandError(400, `Fleet path outside sandbox directory: ${rawPath}`);
  }
  return resolved;
}

function findBinRecursive(dir, names, depth = 0) {
  if (!dir || depth > 3 || !fs.existsSync(dir)) return null;
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile()) {
      const lower = e.name.toLowerCase();
      const base = lower.endsWith(".exe") ? lower.slice(0, -4) : lower;
      if (wanted.has(lower) || wanted.has(base)) return full;
    } else if (e.isDirectory()) {
      const nested = findBinRecursive(full, names, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function maybeImportFleetArtifact(filePath, { outputDir, session, importedAssets }) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (![".png", ".svg", ".webp", ".wav", ".mp3", ".ogg"].includes(ext)) return null;
  const rel = path.relative(outputDir, filePath);
  const asset = importAssetFromPayload({ path: rel }, { assetsDir: outputDir, importedAssets });
  session.world.addAsset(asset);
  if (asset.kind === "audio") {
    session.audio?.syncAssets?.(session.world.assets);
  }
  const version = session.bumpVersion();
  session.broadcast("asset_imported", { asset, version });
  session.broadcast("scene_changed", { version, source: "agent", scene: session.world.toJSON() });
  return asset;
}

export class CraftFleetRouter {
  constructor({
    toolsDir,
    outputDir,
    siblingSuiteDir = null,
    artcraftBridge = null,
    craftAiMcpBin = null,
    installerOptions = {},
    session = null,
    timeoutMs = 60000
  } = {}) {
    this.toolsDir = path.resolve(toolsDir || path.join(process.cwd(), ".gamecraft-tools"));
    this.outputDir = path.resolve(outputDir || path.join(process.cwd(), ".gamecraft-fleet"));
    this.siblingSuiteDir = siblingSuiteDir ? path.resolve(siblingSuiteDir) : null;
    this.artcraftBridge = artcraftBridge || null;
    this.session = session || null;
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 60000);

    const detectedMcp = detectCraftAiMcpBin(craftAiMcpBin, this.toolsDir);
    this.craftAiMcpBin = detectedMcp;
    this.craftAiMcpClient = detectedMcp
      ? new ArtCraftBridgeClient({ commandSpec: [detectedMcp], outputDir: this.outputDir, timeoutMs: this.timeoutMs })
      : null;

    this.installer = new SuiteInstaller({
      toolsDir: this.toolsDir,
      ...installerOptions,
      onProgress: (ev) => {
        installerOptions.onProgress?.(ev);
        this.session?.broadcast?.("fleet_install_progress", ev);
      }
    });
  }

  resolveInstalledApp(appId, _ctx = null) {
    const app = getCatalogApp(appId);
    if (!app) return null;
    const manifest = _ctx?.manifest || this.installer.loadManifest();
    const launcherDirs = _ctx?.launcherDirs || detectLocalLauncherDirs();
    const rec = manifest.apps?.[app.id] || null;

    let cliPath = rec?.cliPath && fs.existsSync(rec.cliPath) ? rec.cliPath : null;
    if (!cliPath) {
      const localBinDir = path.join(this.toolsDir, "apps", app.id, "bin");
      cliPath = findBinRecursive(localBinDir, app.cliNames || [app.id]);
    }
    if (!cliPath) {
      for (const launcherDir of launcherDirs) {
        const candidate = findBinRecursive(path.join(launcherDir, app.id), app.cliNames || [app.id]);
        if (candidate) {
          cliPath = candidate;
          break;
        }
      }
    }
    if (!cliPath && Array.isArray(app.cliNames) && app.cliNames.length > 0) {
      cliPath = whichFirst(app.cliNames);
    }

    let wasmDir = rec?.wasmDir && fs.existsSync(rec.wasmDir) ? rec.wasmDir : null;
    if (!wasmDir) {
      const candidateWasm = path.join(this.toolsDir, "apps", app.id, "wasm");
      if (fs.existsSync(path.join(candidateWasm, "index.html"))) {
        wasmDir = candidateWasm;
      }
    }

    let sourceMirror = rec?.sourceArchive && fs.existsSync(rec.sourceArchive) ? rec.sourceArchive : null;
    if (!sourceMirror && this.siblingSuiteDir) {
      const siblingPath = path.join(this.siblingSuiteDir, "apps", app.id);
      if (fs.existsSync(siblingPath)) sourceMirror = siblingPath;
    }

    // Desktop-only / WASM-only installs count too: a verified manifest record with an existing binDir is installed.
    const desktopDir = rec?.binDir && fs.existsSync(rec.binDir) ? rec.binDir : null;
    return {
      ...app,
      installed: Boolean(cliPath || wasmDir || desktopDir),
      desktopDir,
      cliPath,
      wasmDir,
      wasmUrl: wasmDir ? `/wasm-apps/${app.id}/` : null,
      sourceMirror,
      installedTag: rec?.tag || null,
      installedAt: rec?.installedAt || null
    };
  }

  listFleet(filters = {}) {
    const base = listCatalogApps(filters);
    const ctx = { manifest: this.installer.loadManifest(), launcherDirs: detectLocalLauncherDirs() };
    const items = base.map((app) => this.resolveInstalledApp(app.id, ctx));
    if (filters.installedOnly) {
      return items.filter((a) => a.installed);
    }
    if (filters.wasmOnly) {
      return items.filter((a) => Boolean(a.wasmDir));
    }
    return items;
  }

  getWasmApps() {
    return this.listFleet({ wasmOnly: true }).map((a) => ({
      id: a.id,
      name: a.name,
      lane: a.lane,
      tagline: a.tagline,
      wasmUrl: a.wasmUrl,
      wasmDir: a.wasmDir
    }));
  }

  getStatus() {
    const all = this.listFleet();
    const installed = all.filter((a) => a.installed);
    const cliReady = all.filter((a) => Boolean(a.cliPath));
    const wasmReady = all.filter((a) => Boolean(a.wasmDir));
    const desktopOnly = all.filter((a) => a.installed && !a.cliPath && !a.wasmDir);
    const sourceArchived = all.filter((a) => Boolean(a.sourceMirror));
    const disk = this.installer.getDiskSummary();

    return {
      catalog: getCatalogSummary(),
      toolsDir: this.toolsDir,
      outputDir: this.outputDir,
      totalCatalog: all.length,
      installedCount: installed.length,
      cliReadyCount: cliReady.length,
      wasmReadyCount: wasmReady.length,
      desktopOnlyCount: desktopOnly.length,
      maxExtractedBytes: this.installer.maxExtractedBytes,
      sourceArchivedCount: sourceArchived.length,
      totalMb: disk.totalMb,
      gateways: {
        craftAiMcp: { available: Boolean(this.craftAiMcpClient?.available), bin: this.craftAiMcpBin },
        artcraftBridge: { available: Boolean(this.artcraftBridge?.available) }
      },
      installedIds: installed.map((a) => a.id),
      wasmApps: wasmReady.map((a) => ({ id: a.id, name: a.name, wasmUrl: a.wasmUrl })),
      packs: Object.values(SUITE_PACKS)
    };
  }

  execCli(binPath, args = [], { stdinJson = null, timeoutMs = this.timeoutMs } = {}) {
    fs.mkdirSync(this.outputDir, { recursive: true });
    const limit = Math.max(1000, Math.min(180000, Number(timeoutMs) || this.timeoutMs));

    return new Promise((resolve, reject) => {
      const proc = spawn(binPath, args.map((a) => String(a)), {
        cwd: this.outputDir,
        stdio: [stdinJson !== null ? "pipe" : "ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (c) => { if (stdout.length < MAX_CAPTURE_BYTES) stdout += c; });
      proc.stderr.on("data", (c) => { if (stderr.length < MAX_STDERR_BYTES) stderr += c; });

      if (stdinJson !== null && proc.stdin) {
        proc.stdin.write(JSON.stringify(stdinJson));
        proc.stdin.end();
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      }, limit);

      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new CommandError(502, `Failed to spawn ${path.basename(binPath)}: ${err.message}`));
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new CommandError(504, `Fleet app CLI timed out after ${limit}ms`));
          return;
        }
        let parsed = null;
        const trimmed = stdout.trim();
        if (trimmed) {
          try { parsed = JSON.parse(trimmed); } catch { parsed = null; }
        }
        resolve({
          ok: code === 0,
          exitCode: Number(code ?? 1),
          data: parsed,
          stdout: parsed ? null : truncate(stdout),
          stderr: truncate(stderr)
        });
      });
    });
  }

  async discoverAppCommands(appId, { filter = "", limit = 25 } = {}) {
    const resolved = this.resolveInstalledApp(appId);
    if (!resolved) {
      throw new CommandError(404, `Unknown Craft fleet app: ${appId}`);
    }

    // Route 1: Direct installed CLI binary
    if (resolved.cliPath) {
      const attempts = [
        ["commands", "--json"],
        ["commands"],
        ["tools"],
        ["--help"]
      ];
      for (const argv of attempts) {
        const res = await this.execCli(resolved.cliPath, argv, { timeoutMs: 15000 });
        if (res.ok && (res.data || (res.stdout && res.stdout.trim()))) {
          let matches = res.data;
          if (filter && Array.isArray(res.data?.commands)) {
            const q = String(filter).toLowerCase();
            matches = {
              ...res.data,
              commands: res.data.commands
                .filter((c) => JSON.stringify(c).toLowerCase().includes(q))
                .slice(0, Math.max(1, Number(limit) || 25))
            };
          } else if (filter && Array.isArray(res.data)) {
            const q = String(filter).toLowerCase();
            matches = res.data
              .filter((c) => JSON.stringify(c).toLowerCase().includes(q))
              .slice(0, Math.max(1, Number(limit) || 25));
          }
          return {
            app: resolved.id,
            route: "direct-cli",
            bin: resolved.cliPath,
            probeArgs: argv,
            data: matches,
            stdout: res.stdout
          };
        }
      }
    }

    // Route 2: Official craft-ai-mcp gateway
    if (this.craftAiMcpClient?.available) {
      const out = await this.craftAiMcpClient.callTool("find_tools", {
        app: resolved.id,
        query: filter || "",
        limit: Number(limit) || 25
      });
      return { app: resolved.id, route: "craft-ai-mcp", data: out };
    }

    // Route 3: artcraft-command-bridge
    if (this.artcraftBridge?.available) {
      const out = await this.artcraftBridge.callTool("artcraft_discover", {
        app: resolved.id,
        filter: filter || undefined,
        limit: Number(limit) || 25
      });
      return { app: resolved.id, route: "artcraft-bridge", data: out };
    }

    throw new CommandError(503, `App "${resolved.name}" is not installed locally and no MCP gateway is active. Run fleet_install first.`);
  }

  async runAppCommand({
    app,
    args = null,
    steps = null,
    tool = null,
    toolArgs = null,
    input = null,
    output = null,
    autoImport = true,
    timeoutMs = this.timeoutMs
  } = {}, { session = this.session, importedAssets = [] } = {}) {
    const resolved = this.resolveInstalledApp(app);
    if (!resolved) {
      throw new CommandError(404, `Unknown Craft fleet app: ${app}`);
    }

    const inputPath = input ? resolveFleetPath(this.outputDir, input) : null;
    const outputPath = output ? resolveFleetPath(this.outputDir, output) : null;
    if (outputPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    }

    // Validate CLI args against path escape
    if (Array.isArray(args)) {
      const rootDir = path.resolve(this.outputDir);
      for (const a of args) {
        const s = String(a);
        if (s.includes("..")) {
          throw new CommandError(400, `Fleet CLI arg outside sandbox: ${s}`);
        }
        if (path.isAbsolute(s)) {
          const resolvedArg = path.resolve(s);
          if (resolvedArg !== rootDir && !resolvedArg.startsWith(rootDir + path.sep)) {
            throw new CommandError(400, `Fleet CLI arg outside sandbox: ${s}`);
          }
        }
      }
    }

    // Route A: Direct installed CLI
    if (resolved.cliPath && (Array.isArray(args) || Array.isArray(steps))) {
      let cliArgs;
      let stdinJson = null;
      if (Array.isArray(args)) {
        cliArgs = args.map((a) => String(a));
      } else {
        cliArgs = ["run"];
        if (inputPath) cliArgs.push("--input", inputPath);
        if (outputPath) cliArgs.push("--output", outputPath);
        stdinJson = { steps, input: inputPath, output: outputPath };
      }
      const res = await this.execCli(resolved.cliPath, cliArgs, { stdinJson, timeoutMs });
      const importedAsset = res.ok && autoImport && outputPath && session
        ? maybeImportFleetArtifact(outputPath, { outputDir: this.outputDir, session, importedAssets })
        : null;
      return {
        app: resolved.id,
        route: "direct-cli",
        bin: resolved.cliPath,
        ...res,
        outputPath,
        importedAsset
      };
    }

    // Route B: Official craft-ai-mcp gateway
    if (this.craftAiMcpClient?.available && tool) {
      const data = await this.craftAiMcpClient.callTool("call", {
        app: resolved.id,
        tool,
        arguments: toolArgs || {}
      }, timeoutMs);
      const importedAsset = autoImport && outputPath && session
        ? maybeImportFleetArtifact(outputPath, { outputDir: this.outputDir, session, importedAssets })
        : null;
      return { app: resolved.id, route: "craft-ai-mcp", ok: true, data, outputPath, importedAsset };
    }

    // Route C: artcraft-command-bridge fallback
    if (this.artcraftBridge?.available) {
      if (Array.isArray(steps)) {
        const data = await this.artcraftBridge.callTool("artcraft_run", {
          app: resolved.id,
          steps,
          input: inputPath || undefined,
          output: outputPath || undefined
        }, timeoutMs);
        const importedAsset = autoImport && outputPath && session
          ? maybeImportFleetArtifact(outputPath, { outputDir: this.outputDir, session, importedAssets })
          : null;
        return { app: resolved.id, route: "artcraft-bridge", ok: true, data, outputPath, importedAsset };
      }
      if (Array.isArray(args)) {
        const data = await this.artcraftBridge.callTool("artcraft_cli", {
          app: resolved.id,
          args
        }, timeoutMs);
        const importedAsset = autoImport && outputPath && session
          ? maybeImportFleetArtifact(outputPath, { outputDir: this.outputDir, session, importedAssets })
          : null;
        return { app: resolved.id, route: "artcraft-bridge", ok: true, data, outputPath, importedAsset };
      }
    }

    throw new CommandError(503, `Cannot execute "${resolved.name}": install the app via fleet_install or configure craft-ai-mcp / artcraft-command-bridge.`);
  }

  close() {
    this.craftAiMcpClient?.close();
  }
}

export function registerFleetActions(registry, fleet) {
  if (!fleet) return;

  registry.register({
    name: "fleet_catalog",
    description: "Browse or filter the 72-app official + community ArtCraft fleet catalog, packs, and live install/WASM availability.",
    inputSchema: {
      type: "object",
      properties: {
        pack: { type: "string" },
        lane: { type: "string" },
        tier: { type: "string" },
        search: { type: "string" },
        installedOnly: { type: "boolean" },
        wasmOnly: { type: "boolean" }
      }
    },
    handler: (params = {}) => ({
      apps: fleet.listFleet(params),
      packs: Object.values(SUITE_PACKS),
      summary: getCatalogSummary()
    })
  });

  registry.register({
    name: "fleet_status",
    description: "Return overall Universal Craft Fleet status: installed counts, WASM apps, source archive count, disk size, and active MCP gateways.",
    inputSchema: { type: "object", properties: {} },
    handler: () => fleet.getStatus()
  });

  registry.register({
    name: "fleet_check_updates",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Read-only check comparing installed Craft Fleet tags against upstream GitHub releases. Never installs automatically — leaves update tap to human.",
    inputSchema: {
      type: "object",
      properties: {
        pack: { type: "string" },
        apps: { type: "array", items: { type: "string" } }
      }
    },
    handler: async (params = {}) => fleet.installer.checkUpdates({
      pack: params.pack || null,
      apps: Array.isArray(params.apps) ? params.apps : null
    })
  });

  registry.register({
    name: "fleet_install",
    description: "Post-install download of a named Craft pack (core, game-2d, 3d-cad, web-db, print-pod, media, permissive, all) or explicit apps list with fail-closed SHA-256 verification, WASM hosting extraction, and optional upstream source archival.",
    inputSchema: {
      type: "object",
      properties: {
        pack: { type: "string" },
        apps: { type: "array", items: { type: "string" } },
        includeCli: { type: "boolean" },
        includeDesktop: { type: "boolean" },
        includeWasm: { type: "boolean" },
        includeSource: { type: "boolean" },
        dryRun: { type: "boolean" },
        requireChecksums: { type: "boolean" },
        allowUnverified: { type: "boolean" },
        maxExtractMb: { type: "number", description: "Per-archive uncompressed size cap in MiB (default 512 or GAMECRAFT_MAX_EXTRACT_MB)" }
      }
    },
    handler: async (params = {}, { session }) => {
      const out = await fleet.installer.installPack({
        pack: params.pack || "core",
        apps: Array.isArray(params.apps) ? params.apps : null,
        includeCli: params.includeCli !== false,
        includeDesktop: params.includeDesktop !== false,
        includeWasm: params.includeWasm !== false,
        includeSource: Boolean(params.includeSource),
        dryRun: Boolean(params.dryRun),
        requireChecksums: params.requireChecksums !== undefined ? Boolean(params.requireChecksums) : undefined,
        allowUnverified: Boolean(params.allowUnverified),
        archiveLimits: Number(params.maxExtractMb) > 0 ? { maxExtractedBytes: Math.floor(Number(params.maxExtractMb) * 1024 * 1024) } : {}
      });
      if (!out.dryRun) {
        session?.broadcast?.("fleet_updated", fleet.getStatus());
      }
      return out;
    }
  });

  registry.register({
    name: "fleet_discover",
    description: "Dynamically discover CLI commands or MCP tools exposed by any installed official or community Craft app.",
    inputSchema: {
      type: "object",
      required: ["app"],
      properties: {
        app: { type: "string" },
        filter: { type: "string" },
        limit: { type: "number" }
      }
    },
    handler: async (params) => {
      if (!params?.app) throw new CommandError(400, "Provide catalog app id");
      return fleet.discoverAppCommands(params.app, params);
    }
  });

  registry.register({
    name: "fleet_run",
    description: "Execute a sandboxed CLI command, structured steps, or craft-ai-mcp tool call on any installed Craft fleet app, with automatic asset import.",
    inputSchema: {
      type: "object",
      required: ["app"],
      properties: {
        app: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        steps: { type: "array", items: { type: "object" } },
        tool: { type: "string" },
        toolArgs: { type: "object" },
        input: { type: "string" },
        output: { type: "string" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, ctx) => {
      if (!params?.app) throw new CommandError(400, "Provide catalog app id");
      return fleet.runAppCommand(params, ctx);
    }
  });

  registry.register({
    name: "fleet_wasm_apps",
    description: "List locally installed Craft WASM web apps ready to launch inside GameCraft Studio's viewport.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({ apps: fleet.getWasmApps() })
  });
}
