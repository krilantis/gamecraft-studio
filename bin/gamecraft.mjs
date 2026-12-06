#!/usr/bin/env node
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "../server/app.mjs";

const USAGE = `GameCraft Studio v0.2.2-preview.1 — Zero-build AI Conglomerate Creative, Voxel & Game Studio

Usage:
  node bin/gamecraft.mjs [options]

Quickstart:
  node bin/gamecraft.mjs --open

Options:
  --port <n>                     Studio HTTP port (default: 4173; 0 for ephemeral)
  --host <addr>                  Bind address (default: 127.0.0.1; 0.0.0.0 for LAN)
  --open                         Open your default browser directly to the one-time sign-in URL
  --preview-host <addr>          Dedicated preview server bind host (default: 127.0.0.2, or 0.0.0.0 when --host 0.0.0.0)
  --preview-port <n>             Preview server port (default: 0 ephemeral)
  --preview-public-origin <url>  Public origin URL for sandboxed iframes (e.g. http://192.168.1.50:4174)
  --projects-dir <path>          Projects, SQLite DB, QA ledger & recordings directory
  --assets-dir <path>            Optional local assets directory to mount
  --tools-dir <path>             Local post-installed Craft Fleet & stock packs directory
  --max-extract-mb <n>           Fleet installer per-archive uncompressed size cap (default 512; env GAMECRAFT_MAX_EXTRACT_MB)
  --project <file>               Optional scene .json file to open on startup
  --token <secret>               Admin API token (also: --builder-token, --gatekeeper-token, --viewer-token)
  --brain-url / --brain-key / --brain-model / --brain-format  Server-side AI Brain proxy (openai | anthropic | minicpm5)
  --brain-allow-exec             Allow AI Brain to run admin host-exec actions
  --artcraft-bridge / --craft-mcp-bin / --blender-bin / --aseprite-bin / --pixelcraft-bin
  --craft-anything-bin / --rea-bin / --rust-anything-bin / --pixely-cmd / --chrome-bin
  -h, --help                     Show this help message and exit
`;

function parseArgs(argv) {
  const opts = {
    help: false,
    open: false,
    port: 4173,
    host: "127.0.0.1",
    previewHost: null,
    previewPort: 0,
    previewPublicOrigin: null,
    projectsDir: null,
    assetsDir: null,
    projectFile: null,
    token: null,
    builderToken: null,
    gatekeeperToken: null,
    viewerToken: null,
    brainUrl: null,
    brainKey: null,
    brainModel: null,
    brainFormat: null,
    brainAllowExec: false,
    artcraftBridge: null,
    craftAiMcpBin: null,
    toolsDir: null,
    blenderBin: null,
    asepriteBin: null,
    pixelcraftBin: null,
    craftAnythingBin: null,
    reaBin: null,
    rustAnythingBin: null,
    pixelyCmd: null,
    chromeBin: undefined
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--open") {
      opts.open = true;
    } else if (arg === "--port" && argv[i + 1]) {
      const p = Number(argv[++i]);
      opts.port = Number.isFinite(p) && p >= 0 ? p : 4173;
    } else if (arg === "--host" && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === "--preview-host" && argv[i + 1]) {
      opts.previewHost = argv[++i];
    } else if (arg === "--preview-port" && argv[i + 1]) {
      opts.previewPort = Number(argv[++i]) || 0;
    } else if (arg === "--preview-public-origin" && argv[i + 1]) {
      opts.previewPublicOrigin = argv[++i];
    } else if (arg === "--projects-dir" && argv[i + 1]) {
      opts.projectsDir = path.resolve(argv[++i]);
    } else if (arg === "--assets-dir" && argv[i + 1]) {
      opts.assetsDir = path.resolve(argv[++i]);
    } else if (arg === "--project" && argv[i + 1]) {
      opts.projectFile = path.resolve(argv[++i]);
    } else if (arg === "--token" && argv[i + 1]) {
      opts.token = argv[++i];
    } else if (arg === "--builder-token" && argv[i + 1]) {
      opts.builderToken = argv[++i];
    } else if (arg === "--gatekeeper-token" && argv[i + 1]) {
      opts.gatekeeperToken = argv[++i];
    } else if (arg === "--viewer-token" && argv[i + 1]) {
      opts.viewerToken = argv[++i];
    } else if (arg === "--brain-url" && argv[i + 1]) {
      opts.brainUrl = argv[++i];
    } else if (arg === "--brain-key" && argv[i + 1]) {
      opts.brainKey = argv[++i];
    } else if (arg === "--brain-model" && argv[i + 1]) {
      opts.brainModel = argv[++i];
    } else if (arg === "--brain-format" && argv[i + 1]) {
      opts.brainFormat = argv[++i];
    } else if (arg === "--brain-allow-exec") {
      opts.brainAllowExec = true;
    } else if (arg === "--artcraft-bridge" && argv[i + 1]) {
      opts.artcraftBridge = argv[++i];
    } else if (arg === "--craft-mcp-bin" && argv[i + 1]) {
      opts.craftAiMcpBin = argv[++i];
    } else if (arg === "--max-extract-mb" && argv[i + 1]) {
      process.env.GAMECRAFT_MAX_EXTRACT_MB = String(Number(argv[++i]) || "");
    } else if (arg === "--tools-dir" && argv[i + 1]) {
      opts.toolsDir = path.resolve(argv[++i]);
    } else if (arg === "--blender-bin" && argv[i + 1]) {
      opts.blenderBin = argv[++i];
    } else if (arg === "--aseprite-bin" && argv[i + 1]) {
      opts.asepriteBin = argv[++i];
    } else if (arg === "--pixelcraft-bin" && argv[i + 1]) {
      opts.pixelcraftBin = argv[++i];
    } else if (arg === "--craft-anything-bin" && argv[i + 1]) {
      opts.craftAnythingBin = argv[++i];
    } else if (arg === "--rea-bin" && argv[i + 1]) {
      opts.reaBin = argv[++i];
    } else if (arg === "--rust-anything-bin" && argv[i + 1]) {
      opts.rustAnythingBin = argv[++i];
    } else if (arg === "--pixely-cmd" && argv[i + 1]) {
      opts.pixelyCmd = argv[++i];
    } else if (arg === "--chrome-bin" && argv[i + 1]) {
      opts.chromeBin = argv[++i];
    }
  }
  return opts;
}

