import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { listTemplates } from "../src/templates/index.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import { StudioSession } from "./session.mjs";
import { CommandError, createDefaultRegistry } from "./command-registry.mjs";
import { BrainProxy } from "./brain-proxy.mjs";
import { PasteBridge, handlePasteBridgeRoute } from "./paste-bridge.mjs";
import { ArtCraftBridgeClient, detectArtcraftBridge, registerArtcraftActions } from "./artcraft-bridge.mjs";
import { BlenderRunner, detectBlenderBin, registerBlenderActions } from "./blender-runner.mjs";
import { AsepriteRunner, detectAsepriteBin, registerAsepriteActions } from "./aseprite-runner.mjs";
import { PixelCraftRunner, detectPixelcraftBin, registerPixelcraftActions } from "./pixelcraft-runner.mjs";
import { CraftFleetRouter, registerFleetActions } from "./craft-fleet.mjs";
import { StudioWorkspaceManager, WORKSPACE_LANES, registerWorkspaceActions } from "./workspaces.mjs";
import { QaGateSuite, registerQaActions } from "./qa-suite.mjs";
import { getCutsceneHtml, listCutscenes, registerCutsceneActions } from "./cutscene-kit.mjs";
import { DataFactory, registerDataFactoryActions } from "./data-factory.mjs";
import { StudioRecorder, registerRecorderActions } from "./studio-recorder.mjs";
import { registerShapeLibraryActions } from "./shape-library.mjs";
import { StockLibraryManager, registerStockLibraryActions } from "./open-stock-catalog.mjs";
import { PbrPhotoshootRunner, registerPhotoshootActions } from "./pbr-photoshoot.mjs";
import { ExternalEngineBridge, registerEngineBridgeActions } from "./engine-bridges.mjs";
import { registerProcgenActions } from "./procgen-kit.mjs";
import { registerVoxelForgeActions } from "./voxel-forge.mjs";
import { registerVstActions } from "./vst-host.mjs";
import { SpriteBoothBridge, registerProcgenAddonsActions } from "./procgen-addons.mjs";
import {
  BUILTIN_ASSETS,
  getProject,
  importAssetFromPayload,
  isValidProjectId,
  listProjects,
  sanitizeProjectId,
  saveProject,
  scanAssetsDir
} from "./storage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const SRC_DIR = path.join(ROOT_DIR, "src");

const SESSION_COOKIE_NAME = "gamecraft_session";
const CSRF_HEADER_NAME = "x-gamecraft-csrf";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".stl": "model/stl",
  ".obj": "text/plain; charset=utf-8",
  ".dxf": "text/plain; charset=utf-8",
  ".step": "text/plain; charset=utf-8",
  ".stp": "text/plain; charset=utf-8"
};

const WEB_PREVIEW_CSP = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self' data: blob:; form-action 'self'";
const CUTSCENE_PREVIEW_CSP = "sandbox allow-scripts; default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none'";
const WASM_PREVIEW_CSP = "sandbox allow-scripts allow-downloads; default-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob:; connect-src 'self' data: blob:; form-action 'self'";

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(body);
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8", extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(text),
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  res.end(text);
}

function readJsonBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new CommandError(413, "Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new CommandError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function serveStaticFile(res, baseDir, relPath, extraHeaders = {}) {
  const cleanRel = relPath.replace(/^\/+/, "");
  const resolved = path.resolve(baseDir, cleanRel);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    if (cleanRel === "favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, 404, { error: "Not found" }, extraHeaders["Access-Control-Allow-Origin"] ? { "Access-Control-Allow-Origin": extraHeaders["Access-Control-Allow-Origin"] } : {});
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": content.length,
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  res.end(content);
}

/**
 * Resolve a WASM app sub-path. Some upstream eframe/trunk releases (e.g. photocraft-web 0.23.1)
 * ship app/<name>.js importing "./snippets/..." relative to app/, while the snippets folder is
 * packaged at the site root. Fall back to the root copy so the module graph loads. The fallback
 * stays inside wasmDir (serveStaticFile re-checks containment).
 */
function resolveWasmSubPath(wasmDir, subPath) {
  const clean = String(subPath || "").replace(/^\/+/, "");
  const direct = path.resolve(wasmDir, clean);
  if (fs.existsSync(direct)) return clean;
  const idx = clean.indexOf("snippets/");
  if (idx > 0) {
    const rootRel = clean.slice(idx);
    const alt = path.resolve(wasmDir, rootRel);
    if ((alt === wasmDir || alt.startsWith(wasmDir + path.sep)) && fs.existsSync(alt) && fs.statSync(alt).isFile()) {
      return rootRel;
    }
  }
  return clean;
}

function safeCompare(aStr, bStr) {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(String(aStr), "utf8");
  const b = Buffer.from(String(bStr), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function hasJsonContentType(req) {
  const ct = String(req.headers["content-type"] || "").toLowerCase().trim();
  return ct === "application/json" || ct.startsWith("application/json;");
}

function assertSameOriginIfPresent(req) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return;
  const host = String(req.headers.host || "").trim();
  if (!host) throw new CommandError(403, "Forbidden: missing Host header");
  if (origin === "null") {
    throw new CommandError(403, "Forbidden: opaque-origin cross-site request rejected");
  }
  try {
    const parsed = new URL(origin);
    if (parsed.host !== host) {
      throw new CommandError(403, `Forbidden: cross-origin request rejected (${parsed.host} != ${host})`);
    }
  } catch (err) {
    if (err instanceof CommandError) throw err;
    throw new CommandError(403, "Forbidden: invalid Origin header");
  }
}

export function createServer(options = {}) {
  const projectsDir = options.projectsDir || path.join(ROOT_DIR, ".gamecraft-projects");
  const assetsDir = options.assetsDir || null;
  const initialProjectFile = options.projectFile || null;

  // 4-role server-enforced RBAC tokens
  const apiToken = options.apiToken || process.env.GAMECRAFT_API_TOKEN || crypto.randomBytes(24).toString("hex");
  const roleTokens = {
    admin: apiToken,
    gatekeeper: options.gatekeeperToken || process.env.GAMECRAFT_GATEKEEPER_TOKEN || crypto.randomBytes(24).toString("hex"),
    builder: options.builderToken || process.env.GAMECRAFT_BUILDER_TOKEN || crypto.randomBytes(24).toString("hex"),
    viewer: options.viewerToken || process.env.GAMECRAFT_VIEWER_TOKEN || crypto.randomBytes(24).toString("hex")
  };

  // Per-boot session cookie HMAC secret + single-use bootstrap code + separate read-only preview capability key
  const sessionSecret = crypto.randomBytes(32);
  const sessionCookies = {};
  for (const [role, tok] of Object.entries(roleTokens)) {
    sessionCookies[role] = crypto.createHmac("sha256", sessionSecret).update(`${role}:${tok}`).digest("hex");
  }
  let singleUseBootstrapCode = crypto.randomBytes(24).toString("hex");
  const previewKey = crypto.randomBytes(16).toString("hex");

  const importedAssets = [];

  let initialScene = null;
  if (initialProjectFile && fs.existsSync(initialProjectFile)) {
    try {
      initialScene = JSON.parse(fs.readFileSync(initialProjectFile, "utf8"));
    } catch {
      initialScene = null;
    }
  }
  const session = new StudioSession({
    initialScene,
    forceIsolationUnavailable: Boolean(options.forceIsolationUnavailable)
  });
  const registry = createDefaultRegistry();

  const artcraftSpec = detectArtcraftBridge(options.artcraftBridge ?? null);
  const artcraftOutputDir = options.artcraftOutputDir || assetsDir || path.join(ROOT_DIR, ".gamecraft-artcraft");
  const artcraftBridge = artcraftSpec
    ? new ArtCraftBridgeClient({ commandSpec: artcraftSpec, outputDir: artcraftOutputDir })
    : null;
  if (artcraftBridge) {
    registerArtcraftActions(registry, artcraftBridge);
  }

  const blenderBin = detectBlenderBin(options.blenderBin ?? null);
  const blenderOutputDir = options.blenderOutputDir || assetsDir || path.join(ROOT_DIR, ".gamecraft-blender");
  const blenderRunner = blenderBin
    ? new BlenderRunner({ blenderBin, outputDir: blenderOutputDir })
    : null;
  if (blenderRunner) {
    registerBlenderActions(registry, blenderRunner);
  }

  const asepriteBin = detectAsepriteBin(options.asepriteBin ?? null);
  const asepriteOutputDir = options.asepriteOutputDir || assetsDir || path.join(ROOT_DIR, ".gamecraft-aseprite");
  const asepriteRunner = asepriteBin
    ? new AsepriteRunner({ asepriteBin, outputDir: asepriteOutputDir })
    : null;
  if (asepriteRunner) {
    registerAsepriteActions(registry, asepriteRunner);
  }

  const toolsDir = options.toolsDir || process.env.GAMECRAFT_TOOLS_DIR || path.join(ROOT_DIR, ".gamecraft-tools");

  const pixelcraftBin = detectPixelcraftBin(options.pixelcraftBin ?? null, toolsDir);
  const pixelcraftOutputDir = options.pixelcraftOutputDir || assetsDir || path.join(ROOT_DIR, ".gamecraft-pixelcraft");
  const pixelcraftRunner = pixelcraftBin
    ? new PixelCraftRunner({ pixelcraftBin, outputDir: pixelcraftOutputDir })
    : null;
  if (pixelcraftRunner) {
    registerPixelcraftActions(registry, pixelcraftRunner);
  }

  const defaultSiblingSuite = path.resolve(ROOT_DIR, "..", "artcraft-suite");
  const siblingSuiteDir = options.siblingSuiteDir !== undefined
    ? options.siblingSuiteDir
    : (fs.existsSync(defaultSiblingSuite) ? defaultSiblingSuite : null);
  const fleetOutputDir = options.fleetOutputDir || assetsDir || path.join(ROOT_DIR, ".gamecraft-fleet");
  const craftFleet = new CraftFleetRouter({
    toolsDir,
    outputDir: fleetOutputDir,
    siblingSuiteDir,
    artcraftBridge,
    craftAiMcpBin: options.craftAiMcpBin ?? null,
    installerOptions: options.fleetInstallerOptions || {},
    session
  });
  registerFleetActions(registry, craftFleet);

  const cutscenesDir = options.cutscenesDir || path.join(projectsDir, "_cutscenes");
  const workspace = new StudioWorkspaceManager({ projectsDir, assetsDir, cutscenesDir, session });
  registerWorkspaceActions(registry, workspace);

  // Automatic stale invalidation whenever session scene or DESIGN.md mutates
  session.onMutate = (reason) => workspace.invalidateStaleSteps(reason);

  const qaSuite = new QaGateSuite({
    projectsDir,
    assetsDir,
    cutscenesDir,
    session,
    workspace,
    craftFleet,
    blenderRunner,
    asepriteRunner,
    qaEngineOptions: {
      craftAnythingBin: options.craftAnythingBin ?? null,
      reaBin: options.reaBin ?? null,
      rustAnythingBin: options.rustAnythingBin ?? null,
      pixelyCmd: options.pixelyCmd ?? null,
      chromeBin: options.chromeBin !== undefined ? options.chromeBin : undefined,
      forceIsolationUnavailable: Boolean(options.forceIsolationUnavailable)
    }
  });
  registerQaActions(registry, qaSuite);

  registerCutsceneActions(registry, { cutscenesDir });

  // Clean Synthetic Data Factory (live trajectory capture + headless teacher rollouts + SHA-256 bundle export)
  const dataFactory = new DataFactory({
    projectsDir,
    registry,
    qaSuite,
    workspace,
    session,
    getRedactedSecrets: () => [
      apiToken,
      roleTokens.builder,
      roleTokens.gatekeeper,
      roleTokens.viewer,
      previewKey,
      options.brainKey || process.env.GAMECRAFT_BRAIN_KEY || ""
    ].filter(Boolean),
    createIsolatedServer: (srvOpts) => createServer(srvOpts)
  });
  registerDataFactoryActions(registry, dataFactory);

  const recorder = new StudioRecorder({
    projectsDir,
    registry,
    qaSuite,
    workspace,
    session,
    chromeBin: options.chromeBin !== undefined ? options.chromeBin : undefined,
    ffmpegBin: options.ffmpegBin !== undefined ? options.ffmpegBin : undefined
  });
  registerRecorderActions(registry, recorder);

  registerShapeLibraryActions(registry, {
    projectsDir,
    workspace,
    session,
    importedAssets
  });

  const stockLibrary = new StockLibraryManager({
    toolsDir,
    projectsDir,
    fetchImpl: options.stockFetch || undefined,
    allowLocalhostForTest: Boolean(options.allowLocalhostStockForTest)
  });
  registerStockLibraryActions(registry, stockLibrary, {
    session,
    workspace,
    importedAssets
  });

  const photoshoot = new PbrPhotoshootRunner({
    projectsDir,
    toolsDir,
    photoshootBin: options.photoshootBin !== undefined ? options.photoshootBin : undefined,
    session,
    importedAssets
  });
  registerPhotoshootActions(registry, photoshoot);

  const engineBridge = new ExternalEngineBridge({
    projectsDir,
    toolsDir,
    workspace,
    session
  });
  registerEngineBridgeActions(registry, engineBridge);

  registerProcgenActions(registry, {
    projectsDir,
    workspace,
    session,
    importedAssets
  });

  registerVoxelForgeActions(registry, {
    projectsDir,
    workspace,
    session,
    importedAssets
  });

  registerVstActions(registry, {
    projectsDir,
    assetsDir,
    workspace,
    session,
    importedAssets,
    options: {
      vstSidecarDir: options.vstSidecarDir,
      vstPython: options.vstPython,
      vstPluginsDir: options.vstPluginsDir,
      vstHomeDir: options.vstHomeDir,
      vstScript: options.vstScript,
      vstTimeoutMs: options.vstTimeoutMs
    }
  });

  const spriteBooth = new SpriteBoothBridge({
    repoRoot: ROOT_DIR,
    spriteboothDir: options.spriteboothDir !== undefined ? options.spriteboothDir : undefined,
    session,
    importedAssets
  });
  registerProcgenAddonsActions(registry, spriteBooth);

  // Sliding-window auth failure rate limiter (prevents brute-force on /api/auth/session & /auth/bootstrap)
  const authRateLimitMax = Math.max(5, Number(options.authRateLimitMax ?? 25));
  const authRateWindowMs = Math.max(1000, Number(options.authRateWindowMs ?? 60000));
  const authFailuresByIp = new Map();
  function isAuthRateLimited(req) {
    const ip = String(req.socket?.remoteAddress || "local");
    const now = Date.now();
    const list = (authFailuresByIp.get(ip) || []).filter((ts) => now - ts < authRateWindowMs);
    if (list.length === 0) authFailuresByIp.delete(ip);
    else authFailuresByIp.set(ip, list);
    return list.length >= authRateLimitMax;
  }
  function recordAuthFailure(req) {
    const ip = String(req.socket?.remoteAddress || "local");
    const now = Date.now();
    const list = (authFailuresByIp.get(ip) || []).filter((ts) => now - ts < authRateWindowMs);
    list.push(now);
    authFailuresByIp.set(ip, list);
    if (authFailuresByIp.size > 512) {
      const firstKey = authFailuresByIp.keys().next().value;
      authFailuresByIp.delete(firstKey);
    }
  }

  // --- Dedicated Separate Credential-Free Preview Server ---
  let previewServer = null;
  let previewOrigin = "";
  let previewBoundWildcard = false;
  let previewBoundPort = 0;
  const configuredPreviewPublicOrigin = String(
    options.previewPublicOrigin || process.env.GAMECRAFT_PREVIEW_PUBLIC_ORIGIN || ""
  ).trim().replace(/\/+$/, "");

  function resolvePreviewOriginForRequest(req) {
    if (configuredPreviewPublicOrigin) return configuredPreviewPublicOrigin;
    if (previewBoundWildcard && previewBoundPort > 0 && req?.headers?.host) {
      const rawHost = String(req.headers.host).trim();
      const hostname = rawHost.startsWith("[")
        ? rawHost.slice(0, rawHost.indexOf("]") + 1)
        : rawHost.split(":")[0];
      if (hostname && hostname !== "0.0.0.0" && hostname !== "::") {
        return `http://${hostname}:${previewBoundPort}`;
      }
    }
    return previewOrigin || "";
  }

  const previewHandler = (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.2");
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || "GET";

      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { ok: false, error: "Preview origin is read-only" });
        return;
      }

      const prefix = `/preview-box/${previewKey}/`;
      if (!pathname.startsWith(prefix)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized preview access" });
        return;
      }

      const rest = pathname.slice(prefix.length);
      const commonSec = {
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store"
      };

      if (rest === "play-stage.html") {
        const html = buildStandaloneHtml(session.world.toJSON());
        sendText(res, 200, html, "text/html; charset=utf-8", {
          ...commonSec,
          "Content-Security-Policy": "sandbox allow-scripts; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'none'; form-action 'none';"
        });
        return;
      }

      if (rest === "web" || rest.startsWith("web/")) {
        const sub = rest === "web" || rest === "web/" ? "index.html" : rest.slice("web/".length);
        serveStaticFile(res, workspace.webAppDir, sub, {
          ...commonSec,
          "Content-Security-Policy": WEB_PREVIEW_CSP
        });
        return;
      }

      if (rest.startsWith("cutscene/")) {
        const id = rest.slice("cutscene/".length);
        if (!isValidProjectId(id)) {
          sendJson(res, 400, { error: "Invalid cutscene id" });
          return;
        }
        const html = getCutsceneHtml(cutscenesDir, id);
        if (!html) {
          sendJson(res, 404, { error: "Cutscene not found" });
          return;
        }
        sendText(res, 200, html, "text/html; charset=utf-8", {
          ...commonSec,
          "Content-Security-Policy": CUTSCENE_PREVIEW_CSP
        });
        return;
      }

      if (rest.startsWith("wasm/")) {
        const wasmRest = rest.slice("wasm/".length);
        const slashIdx = wasmRest.indexOf("/");
        const appId = slashIdx === -1 ? wasmRest : wasmRest.slice(0, slashIdx);
        if (!isValidProjectId(appId)) {
          sendJson(res, 400, { error: "Invalid WASM app id" });
          return;
        }
        const resolvedApp = craftFleet.resolveInstalledApp(appId);
        if (!resolvedApp?.wasmDir) {
          sendJson(res, 404, { error: `WASM build for "${appId}" is not installed` });
          return;
        }
        const subPath = slashIdx === -1 || !wasmRest.slice(slashIdx + 1) ? "index.html" : wasmRest.slice(slashIdx + 1);
        const wasmOrigin = previewOrigin || "'self'";
        const wasmCsp = `default-src ${wasmOrigin} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob:; connect-src ${wasmOrigin} data: blob:; form-action 'none'`;
        // Sandboxed (origin "null") frame loads ES modules cross-origin: the credential-free preview
        // origin must answer every WASM static file (including 404s) with a permissive ACAO.
        serveStaticFile(res, resolvedApp.wasmDir, resolveWasmSubPath(resolvedApp.wasmDir, subPath), {
          ...commonSec,
          "Content-Security-Policy": wasmCsp,
          "Access-Control-Allow-Origin": "*",
          "Cross-Origin-Resource-Policy": "cross-origin"
        });
        return;
      }

      if (rest.startsWith("artifacts/")) {
        if (!assetsDir) {
          sendJson(res, 404, { error: "No assets directory configured" });
          return;
        }
        serveStaticFile(res, assetsDir, rest.slice("artifacts/".length), {
          ...commonSec,
          "Content-Security-Policy": "sandbox; default-src 'none'"
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch {
      sendJson(res, 500, { error: "Preview error" });
    }
  };

  previewServer = http.createServer(previewHandler);

  // --- Auth & RBAC Helpers (NO query-string ?token= support!) ---
  function matchRoleByToken(provided) {
    if (!provided) return null;
    for (const role of ["admin", "gatekeeper", "builder", "viewer"]) {
      if (safeCompare(provided, roleTokens[role])) return role;
    }
    return null;
  }

  function resolveAuth(req) {
    const authHeader = String(req.headers.authorization || "");
    let provided = "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      provided = authHeader.slice(7).trim();
    } else if (req.headers["x-api-token"]) {
      provided = String(req.headers["x-api-token"]).trim();
    }
    if (provided) {
      const role = matchRoleByToken(provided);
      if (role) return { authenticated: true, role, via: "bearer" };
      return { authenticated: false, role: null, via: "invalid_bearer" };
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieVal = cookies[SESSION_COOKIE_NAME];
    if (cookieVal) {
      for (const role of ["admin", "gatekeeper", "builder", "viewer"]) {
        if (safeCompare(cookieVal, sessionCookies[role])) {
          return { authenticated: true, role, via: "cookie" };
        }
      }
    }
    return { authenticated: false, role: null, via: "none" };
  }

  function requireAuth(req, res, allowedRoles = ["viewer", "builder", "gatekeeper", "admin"]) {
    const auth = resolveAuth(req);
    if (!auth.authenticated) {
      sendJson(res, 401, { ok: false, error: "Unauthorized: valid API token or Studio session cookie required" });
      return null;
    }
    if (!allowedRoles.includes(auth.role)) {
      sendJson(res, 403, {
        ok: false,
        error: `Forbidden: role "${auth.role}" cannot access this endpoint (requires: ${allowedRoles.join(", ")})`
      });
      return null;
    }
    return auth;
  }

  function enforceMutationGuards(req, auth) {
    assertSameOriginIfPresent(req);
    if (!hasJsonContentType(req)) {
      throw new CommandError(415, "Unsupported Media Type: JSON mutations require Content-Type: application/json");
    }
    if (auth?.via === "cookie" && String(req.headers[CSRF_HEADER_NAME] || "").trim() !== "1") {
      throw new CommandError(403, "Forbidden: missing X-GameCraft-Csrf header for cookie-authenticated mutation");
    }
  }

  function buildSessionCookieHeader(role, clear = false) {
    if (clear) {
      return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
    }
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookies[role])}; HttpOnly; SameSite=Strict; Path=/`;
  }

  let server = null;
  const brainAllowExec = Boolean(
    options.brainAllowExec !== undefined
      ? options.brainAllowExec
      : process.env.GAMECRAFT_BRAIN_ALLOW_EXEC === "1"
  );
  const getLoopbackBaseUrl = () => {
    const addr = server?.address?.();
    if (!addr || typeof addr !== "object") return "";
    const host = addr.address === "::" || addr.address === "0.0.0.0" ? "127.0.0.1" : addr.address;
    return `http://${host}:${addr.port}`;
  };
  const brainProxy = new BrainProxy({
    brainUrl: options.brainUrl ?? process.env.GAMECRAFT_BRAIN_URL ?? "",
    brainKey: options.brainKey ?? process.env.GAMECRAFT_BRAIN_KEY ?? "",
    brainModel: options.brainModel ?? process.env.GAMECRAFT_BRAIN_MODEL ?? "gpt-4o-mini",
    brainFormat: options.brainFormat ?? process.env.GAMECRAFT_BRAIN_FORMAT ?? "",
    brainAllowExec,
    getBaseUrl: getLoopbackBaseUrl,
    apiToken: roleTokens.admin,
    builderToken: roleTokens.builder,
    session
  });
  const pasteBridge = new PasteBridge({
    registry,
    workspace,
    session,
    projectsDir,
    assetsDir,
    importedAssets,
    getBaseUrl: getLoopbackBaseUrl,
    builderToken: roleTokens.builder,
    limits: options.pasteBridgeLimits || {}
  });

  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || "GET";

      // --- Public Unauthenticated Shell (ZERO user/project/workspace data) ---
      if (method === "GET" && (pathname === "/healthz" || pathname === "/api/health")) {
        sendJson(res, 200, { ok: true, node: process.version, agentApi: true, authRequired: true });
        return;
      }

      if (method === "GET" && pathname === "/") {
        serveStaticFile(res, PUBLIC_DIR, "index.html", { "Cache-Control": "no-store" });
        return;
      }

      if (method === "GET" && pathname.startsWith("/public/")) {
        serveStaticFile(res, PUBLIC_DIR, pathname.slice("/public/".length));
        return;
      }

      if (method === "GET" && pathname.startsWith("/src/")) {
        serveStaticFile(res, SRC_DIR, pathname.slice("/src/".length));
        return;
      }

      // Single-use bootstrap link -> exchanges one-time random code for HttpOnly SameSite=Strict cookie
      if (method === "GET" && pathname === "/auth/bootstrap") {
        if (isAuthRateLimited(req)) {
          sendJson(res, 429, { ok: false, error: "Too many failed authentication attempts; try again later" });
          return;
        }
        const code = String(url.searchParams.get("code") || "").trim();
        if (!singleUseBootstrapCode || !code || !safeCompare(code, singleUseBootstrapCode)) {
          recordAuthFailure(req);
          sendJson(res, 401, { ok: false, error: "Invalid or already used bootstrap code" });
          return;
        }
        singleUseBootstrapCode = null; // Burn immediately
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": buildSessionCookieHeader("admin"),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer"
        });
        res.end();
        return;
      }

      // Auth status & session login/logout
      if (method === "GET" && pathname === "/api/auth/status") {
        const auth = resolveAuth(req);
        if (!auth.authenticated) {
          sendJson(res, 200, { ok: true, authenticated: false, role: null, csrfHeader: "X-GameCraft-Csrf" });
          return;
        }
        const reqPreviewOrigin = resolvePreviewOriginForRequest(req);
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          role: auth.role,
          csrfHeader: "X-GameCraft-Csrf",
          previewOrigin: reqPreviewOrigin || null,
          previewBaseUrl: reqPreviewOrigin ? `${reqPreviewOrigin}/preview-box/${previewKey}` : null
        });
        return;
      }

      if (method === "POST" && pathname === "/api/auth/session") {
        assertSameOriginIfPresent(req);
        if (isAuthRateLimited(req)) {
          sendJson(res, 429, { ok: false, error: "Too many failed authentication attempts; try again later" });
          return;
        }
        if (!hasJsonContentType(req)) {
          throw new CommandError(415, "Unsupported Media Type: Content-Type: application/json required");
        }
        const body = await readJsonBody(req, 64 * 1024);
        const headerToken = String(req.headers.authorization || "").toLowerCase().startsWith("bearer ")
          ? String(req.headers.authorization).slice(7).trim()
          : "";
        const provided = String(body.token || headerToken || "").trim();
        const role = matchRoleByToken(provided);
        if (!role) {
          recordAuthFailure(req);
          sendJson(res, 401, { ok: false, error: "Invalid API token" });
          return;
        }
        const reqPreviewOrigin = resolvePreviewOriginForRequest(req);
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          role,
          csrfHeader: "X-GameCraft-Csrf",
          previewOrigin: reqPreviewOrigin || null,
          previewBaseUrl: reqPreviewOrigin ? `${reqPreviewOrigin}/preview-box/${previewKey}` : null
        }, {
          "Set-Cookie": buildSessionCookieHeader(role)
        });
        return;
      }

      if (method === "POST" && pathname === "/api/auth/logout") {
        const auth = resolveAuth(req);
        if (auth.authenticated) enforceMutationGuards(req, auth);
        sendJson(res, 200, { ok: true, authenticated: false }, {
          "Set-Cookie": buildSessionCookieHeader("admin", true)
        });
        return;
      }

      // --- STRICT AUTH FOR ALL PROTECTED ROUTES BELOW ---

      if (method === "GET" && (pathname === "/workspace-preview" || pathname.startsWith("/workspace-preview/"))) {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const sub = pathname === "/workspace-preview" || pathname === "/workspace-preview/"
          ? "index.html"
          : pathname.slice("/workspace-preview/".length);
        serveStaticFile(res, workspace.webAppDir, sub, {
          "Content-Security-Policy": WEB_PREVIEW_CSP,
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store"
        });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/workspace-artifacts/")) {
        const auth = requireAuth(req, res);
        if (!auth) return;
        if (!assetsDir) {
          sendJson(res, 404, { error: "No assets directory configured" });
          return;
        }
        serveStaticFile(res, assetsDir, pathname.slice("/api/workspace-artifacts/".length), {
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "Referrer-Policy": "no-referrer"
        });
        return;
      }

      if (method === "GET" && pathname === "/api/workspace") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const reqPreviewOrigin = resolvePreviewOriginForRequest(req);
        sendJson(res, 200, {
          ok: true,
          role: auth.role,
          previewOrigin: reqPreviewOrigin || null,
          previewBaseUrl: reqPreviewOrigin ? `${reqPreviewOrigin}/preview-box/${previewKey}` : null,
          workspace: workspace.getState(),
          database: await workspace.listDbTables(),
          lanes: Object.values(WORKSPACE_LANES)
        });
        return;
      }

      if (method === "GET" && pathname === "/api/qa/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, qa: qaSuite.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/data-factory/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, dataFactory: dataFactory.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/recorder/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, recorder: recorder.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/stock/catalog") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, stock: stockLibrary.getCatalog() });
        return;
      }

      if (method === "GET" && pathname === "/api/photoshoot/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, photoshoot: photoshoot.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/engines/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, engines: engineBridge.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/addons/catalog") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const catalogRes = await registry.execute("addons_catalog", {}, { role: auth.role });
        sendJson(res, 200, { ok: true, ...(catalogRes.result || catalogRes) });
        return;
      }

      if (method === "GET" && pathname.startsWith("/wasm-apps/")) {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const rest = pathname.slice("/wasm-apps/".length);
        const slashIdx = rest.indexOf("/");
        const appId = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
        if (!isValidProjectId(appId)) {
          sendJson(res, 400, { error: "Invalid WASM app id" });
          return;
        }
        const resolvedApp = craftFleet.resolveInstalledApp(appId);
        if (!resolvedApp?.wasmDir) {
          sendJson(res, 404, { error: `WASM build for "${appId}" is not installed` });
          return;
        }
        const subPath = slashIdx === -1 || !rest.slice(slashIdx + 1) ? "index.html" : rest.slice(slashIdx + 1);
        serveStaticFile(res, resolvedApp.wasmDir, resolveWasmSubPath(resolvedApp.wasmDir, subPath), {
          "Content-Security-Policy": WASM_PREVIEW_CSP,
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store"
        });
        return;
      }

      if (method === "GET" && pathname === "/api/fleet/status") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { ok: true, ...craftFleet.getStatus() });
        return;
      }

      if (method === "GET" && pathname === "/api/fleet/catalog") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const pack = url.searchParams.get("pack") || "";
        const lane = url.searchParams.get("lane") || "";
        const tier = url.searchParams.get("tier") || "";
        const search = url.searchParams.get("search") || "";
        const installedOnly = url.searchParams.get("installedOnly") === "1";
        const wasmOnly = url.searchParams.get("wasmOnly") === "1";
        sendJson(res, 200, {
          ok: true,
          apps: craftFleet.listFleet({ pack, lane, tier, search, installedOnly, wasmOnly }),
          status: craftFleet.getStatus()
        });
        return;
      }

      if (method === "GET" && pathname === "/api/fabricators") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const cutscenes = listCutscenes(cutscenesDir);
        const fleetStatus = craftFleet.getStatus();
        sendJson(res, 200, {
          ok: true,
          fabricators: {
            artcraft: { available: Boolean(artcraftBridge?.available) },
            craftAiMcp: fleetStatus.gateways.craftAiMcp,
            fleet: {
              available: true,
              totalCatalog: fleetStatus.totalCatalog,
              installedCount: fleetStatus.installedCount,
              cliReadyCount: fleetStatus.cliReadyCount,
              wasmReadyCount: fleetStatus.wasmReadyCount,
              sourceArchivedCount: fleetStatus.sourceArchivedCount,
              totalMb: fleetStatus.totalMb,
              packs: fleetStatus.packs
            },
            blender: { available: Boolean(blenderRunner?.available) },
            aseprite: { available: Boolean(server.asepriteRunner?.available), scripts: server.asepriteRunner?.listLuaLibrary?.() || [] },
            pixelcraft: { available: Boolean(server.pixelcraftRunner?.available) },
            cutscenes: { available: true, count: cutscenes.length, items: cutscenes }
          }
        });
        return;
      }

      if (pathname.startsWith("/api/agent/")) {
        const auth = requireAuth(req, res);
        if (!auth) return;

        if (method === "GET" && pathname === "/api/agent/brain/status") {
          sendJson(res, 200, { ok: true, ...brainProxy.getStatus() });
          return;
        }

        if (method === "POST" && pathname === "/api/agent/brain/run") {
          if (!["builder", "admin"].includes(auth.role)) {
            sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot run Brain` });
            return;
          }
          enforceMutationGuards(req, auth);
          const body = await readJsonBody(req);
          const result = await brainProxy.run({
            prompt: body.prompt,
            maxSteps: body.maxSteps
          });
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === "POST" && pathname === "/api/agent/brain/stop") {
          if (!["builder", "admin"].includes(auth.role)) {
            sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot stop Brain` });
            return;
          }
          enforceMutationGuards(req, auth);
          const body = await readJsonBody(req);
          const result = brainProxy.stop(body.runId || null);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === "POST" && pathname === "/api/agent/brain/clear") {
          if (!["builder", "admin"].includes(auth.role)) {
            sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot clear Brain` });
            return;
          }
          enforceMutationGuards(req, auth);
          const result = brainProxy.clearHistory();
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (pathname.startsWith("/api/agent/paste")) {
          const handled = await handlePasteBridgeRoute({
            req,
            res,
            method,
            pathname,
            auth,
            pasteBridge,
            enforceMutationGuards,
            readJsonBody,
            sendJson
          });
          if (handled) return;
        }

        if (method === "GET" && pathname === "/api/agent/actions") {
          sendJson(res, 200, { ok: true, role: auth.role, actions: registry.list(auth.role) });
          return;
        }

        if (method === "GET" && pathname === "/api/agent/events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive"
          });
          session.addSseClient(res);
          const keepAlive = setInterval(() => {
            try {
              res.write(": ping\n\n");
            } catch {
              clearInterval(keepAlive);
            }
          }, 20000);
          req.on("close", () => {
            clearInterval(keepAlive);
            session.removeSseClient(res);
          });
          return;
        }

        if (method === "POST" && pathname === "/api/agent/action") {
          enforceMutationGuards(req, auth);
          const body = await readJsonBody(req);
          const out = await registry.execute(body.action, body.params || {}, {
            role: auth.role,
            session,
            projectsDir,
            assetsDir,
            importedAssets
          });
          sendJson(res, 200, out);
          return;
        }

        if (method === "POST" && pathname.startsWith("/api/agent/actions/")) {
          enforceMutationGuards(req, auth);
          const actionName = pathname.slice("/api/agent/actions/".length);
          const body = await readJsonBody(req);
          const out = await registry.execute(actionName, body, {
            role: auth.role,
            session,
            projectsDir,
            assetsDir,
            importedAssets
          });
          sendJson(res, 200, out);
          return;
        }

        sendJson(res, 404, { ok: false, error: "Unknown agent endpoint" });
        return;
      }

      if (method === "GET" && pathname === "/api/templates") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { templates: listTemplates() });
        return;
      }

      if (method === "GET" && pathname === "/api/initial-project") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        if (initialProjectFile && fs.existsSync(initialProjectFile)) {
          const raw = JSON.parse(fs.readFileSync(initialProjectFile, "utf8"));
          sendJson(res, 200, { scene: raw });
        } else {
          sendJson(res, 200, { scene: null });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/projects") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        sendJson(res, 200, { projects: listProjects(projectsDir) });
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const auth = requireAuth(req, res, ["builder", "admin"]);
        if (!auth) return;
        enforceMutationGuards(req, auth);
        const body = await readJsonBody(req);
        const sceneInput = body.scene || body;
        if (body.id !== undefined && !isValidProjectId(body.id)) {
          sendJson(res, 400, { ok: false, error: "Invalid or reserved project id" });
          return;
        }
        const id = isValidProjectId(body.id)
          ? body.id
          : sanitizeProjectId(body.name || sceneInput?.name || "project");
        const saved = saveProject(projectsDir, id, sceneInput);
        sendJson(res, 201, saved);
        return;
      }

      if (pathname.startsWith("/api/projects/")) {
        const id = pathname.slice("/api/projects/".length);
        if (method === "GET") {
          const auth = requireAuth(req, res);
          if (!auth) return;
          if (!isValidProjectId(id)) {
            sendJson(res, 400, { error: "Invalid project id" });
            return;
          }
          const proj = getProject(projectsDir, id);
          if (!proj) {
            sendJson(res, 404, { error: "Project not found" });
            return;
          }
          sendJson(res, 200, proj);
          return;
        }
        if (method === "PUT") {
          const auth = requireAuth(req, res, ["builder", "admin"]);
          if (!auth) return;
          enforceMutationGuards(req, auth);
          if (!isValidProjectId(id)) {
            sendJson(res, 400, { error: "Invalid project id" });
            return;
          }
          const body = await readJsonBody(req);
          const sceneInput = body.scene || body;
          const saved = saveProject(projectsDir, id, sceneInput);
          sendJson(res, 200, saved);
          return;
        }
      }

      if (method === "GET" && pathname === "/api/assets") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const diskAssets = scanAssetsDir(assetsDir);
        sendJson(res, 200, { assets: [...BUILTIN_ASSETS, ...diskAssets, ...importedAssets] });
        return;
      }

      if (method === "POST" && pathname === "/api/assets/import") {
        const auth = requireAuth(req, res, ["builder", "admin"]);
        if (!auth) return;
        enforceMutationGuards(req, auth);
        const body = await readJsonBody(req);
        const asset = importAssetFromPayload(body, { assetsDir, importedAssets });
        sendJson(res, 201, { asset });
        return;
      }

      if (method === "POST" && pathname === "/api/export/html") {
        const auth = requireAuth(req, res);
        if (!auth) return;
        enforceMutationGuards(req, auth);
        const body = await readJsonBody(req);
        const sceneInput = body.scene || body;
        const html = buildStandaloneHtml(sceneInput);
        sendText(res, 200, html, "text/html; charset=utf-8");
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/cutscenes/")) {
        const auth = requireAuth(req, res);
        if (!auth) return;
        const id = pathname.slice("/api/cutscenes/".length);
        if (!isValidProjectId(id)) {
          sendJson(res, 400, { error: "Invalid cutscene id" });
          return;
        }
        const html = getCutsceneHtml(cutscenesDir, id);
        if (!html) {
          sendJson(res, 404, { error: "Cutscene not found" });
          return;
        }
        sendText(res, 200, html, "text/html; charset=utf-8", {
          "Content-Security-Policy": CUTSCENE_PREVIEW_CSP,
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store"
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const status = err instanceof CommandError
        ? err.status
        : (err.message === "Invalid JSON body" || err.message?.startsWith("Provide") || err.message?.startsWith("Asset"))
          ? 400
          : 500;
      sendJson(res, status, { ok: false, error: err.message || "Internal server error" });
    }
  });

  // Automatically start the separate credential-free Preview Server alongside Studio listen()
  const rawListen = server.listen.bind(server);
  server.listen = function wrappedListen(...args) {
    let cb = null;
    if (typeof args[args.length - 1] === "function") {
      cb = args.pop();
    }
    const mainListenHost = typeof args[1] === "string"
      ? args[1]
      : (args[0] && typeof args[0] === "object" && typeof args[0].host === "string" ? args[0].host : null);
    const mainIsWildcard = mainListenHost === "0.0.0.0" || mainListenHost === "::";
    const desiredPreviewHost = options.previewHost || (mainIsWildcard ? mainListenHost : (process.platform === "linux" ? "127.0.0.2" : "localhost"));
    const desiredPreviewPort = Number(options.previewPort ?? 0);

    return rawListen(...args, () => {
      const startPreview = (hostToTry, fallback) => {
        const onErr = () => {
          previewServer.removeListener("error", onErr);
          if (fallback) {
            startPreview(fallback, null);
          } else {
            previewOrigin = "";
            cb?.();
          }
        };
        previewServer.once("error", onErr);
        previewServer.listen(desiredPreviewPort, hostToTry, () => {
          previewServer.removeListener("error", onErr);
          const pAddr = previewServer.address();
          previewBoundPort = pAddr.port;
          previewBoundWildcard = hostToTry === "0.0.0.0" || hostToTry === "::";
          const pHost = previewBoundWildcard ? "127.0.0.2" : hostToTry;
          previewOrigin = configuredPreviewPublicOrigin || `http://${pHost}:${pAddr.port}`;
          server.previewOrigin = previewOrigin;
          server.previewBaseUrl = `${previewOrigin}/preview-box/${previewKey}`;
          cb?.();
        });
      };

      if (previewServer.listening) {
        cb?.();
      } else {
        startPreview(desiredPreviewHost, desiredPreviewHost !== "127.0.0.1" ? "127.0.0.1" : null);
      }
    });
  };

  const rawClose = server.close.bind(server);
  server.close = function wrappedClose(cb) {
    recorder?.close();
    dataFactory?.close();
    artcraftBridge?.close();
    craftFleet?.close();
    for (const sseRes of [...session.clients]) {
      try { sseRes.end(); } catch { /* ignore */ }
      session.removeSseClient(sseRes);
    }
    const finishClose = () => {
      if (previewServer?.listening) {
        previewServer.closeAllConnections?.();
        previewServer.close(() => cb?.());
      } else {
        cb?.();
      }
    };
    const ret = rawClose(finishClose);
    server.closeIdleConnections?.();
    return ret;
  };

  server.apiToken = apiToken;
  server.roleTokens = roleTokens;
  server.bootstrapCode = singleUseBootstrapCode;
  server.previewKey = previewKey;
  server.previewServer = previewServer;
  server.previewOrigin = previewOrigin;
  server.previewBaseUrl = "";
  server.session = session;
  server.registry = registry;
  server.brainProxy = brainProxy;
  server.pasteBridge = pasteBridge;
  server.dataFactory = dataFactory;
  server.recorder = recorder;
  server.stockLibrary = stockLibrary;
  server.photoshoot = photoshoot;
  server.engineBridge = engineBridge;
  server.artcraftBridge = artcraftBridge;
  server.craftFleet = craftFleet;
  server.workspace = workspace;
  server.qaSuite = qaSuite;
  server.blenderRunner = blenderRunner;
  server.asepriteRunner = asepriteRunner;
  server.pixelcraftRunner = pixelcraftRunner;
  return server;
}
