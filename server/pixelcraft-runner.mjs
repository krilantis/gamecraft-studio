import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload } from "./storage.mjs";

const MAX_LOG_CHARS = 8000;

function truncate(str, max = MAX_LOG_CHARS) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

export function detectPixelcraftBin(explicitBin = null, toolsDir = null) {
  const configured = String(explicitBin || process.env.GAMECRAFT_PIXELCRAFT_BIN || "").trim();
  if (configured) return configured;

  if (toolsDir) {
    const localBinDir = path.join(toolsDir, "apps", "pixelcraft", "bin");
    for (const name of ["pixelcraft-cli", "pixelcraft", "pixelcraft-cli.exe", "pixelcraft.exe"]) {
      const candidate = path.join(localBinDir, name);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }

  for (const name of ["pixelcraft-cli", "pixelcraft"]) {
    const probe = spawnSync("which", [name], { encoding: "utf8" });
    if (probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim().split(/\r?\n/)[0];
    }
  }
  return null;
}

export function resolvePixelcraftPath(baseDir, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const root = path.resolve(baseDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new CommandError(400, `PixelCraft path outside sandbox directory: ${rawPath}`);
  }
  return resolved;
}

export class PixelCraftRunner {
  constructor({ pixelcraftBin, outputDir, timeoutMs = 60000 } = {}) {
    this.pixelcraftBin = pixelcraftBin ? String(pixelcraftBin).trim() : null;
    this.outputDir = path.resolve(outputDir);
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 60000);
  }

  get available() {
    return Boolean(this.pixelcraftBin);
  }

  getStatus() {
    if (!this.pixelcraftBin) {
      return {
        available: false,
        bin: null,
        version: null,
        outputDir: this.outputDir,
        upstream: "asad-albadi/PixelCraft",
        altUpstream: "AsQqqq/PixelCraft"
      };
    }
    const probe = spawnSync(this.pixelcraftBin, ["--version"], { encoding: "utf8", timeout: 5000 });
    const firstLine = (probe.stdout || "").split(/\r?\n/)[0]?.trim() || null;
    return {
      available: probe.status === 0,
      bin: this.pixelcraftBin,
      version: firstLine,
      outputDir: this.outputDir,
      upstream: "asad-albadi/PixelCraft",
      altUpstream: "AsQqqq/PixelCraft"
    };
  }

  exec(args = [], { stdinJson = null, timeoutMs = this.timeoutMs } = {}) {
    if (!this.pixelcraftBin) {
      throw new CommandError(503, "PixelCraft CLI binary is not configured or installed");
    }
    fs.mkdirSync(this.outputDir, { recursive: true });
    const limit = Math.max(1000, Math.min(180000, Number(timeoutMs) || this.timeoutMs));

    return new Promise((resolve, reject) => {
      const proc = spawn(this.pixelcraftBin, args.map((a) => String(a)), {
        cwd: this.outputDir,
        stdio: [stdinJson !== null ? "pipe" : "ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (c) => { if (stdout.length < 2 * 1024 * 1024) stdout += c; });
      proc.stderr.on("data", (c) => { if (stderr.length < 256 * 1024) stderr += c; });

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
        reject(new CommandError(502, `Failed to start PixelCraft CLI: ${err.message}`));
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new CommandError(504, `PixelCraft CLI timed out after ${limit}ms`));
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
}

function maybeImportPixelcraftAsset(filePath, { outputDir, session, importedAssets }) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (![".png", ".svg", ".webp"].includes(ext)) return null;
  const rel = path.relative(outputDir, filePath);
  const asset = importAssetFromPayload({ path: rel }, { assetsDir: outputDir, importedAssets });
  session.world.addAsset(asset);
  const version = session.bumpVersion();
  session.broadcast("asset_imported", { asset, version });
  session.broadcast("scene_changed", { version, source: "agent", scene: session.world.toJSON() });
  return asset;
}

export function registerPixelcraftActions(registry, runner) {
  if (!runner || !runner.available) return;

  registry.register({
    name: "pixelcraft_status",
    description: "Check PixelCraft CLI availability, version, and sandbox output directory.",
    inputSchema: { type: "object", properties: {} },
    handler: () => runner.getStatus()
  });

  registry.register({
    name: "pixelcraft_commands",
    description: "Discover every command and parameter exposed by the installed PixelCraft CLI binary (`pixelcraft-cli commands`).",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string" }
      }
    },
    handler: async (params) => {
      const res = await runner.exec(["commands"]);
      if (params.filter && Array.isArray(res.data?.commands)) {
        const q = String(params.filter).toLowerCase();
        return {
          ...res,
          data: {
            ...res.data,
            commands: res.data.commands.filter((c) => JSON.stringify(c).toLowerCase().includes(q))
          }
        };
      }
      return res;
    }
  });

  registry.register({
    name: "pixelcraft_run",
    description: "Run ordered PixelCraft commands via CLI control channel with sandboxed input/output paths and auto-import for PNG/SVG/WebP outputs.",
    inputSchema: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: { type: "array", items: { type: "object" } },
        input: { type: "string" },
        output: { type: "string" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!Array.isArray(params.steps)) {
        throw new CommandError(400, "Provide steps array for pixelcraft_run");
      }
      const inputPath = params.input ? resolvePixelcraftPath(runner.outputDir, params.input) : null;
      const outputPath = params.output ? resolvePixelcraftPath(runner.outputDir, params.output) : null;
      if (outputPath) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      }
      const cliArgs = ["run"];
      if (inputPath) cliArgs.push("--input", inputPath);
      if (outputPath) cliArgs.push("--output", outputPath);

      const res = await runner.exec(cliArgs, {
        stdinJson: { steps: params.steps, input: inputPath, output: outputPath },
        timeoutMs: params.timeoutMs
      });

      const autoImport = params.autoImport !== false;
      const importedAsset = res.ok && autoImport && outputPath
        ? maybeImportPixelcraftAsset(outputPath, { outputDir: runner.outputDir, session, importedAssets })
        : null;

      return { ...res, outputPath, importedAsset };
    }
  });

  registry.register({
    name: "pixelcraft_cli",
    description: "Run a verbatim PixelCraft CLI subcommand with sandboxed arguments and optional output auto-import.",
    inputSchema: {
      type: "object",
      required: ["args"],
      properties: {
        args: { type: "array", items: { type: "string" } },
        output: { type: "string" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!Array.isArray(params.args)) {
        throw new CommandError(400, "Provide args array for pixelcraft_cli");
      }
      const safeArgs = params.args.map((a) => String(a));
      for (const arg of safeArgs) {
        if (arg.includes("..") || (path.isAbsolute(arg) && !arg.startsWith(runner.outputDir))) {
          throw new CommandError(400, `PixelCraft CLI arg outside sandbox: ${arg}`);
        }
      }
      const outputPath = params.output ? resolvePixelcraftPath(runner.outputDir, params.output) : null;
      const res = await runner.exec(safeArgs, { timeoutMs: params.timeoutMs });
      const autoImport = params.autoImport !== false;
      const importedAsset = res.ok && autoImport && outputPath
        ? maybeImportPixelcraftAsset(outputPath, { outputDir: runner.outputDir, session, importedAssets })
        : null;
      return { ...res, outputPath, importedAsset };
    }
  });
}
