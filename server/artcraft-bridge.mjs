import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload } from "./storage.mjs";

function parseCommandSpec(spec) {
  if (!spec) return null;
  if (typeof spec === "object" && !Array.isArray(spec) && typeof spec.cmd === "string") {
    return {
      cmd: spec.cmd.trim(),
      args: Array.isArray(spec.args) ? spec.args.map((s) => String(s)) : []
    };
  }
  if (Array.isArray(spec)) {
    const parts = spec.map((s) => String(s || "").trim()).filter(Boolean);
    return parts.length ? { cmd: parts[0], args: parts.slice(1) } : null;
  }
  const str = String(spec).trim();
  if (!str) return null;
  const parts = str.split(/\s+/).filter(Boolean);
  return parts.length ? { cmd: parts[0], args: parts.slice(1) } : null;
}

export function detectArtcraftBridge(explicitSpec = null) {
  const configured = explicitSpec || process.env.GAMECRAFT_ARTCRAFT_BRIDGE || "";
  if (configured) {
    return parseCommandSpec(configured);
  }
  const probe = spawnSync("which", ["artcraft-command-bridge"], { encoding: "utf8" });
  if (probe.status === 0 && probe.stdout.trim()) {
    return { cmd: probe.stdout.trim().split(/\r?\n/)[0], args: [] };
  }
  return null;
}

export function resolveSandboxedPath(baseDir, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const root = path.resolve(baseDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new CommandError(400, `ArtCraft path outside sandbox directory: ${rawPath}`);
  }
  return resolved;
}

export class ArtCraftBridgeClient {
  constructor({ commandSpec, outputDir, timeoutMs = 60000 } = {}) {
    this.commandSpec = parseCommandSpec(commandSpec);
    this.outputDir = path.resolve(outputDir);
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || 60000);
    this._proc = null;
    this._buffer = "";
    this._nextId = 1;
    this._pending = new Map();
    this._initPromise = null;
  }

  get available() {
    return Boolean(this.commandSpec);
  }

  async _ensureStarted() {
    if (!this.commandSpec) {
      throw new CommandError(503, "artcraft-command-bridge is not configured or installed");
    }
    if (this._proc && !this._proc.killed && this._initPromise) {
      return this._initPromise;
    }

    fs.mkdirSync(this.outputDir, { recursive: true });
    const proc = spawn(this.commandSpec.cmd, this.commandSpec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.outputDir
    });
    this._proc = proc;
    this._buffer = "";

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      this._buffer += chunk;
      let nl = this._buffer.indexOf("\n");
      while (nl !== -1) {
        const line = this._buffer.slice(0, nl).trim();
        this._buffer = this._buffer.slice(nl + 1);
        if (line) {
          this._handleLine(line);
        }
        nl = this._buffer.indexOf("\n");
      }
    });

    const onExit = (errOrCode) => {
      for (const [, pending] of this._pending.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new CommandError(502, `artcraft-command-bridge exited (${errOrCode})`));
      }
      this._pending.clear();
      this._proc = null;
      this._initPromise = null;
    };

    proc.on("error", (err) => onExit(err.message));
    proc.on("exit", (code) => onExit(`code ${code}`));

    this._initPromise = (async () => {
      await this._rpc("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "gamecraft-studio", version: "1.0.0" }
      });
      this._notify("notifications/initialized", {});
      return true;
    })();

    return this._initPromise;
  }

  _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id === undefined || !this._pending.has(msg.id)) return;
    const pending = this._pending.get(msg.id);
    this._pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error) {
      pending.reject(new CommandError(502, msg.error.message || "MCP bridge error"));
    } else {
      pending.resolve(msg.result);
    }
  }

  _notify(method, params) {
    if (!this._proc || !this._proc.stdin.writable) return;
    this._proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  _rpc(method, params, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this._proc || !this._proc.stdin.writable) {
        reject(new CommandError(502, "artcraft-command-bridge process is not running"));
        return;
      }
      const id = this._nextId++;
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new CommandError(504, `artcraft-command-bridge timed out on ${method}`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      this._proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}, timeoutMs = this.timeoutMs) {
    await this._ensureStarted();
    const result = await this._rpc("tools/call", { name, arguments: args }, timeoutMs);
    if (result?.isError) {
      const errText = Array.isArray(result.content)
        ? result.content.map((c) => c.text || "").join("\n").trim()
        : "ArtCraft tool returned error";
      throw new CommandError(502, errText || "ArtCraft tool returned error");
    }
    // Extract structured or JSON text content cleanly
    if (result?.structuredContent && typeof result.structuredContent === "object") {
      return result.structuredContent;
    }
    if (Array.isArray(result?.content)) {
      const texts = result.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text);
      const joined = texts.join("\n").trim();
      if (joined) {
        try {
          return JSON.parse(joined);
        } catch {
          return { text: joined, content: result.content };
        }
      }
      return { content: result.content };
    }
    return result || {};
  }

  close() {
    if (this._proc && !this._proc.killed) {
      try {
        this._proc.kill();
      } catch {
        // ignore
      }
    }
    this._proc = null;
    this._initPromise = null;
  }
}

