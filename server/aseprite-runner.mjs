import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { CommandError } from "./command-registry.mjs";
import { importAssetFromPayload } from "./storage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LUA_LIBRARY_DIR = path.join(__dirname, "lua");
const MAX_LOG_CHARS = 8000;

export const LUA_LIBRARY_META = {
  starter_template: {
    file: "starter_template.lua",
    description: "Create a clean Character (base/gear/weapon/effect layers + 5 animation tags) or Prop (subject/shadow) .aseprite starter with declared palette.",
    params: ["kind", "width", "height", "output", "palette"]
  },
  export_sheet: {
    file: "export_sheet.lua",
    description: "Export an .aseprite/.ase file to a grid PNG spritesheet + JSON metadata.",
    params: ["input", "sheet", "data", "columns"]
  },
  border_check: {
    file: "border_check.lua",
    description: "Report-only QA checker flagging partial-alpha edge fringe and border opaque pixels.",
    params: ["input"]
  },
  palette_lock: {
    file: "palette_lock.lua",
    description: "Report-only QA checker auditing off-palette pixels, partial alpha, and ghost palette entries.",
    params: ["input", "palette"]
  },
  sprite_info: {
    file: "sprite_info.lua",
    description: "Inspect dimensions, layers, frames, and animation tags of an .aseprite or PNG file.",
    params: ["input"]
  }
};

function truncate(str, max = MAX_LOG_CHARS) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

export function detectAsepriteBin(explicitBin = null) {
  const configured = String(
    explicitBin || process.env.GAMECRAFT_ASEPRITE_BIN || process.env.ASEPRITE_PATH || ""
  ).trim();
  if (configured) return configured;

  for (const name of ["aseprite", "libresprite"]) {
    const probe = spawnSync("which", [name], { encoding: "utf8" });
    if (probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim().split(/\r?\n/)[0];
    }
  }

  // Check sibling personal headless backup (only if runtime has been restored locally)
  const siblingWrapper = path.resolve(__dirname, "../../asesprite/aseprite");
  const siblingRuntime = path.resolve(__dirname, "../../asesprite/.runtime/bin/aseprite");
  if (fs.existsSync(siblingWrapper) && fs.existsSync(siblingRuntime)) {
    return siblingWrapper;
  }

  return null;
}

export function resolveAsepritePath(baseDir, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const root = path.resolve(baseDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new CommandError(400, `Aseprite path outside sandbox directory: ${rawPath}`);
  }
  return resolved;
}

export class AsepriteRunner {
  constructor({ asepriteBin, outputDir, timeoutMs = 60000 } = {}) {
    this.asepriteBin = asepriteBin ? String(asepriteBin).trim() : null;
    this.outputDir = path.resolve(outputDir);
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 60000);
  }

  get available() {
    return Boolean(this.asepriteBin);
  }

  listLuaLibrary() {
    return Object.entries(LUA_LIBRARY_META).map(([name, meta]) => ({
      name,
      file: meta.file,
      description: meta.description,
      params: meta.params,
      exists: fs.existsSync(path.join(LUA_LIBRARY_DIR, meta.file))
    }));
  }

  getStatus() {
    if (!this.asepriteBin) {
      return { available: false, bin: null, version: null, outputDir: this.outputDir, luaScripts: this.listLuaLibrary() };
    }
    const probe = spawnSync(this.asepriteBin, ["--version"], { encoding: "utf8", timeout: 5000 });
    const firstLine = (probe.stdout || "").split(/\r?\n/)[0]?.trim() || null;
    return {
      available: probe.status === 0,
      bin: this.asepriteBin,
      version: firstLine,
      outputDir: this.outputDir,
      luaScripts: this.listLuaLibrary()
    };
  }

  runBatch({ scriptPath = null, luaCode = null, scriptParams = {}, cliArgs = [], timeoutMs = this.timeoutMs } = {}) {
    if (!this.asepriteBin) {
      throw new CommandError(503, "Headless Aseprite binary is not configured or installed");
    }
    fs.mkdirSync(this.outputDir, { recursive: true });

    let resolvedScript = scriptPath;
    if (!resolvedScript && typeof luaCode === "string" && luaCode.trim()) {
      const scriptsDir = path.join(this.outputDir, ".lua-tmp");
      fs.mkdirSync(scriptsDir, { recursive: true });
      resolvedScript = path.join(scriptsDir, `custom_${crypto.randomBytes(4).toString("hex")}.lua`);
      fs.writeFileSync(resolvedScript, luaCode, "utf8");
    }

    // Per bench rule: --script-param MUST precede --script
    const args = ["-b"];
    for (const [k, v] of Object.entries(scriptParams || {})) {
      if (v === undefined || v === null) continue;
      args.push("--script-param", `${String(k)}=${String(v)}`);
    }
    if (resolvedScript) {
      args.push("--script", resolvedScript);
    }
    if (Array.isArray(cliArgs) && cliArgs.length > 0) {
      args.push(...cliArgs.map((a) => String(a)));
    }

    const limit = Math.max(1000, Math.min(180000, Number(timeoutMs) || this.timeoutMs));

    return new Promise((resolve, reject) => {
      const proc = spawn(this.asepriteBin, args, {
        cwd: this.outputDir,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (c) => { if (stdout.length < 2 * 1024 * 1024) stdout += c; });
      proc.stderr.on("data", (c) => { if (stderr.length < 256 * 1024) stderr += c; });

      const timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      }, limit);

      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new CommandError(502, `Failed to start Aseprite: ${err.message}`));
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new CommandError(504, `Headless Aseprite timed out after ${limit}ms`));
          return;
        }
        const marker = stdout.split(/\r?\n/).find((l) => l.startsWith("GAMECRAFT_ASEPRITE_JSON:"));
        let jsonReport = null;
        if (marker) {
          try {
            jsonReport = JSON.parse(marker.slice("GAMECRAFT_ASEPRITE_JSON:".length));
          } catch {
            jsonReport = null;
          }
        }
        resolve({
          ok: code === 0,
          exitCode: Number(code ?? 1),
          report: jsonReport,
          stdout: truncate(stdout),
          stderr: truncate(stderr)
        });
      });
    });
  }
}

