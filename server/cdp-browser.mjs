/**
 * Zero-dependency Real Headless Browser QA Runner over Raw Chrome DevTools Protocol (CDP).
 * Uses Node 22 built-in fetch + WebSocket (no Playwright/Puppeteer npm packages required).
 *
 * Launches an isolated, credential-free ephemeral HTTP snapshot server for webDir and
 * drives local Chrome/Chromium across 360px, 720px, and 1280px viewports to catch:
 *  - Horizontal overflow (scrollWidth > innerWidth, e.g. 5,000px wide elements)
 *  - Uncaught JS exceptions (Runtime.exceptionThrown)
 *  - Console errors (console.error / Log.entryAdded error)
 *  - Failed local network requests (HTTP >= 400 / loadingFailed)
 *  - Broken <img> elements
 *
 * Fail-closed: returns { available: false, verdict: "NOT_RUN" } when no browser binary exists.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { closeServer, connectToPage, launchChrome, removeProfile, stopChrome } from "./cdp-transport.mjs";
export { waitForPageTarget } from "./cdp-transport.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg"
};

export function detectBrowserBin(explicit = undefined) {
  if (explicit === false) return null;
  const candidate = typeof explicit === "string" && explicit.trim()
    ? explicit.trim()
    : (process.env.GAMECRAFT_CHROME_BIN || "").trim();
  if (candidate) {
    return fs.existsSync(candidate) ? candidate : null;
  }

  const fixedPaths = process.platform === "darwin"
    ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
      ]
    : process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/snap/bin/chromium"
        ];

  for (const p of fixedPaths) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      // ignore
    }
  }

  // Scan PATH
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const names = process.platform === "win32"
    ? ["chrome.exe", "chromium.exe", "msedge.exe"]
    : ["google-chrome", "chromium", "chromium-browser"];
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {
        // ignore
      }
    }
  }

  return null;
}

function startStaticSnapshotServer(rootDir) {
  const base = path.resolve(rootDir);
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
        if (!rel || rel.endsWith("/")) rel += "index.html";
        const resolved = path.resolve(base, rel);
        if (resolved !== base && !resolved.startsWith(base + path.sep)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          if (rel === "favicon.ico") {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        const body = fs.readFileSync(resolved);
        res.writeHead(200, {
          "Content-Type": MIME[ext] || "application/octet-stream",
          "Content-Length": body.length,
          "Cache-Control": "no-store"
        });
        res.end(body);
      } catch {
        res.writeHead(500);
        res.end("Error");
      }
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      resolve({
        server: srv,
        url: `http://127.0.0.1:${addr.port}/`,
        close: () => new Promise((r) => srv.close(() => r()))
      });
    });
  });
}

export async function runBrowserResponsiveAudit({
  webDir,
  entryPath = "index.html",
  chromeBin = undefined,
  viewports = [
    { name: "phone-360", width: 360, height: 640, mobile: true },
    { name: "fold-720", width: 720, height: 800, mobile: false },
    { name: "desktop-1280", width: 1280, height: 800, mobile: false }
  ],
  timeoutMs = 18000
} = {}) {
  const bin = detectBrowserBin(chromeBin);
  if (!bin) {
    return {
      available: false,
      verdict: "NOT_RUN",
      passed: false,
      browser: null,
      findings: ["Headless Chromium/Chrome binary not found; responsive browser QA cannot be verified."],
      viewports: [],
      consoleErrors: [],
      pageErrors: [],
      failedRequests: []
    };
  }

  const cleanEntry = String(entryPath || "index.html").replace(/^\/+/, "");
  const fullEntry = path.resolve(webDir, cleanEntry);
  if (!fs.existsSync(fullEntry)) {
    return {
      available: true,
      verdict: "FAIL",
      passed: false,
      browser: bin,
      findings: [`Web entry file not found: ${cleanEntry}`],
      viewports: [],
      consoleErrors: [],
      pageErrors: [],
      failedRequests: []
    };
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-cdp-"));
  let snapshotSrv = null;
  let chromeProc = null;
  let cdp = null;

  try {
    snapshotSrv = await startStaticSnapshotServer(webDir);
    const targetUrl = `${snapshotSrv.url}${cleanEntry}`;

    const launched = await launchChrome(bin, { profileDir, timeoutMs: Math.min(20000, Math.max(timeoutMs, 15000)) });
    chromeProc = launched.proc;
    cdp = await connectToPage(launched.debugPort);

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];

    cdp.on("Runtime.exceptionThrown", (params) => {
      const desc = params?.exceptionDetails?.exception?.description
        || params?.exceptionDetails?.text
        || "Uncaught page exception";
      pageErrors.push(String(desc).slice(0, 300));
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      if (params?.type === "error") {
        const msg = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ").trim();
        consoleErrors.push(msg.slice(0, 300) || "console.error");
      }
    });
    cdp.on("Log.entryAdded", (params) => {
      if (params?.entry?.level === "error") {
        consoleErrors.push(String(params.entry.text || "browser log error").slice(0, 300));
      }
    });
    cdp.on("Network.responseReceived", (params) => {
      const st = Number(params?.response?.status || 0);
      const url = String(params?.response?.url || "");
      if (st >= 400 && !url.endsWith("/favicon.ico")) {
        failedRequests.push(`HTTP ${st}: ${url}`);
      }
    });
    cdp.on("Network.loadingFailed", (params) => {
      if (!params?.canceled) {
        failedRequests.push(`Load failed: ${params?.errorText || "unknown"}`);
      }
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");

    const viewportResults = [];
    const findings = [];

    for (const vp of viewports) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: Boolean(vp.mobile)
      });

      const sep = targetUrl.includes("?") ? "&" : "?";
      await cdp.navigate(`${targetUrl}${sep}gc_vp=${encodeURIComponent(vp.name)}`);

      // Read the laid-out page after fonts, images, and two animation frames are ready.
      const evalRes = await cdp.send("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const docEl = document.documentElement;
            const body = document.body;
            const innerWidth = window.innerWidth;
            const scrollWidth = Math.max(docEl ? docEl.scrollWidth : 0, body ? body.scrollWidth : 0);
            const brokenImages = Array.from(document.querySelectorAll('img')).filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute('src') || 'img');
            let maxElementRight = 0;
            for (const el of document.querySelectorAll('*')) {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0 && rect.right > maxElementRight) {
                maxElementRight = Math.round(rect.right);
              }
            }
            const overflowPx = Math.max(0, Math.max(scrollWidth, maxElementRight) - innerWidth);
            resolve({
              innerWidth,
              scrollWidth,
              maxElementRight,
              overflowPx,
              brokenImages,
              textLen: (body?.innerText || '').trim().length
            });
          }));
        })`
      });

      const metrics = evalRes?.result?.value || {
        innerWidth: vp.width,
        scrollWidth: 0,
        maxElementRight: 0,
        overflowPx: 0,
        brokenImages: [],
        textLen: 0
      };

      const vpOk = metrics.overflowPx <= 1 && metrics.brokenImages.length === 0;
      viewportResults.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        ...metrics,
        passed: vpOk
      });

      if (metrics.overflowPx > 1) {
        findings.push(`Horizontal overflow at ${vp.name} (${vp.width}px): scrollWidth=${metrics.scrollWidth}px, maxRight=${metrics.maxElementRight}px (+${metrics.overflowPx}px overflow).`);
      }
      if (metrics.brokenImages.length > 0) {
        findings.push(`Broken image(s) at ${vp.name}: ${metrics.brokenImages.join(", ")}`);
      }
    }

    if (pageErrors.length > 0) {
      findings.push(`Uncaught page error(s): ${pageErrors[0]}`);
    }
    if (consoleErrors.length > 0) {
      findings.push(`Console error(s): ${consoleErrors[0]}`);
    }
    if (failedRequests.length > 0) {
      findings.push(`Failed network request(s): ${failedRequests[0]}`);
    }

    const passed = findings.length === 0;
    return {
      available: true,
      verdict: passed ? "PASS" : "FAIL",
      passed,
      browser: bin,
      findings,
      viewports: viewportResults,
      consoleErrors,
      pageErrors,
      failedRequests
    };
  } catch (err) {
    return {
      available: true,
      verdict: "FAIL",
      passed: false,
      browser: bin,
      findings: [`Browser responsive QA failed: ${err.message}`],
      viewports: [],
      consoleErrors: [],
      pageErrors: [],
      failedRequests: []
    };
  } finally {
    try { await cdp?.close(); } catch { /* Best-effort browser cleanup. */ }
    await stopChrome(chromeProc);
    try { await closeServer(snapshotSrv?.server); } catch { /* Best-effort port cleanup. */ }
    removeProfile(profileDir);
  }
}