function maybeAutoImportAsset(filePath, { outputDir, session, importedAssets }) {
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

export function registerArtcraftActions(registry, bridge) {
  if (!bridge || !bridge.available) return;

  registry.register({
    name: "artcraft_apps",
    description: "Check which ArtCraft Crafting Apps (photocraft, vectorcraft, anicraft, soundcraft, etc.) are installed via artcraft-command-bridge.",
    inputSchema: {
      type: "object",
      properties: {
        detail: { type: "string", enum: ["compact", "full"] }
      }
    },
    handler: async (params) => bridge.callTool("artcraft_apps", params)
  });

  registry.register({
    name: "artcraft_discover",
    description: "Discover ArtCraft app command IDs and schemas narrowly using filter + limit or exact ids.",
    inputSchema: {
      type: "object",
      required: ["app"],
      properties: {
        app: { type: "string" },
        filter: { type: "string" },
        limit: { type: "number" },
        ids: { type: "array", items: { type: "string" } },
        refresh: { type: "boolean" }
      }
    },
    handler: async (params) => {
      if (!params.app) throw new CommandError(400, "Provide ArtCraft app slug");
      return bridge.callTool("artcraft_discover", params);
    }
  });

  registry.register({
    name: "artcraft_run",
    description: "Execute ordered steps in an ArtCraft app; input/output paths are sandboxed to GameCraft's ArtCraft output directory and PNG/SVG/WebP outputs auto-import into the live scene.",
    inputSchema: {
      type: "object",
      required: ["app", "steps"],
      properties: {
        app: { type: "string" },
        steps: { type: "array", items: { type: "object" } },
        input: { type: "string" },
        output: { type: "string" },
        preview: { type: "string", enum: ["none", "auto", "image"] },
        autoImport: { type: "boolean" },
        timeout_ms: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!params.app || !Array.isArray(params.steps)) {
        throw new CommandError(400, "Provide app and steps array");
      }
      const safeArgs = { ...params };
      const autoImport = safeArgs.autoImport !== false;
      delete safeArgs.autoImport;

      if (safeArgs.input) safeArgs.input = resolveSandboxedPath(bridge.outputDir, safeArgs.input);
      if (safeArgs.output) {
        safeArgs.output = resolveSandboxedPath(bridge.outputDir, safeArgs.output);
        fs.mkdirSync(path.dirname(safeArgs.output), { recursive: true });
      }
      if (safeArgs.preview_file) {
        safeArgs.preview_file = resolveSandboxedPath(bridge.outputDir, safeArgs.preview_file);
      }

      const bridgeResult = await bridge.callTool("artcraft_run", safeArgs, Number(params.timeout_ms) || bridge.timeoutMs);
      const importedAsset = autoImport && safeArgs.output
        ? maybeAutoImportAsset(safeArgs.output, { outputDir: bridge.outputDir, session, importedAssets })
        : null;
      return { bridge: bridgeResult, outputPath: safeArgs.output || null, importedAsset };
    }
  });

  registry.register({
    name: "artcraft_cli",
    description: "Run an ArtCraft CLI subcommand (export, render, convert, info) with sandboxed output paths and optional auto-import.",
    inputSchema: {
      type: "object",
      required: ["app", "args"],
      properties: {
        app: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        preview: { type: "string", enum: ["none", "auto", "image"] },
        preview_file: { type: "string" },
        output: { type: "string" },
        autoImport: { type: "boolean" },
        timeout_ms: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!params.app || !Array.isArray(params.args)) {
        throw new CommandError(400, "Provide app and args array");
      }
      const safeArgs = { ...params };
      const autoImport = safeArgs.autoImport !== false;
      const explicitOutput = safeArgs.output ? resolveSandboxedPath(bridge.outputDir, safeArgs.output) : null;
      delete safeArgs.autoImport;
      delete safeArgs.output;

      if (safeArgs.preview_file) {
        safeArgs.preview_file = resolveSandboxedPath(bridge.outputDir, safeArgs.preview_file);
      }
      // Reject any .. traversal inside CLI args
      for (const arg of safeArgs.args) {
        if (typeof arg === "string" && (arg.includes("..") || (path.isAbsolute(arg) && !arg.startsWith(bridge.outputDir)))) {
          throw new CommandError(400, `ArtCraft CLI arg outside sandbox: ${arg}`);
        }
      }

      const bridgeResult = await bridge.callTool("artcraft_cli", safeArgs, Number(params.timeout_ms) || bridge.timeoutMs);
      const importedAsset = autoImport && explicitOutput
        ? maybeAutoImportAsset(explicitOutput, { outputDir: bridge.outputDir, session, importedAssets })
        : null;
      return { bridge: bridgeResult, outputPath: explicitOutput, importedAsset };
    }
  });

  registry.register({
    name: "artcraft_help",
    description: "Read CLI help text for an ArtCraft app or subcommand.",
    inputSchema: {
      type: "object",
      required: ["app"],
      properties: {
        app: { type: "string" },
        args: { type: "array", items: { type: "string" } }
      }
    },
    handler: async (params) => {
      if (!params.app) throw new CommandError(400, "Provide ArtCraft app slug");
      return bridge.callTool("artcraft_help", params);
    }
  });
}