function maybeImportAsepriteAsset(filePath, { outputDir, session, importedAssets }) {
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

export function registerAsepriteActions(registry, runner) {
  if (!runner || !runner.available) return;

  registry.register({
    name: "aseprite_status",
    description: "Check headless Aseprite availability, version, sandbox output directory, and built-in Lua library scripts.",
    inputSchema: { type: "object", properties: {} },
    handler: () => runner.getStatus()
  });

  registry.register({
    name: "aseprite_list_scripts",
    description: "List GameCraft's built-in Aseprite Lua library scripts (starter_template, export_sheet, border_check, palette_lock, sprite_info) and their parameters.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({ scripts: runner.listLuaLibrary() })
  });

  registry.register({
    name: "aseprite_run_lua",
    description: "Run a built-in Lua library script (scriptName) or custom Lua code (luaCode) headlessly in Aseprite (-b --script-param ... --script ...) inside the sandboxed output directory.",
    inputSchema: {
      type: "object",
      properties: {
        scriptName: { type: "string", enum: Object.keys(LUA_LIBRARY_META) },
        luaCode: { type: "string" },
        params: { type: "object" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (input, { session, importedAssets }) => {
      let scriptPath = null;
      if (input.scriptName) {
        const meta = LUA_LIBRARY_META[input.scriptName];
        if (!meta) {
          throw new CommandError(404, `Unknown Lua library script "${input.scriptName}"`);
        }
        scriptPath = path.join(LUA_LIBRARY_DIR, meta.file);
      } else if (!input.luaCode || typeof input.luaCode !== "string") {
        throw new CommandError(400, "Provide either scriptName or luaCode");
      }

      const safeParams = { ...(input.params && typeof input.params === "object" ? input.params : {}) };
      for (const pathKey of ["input", "output", "sheet", "data"]) {
        if (typeof safeParams[pathKey] === "string" && safeParams[pathKey].trim()) {
          safeParams[pathKey] = resolveAsepritePath(runner.outputDir, safeParams[pathKey]);
          if (pathKey !== "input") {
            fs.mkdirSync(path.dirname(safeParams[pathKey]), { recursive: true });
          }
        }
      }

      const res = await runner.runBatch({
        scriptPath,
        luaCode: input.luaCode || null,
        scriptParams: safeParams,
        timeoutMs: input.timeoutMs
      });

      const autoImport = input.autoImport !== false;
      const candidateOut = safeParams.sheet || safeParams.output || null;
      const importedAsset = res.ok && autoImport && candidateOut
        ? maybeImportAsepriteAsset(candidateOut, { outputDir: runner.outputDir, session, importedAssets })
        : null;

      return {
        ...res,
        outputPath: candidateOut,
        importedAsset
      };
    }
  });

  registry.register({
    name: "aseprite_export_sheet",
    description: "Batch-export a sandboxed .aseprite/.ase file to a grid PNG spritesheet + JSON metadata, auto-import into GameCraft, and return spritePatch.",
    inputSchema: {
      type: "object",
      required: ["input", "sheet"],
      properties: {
        input: { type: "string" },
        sheet: { type: "string" },
        data: { type: "string" },
        columns: { type: "number" },
        autoImport: { type: "boolean" },
        timeoutMs: { type: "number" }
      }
    },
    handler: async (params, { session, importedAssets }) => {
      if (!params.input || !params.sheet) {
        throw new CommandError(400, "Provide sandboxed input (.aseprite) and sheet (.png) paths");
      }
      const inputPath = resolveAsepritePath(runner.outputDir, params.input);
      const sheetPath = resolveAsepritePath(runner.outputDir, params.sheet);
      const dataPath = params.data
        ? resolveAsepritePath(runner.outputDir, params.data)
        : sheetPath.replace(/\.png$/i, ".json");
      fs.mkdirSync(path.dirname(sheetPath), { recursive: true });

      const scriptPath = path.join(LUA_LIBRARY_DIR, LUA_LIBRARY_META.export_sheet.file);
      const res = await runner.runBatch({
        scriptPath,
        scriptParams: {
          input: inputPath,
          sheet: sheetPath,
          data: dataPath,
          columns: Number(params.columns) || 0
        },
        timeoutMs: params.timeoutMs
      });

      let sheetJson = null;
      if (fs.existsSync(dataPath)) {
        try {
          sheetJson = JSON.parse(fs.readFileSync(dataPath, "utf8"));
        } catch {
          sheetJson = null;
        }
      }

      const autoImport = params.autoImport !== false;
      const importedAsset = res.ok && autoImport
        ? maybeImportAsepriteAsset(sheetPath, { outputDir: runner.outputDir, session, importedAssets })
        : null;

      const frameW = Number(res.report?.frameW || sheetJson?.frames?.[0]?.frame?.w || 32);
      const frameH = Number(res.report?.frameH || sheetJson?.frames?.[0]?.frame?.h || 32);

      return {
        ...res,
        sheetPath,
        dataPath,
        sheetJson,
        importedAsset,
        spritePatch: importedAsset
          ? { kind: "image", src: importedAsset.src, frameW, frameH, frame: 0 }
          : null
      };
    }
  });
}