function openBrowserUrl(targetUrl) {
  try {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", targetUrl] : [targetUrl];
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // Non-fatal if headless or desktop opener unavailable
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const server = createServer({
  projectsDir: opts.projectsDir ?? undefined,
  assetsDir: opts.assetsDir,
  projectFile: opts.projectFile,
  previewHost: opts.previewHost ?? undefined,
  previewPort: opts.previewPort,
  previewPublicOrigin: opts.previewPublicOrigin ?? undefined,
  apiToken: opts.token,
  builderToken: opts.builderToken ?? undefined,
  gatekeeperToken: opts.gatekeeperToken ?? undefined,
  viewerToken: opts.viewerToken ?? undefined,
  brainUrl: opts.brainUrl ?? undefined,
  brainKey: opts.brainKey ?? undefined,
  brainModel: opts.brainModel ?? undefined,
  brainFormat: opts.brainFormat ?? undefined,
  brainAllowExec: opts.brainAllowExec,
  artcraftBridge: opts.artcraftBridge ?? undefined,
  craftAiMcpBin: opts.craftAiMcpBin ?? undefined,
  toolsDir: opts.toolsDir ?? undefined,
  blenderBin: opts.blenderBin ?? undefined,
  asepriteBin: opts.asepriteBin ?? undefined,
  pixelcraftBin: opts.pixelcraftBin ?? undefined,
  craftAnythingBin: opts.craftAnythingBin ?? undefined,
  reaBin: opts.reaBin ?? undefined,
  rustAnythingBin: opts.rustAnythingBin ?? undefined,
  pixelyCmd: opts.pixelyCmd ?? undefined,
  chromeBin: opts.chromeBin
});

server.listen(opts.port, opts.host, () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;
  const displayHost = opts.host === "0.0.0.0" || opts.host === "::" ? "127.0.0.1" : opts.host;
  const signInUrl = `http://${displayHost}:${port}/auth/bootstrap?code=${server.bootstrapCode}`;
  console.log("");
  console.log("  GameCraft Studio v0.2.2-preview.1 is ready!");
  console.log(`  -> Open this one-time sign-in link: ${signInUrl}`);
  console.log(`     (Studio shell: http://${opts.host}:${port})`);
  if (server.previewOrigin) {
    console.log(`  Isolated preview origin: ${server.previewOrigin}`);
  }
  console.log(`  Agent API token (admin): ${server.apiToken}`);
  console.log(`  Role tokens -> builder: ${server.roleTokens.builder} | gatekeeper: ${server.roleTokens.gatekeeper} | viewer: ${server.roleTokens.viewer}`);
  console.log("");
  if (opts.open) {
    openBrowserUrl(signInUrl);
  }
});

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
