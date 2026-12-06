import fs from "node:fs";
import { spawn } from "node:child_process";

export async function fetchCdp(url, { method = "GET", timeoutMs = 2000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { method, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForPageTarget(debugPort, { url = "about:blank", timeoutMs = 10000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const wanted = String(url || "about:blank");
  while (Date.now() < deadline) {
    try {
      const res = await fetchCdp(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t?.type === "page" && t.webSocketDebuggerUrl && String(t.url || "").startsWith(wanted));
        if (page) return page;
      }
      const created = await fetchCdp(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(wanted)}`, { method: "PUT" });
      if (created.ok) {
        const page = await created.json();
        if (page?.type === "page" && page.webSocketDebuggerUrl) return page;
      }
    } catch { /* DevTools is still starting. */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`No CDP page target matching ${wanted} within ${timeoutMs}ms`);
}

export class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect(timeoutMs = 10000) {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timed out")), timeoutMs);
      this.ws.addEventListener("open", () => { clearTimeout(timer); resolve(); });
      this.ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP WebSocket connection failed")); });
    });
    this.ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data || "")); } catch { return; }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result || {});
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) {
          try { fn(msg.params || {}); } catch { /* Event observers do not break transport. */ }
        }
      }
    });
    this.ws.addEventListener("close", () => {
      for (const [id, { reject, timer }] of this.pending) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error("CDP connection closed"));
      }
      this.pending.clear();
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  once(method, fn) {
    const wrapper = (params) => {
      this.listeners.get(method)?.delete(wrapper);
      fn(params);
    };
    this.on(method, wrapper);
    return () => this.listeners.get(method)?.delete(wrapper);
  }

  send(method, params = {}, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("CDP WebSocket not open"));
        return;
      }
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const cancel = this.once(method, (params) => { clearTimeout(timer); resolve(params); });
      const timer = setTimeout(() => {
        cancel();
        reject(new Error(`Timed out waiting for CDP event: ${method}`));
      }, timeoutMs);
    });
  }

  async waitForFunction(expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const { result } = await this.send("Runtime.evaluate", {
          expression: `Boolean((${expression}))`,
          returnByValue: true
        }, Math.min(10000, timeoutMs));
        if (result?.value === true) return;
      } catch (err) {
        if (!/context|navigation|target|socket|closed/i.test(err.message)) throw err;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for browser condition: ${expression}`);
  }

  async navigate(url, { timeoutMs = 20000, readyExpression = "document.readyState === 'complete' && document.fonts.status === 'loaded' && Array.from(document.images).every((img) => img.complete)" } = {}) {
    const loaded = this.waitForEvent("Page.loadEventFired", timeoutMs);
    const result = await this.send("Page.navigate", { url }, Math.min(timeoutMs, 10000));
    if (result.errorText) throw new Error(`CDP navigation failed: ${result.errorText}`);
    await loaded;
    await this.waitForFunction(readyExpression, timeoutMs);
  }

  async close() {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      ws.addEventListener("close", () => { clearTimeout(timer); resolve(); }, { once: true });
      try { ws.close(); } catch { clearTimeout(timer); resolve(); }
    });
  }
}

export async function connectToPage(debugPort, { timeoutMs = 20000, attachAttempts = 5 } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attachAttempts; attempt++) {
    let cdp;
    try {
      const page = await waitForPageTarget(debugPort, { timeoutMs: Math.ceil(timeoutMs / attachAttempts) });
      cdp = new CdpSession(page.webSocketDebuggerUrl);
      await cdp.connect(Math.min(timeoutMs, 10000));
      return cdp;
    } catch (err) {
      lastError = err;
      await cdp?.close();
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`Unable to attach to CDP page after ${attachAttempts} attempts: ${lastError?.message || "unknown error"}`);
}

export async function launchChrome(bin, { profileDir, timeoutMs = 20000 } = {}) {
  const proc = spawn(bin, [
    "--headless=new", "--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu",
    "--disable-dev-shm-usage", "--disable-extensions", "--disable-component-extensions-with-background-pages",
    "--disable-background-networking", "--no-first-run", "--mute-audio",
    `--user-data-dir=${profileDir}`, "--remote-debugging-port=0", "about:blank"
  ], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: {
      HOME: profileDir,
      PATH: process.env.PATH || "/usr/bin:/bin",
      LANG: "C.UTF-8",
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
      ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {})
    }
  });
  try {
    const debugPort = await new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools: ${stderr.slice(-300)}`)), timeoutMs);
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk) => {
        stderr += chunk;
        const match = /DevTools listening on ws:\/\/(?:127\.0\.0\.1|\[::1\]):(\d+)\//.exec(stderr);
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
      proc.once("error", (err) => { clearTimeout(timer); reject(err); });
      proc.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}): ${stderr.slice(-300)}`)); });
    });
    return { proc, debugPort };
  } catch (err) {
    await stopChrome(proc);
    throw err;
  }
}

export async function stopChrome(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((r) => proc.once("exit", r));
  try {
    if (process.platform !== "win32") process.kill(-proc.pid, "SIGKILL");
    else proc.kill("SIGKILL");
  } catch {
    try { proc.kill("SIGKILL"); } catch { /* Process already exited. */ }
  }
  await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
}

export async function closeServer(server) {
  if (!server?.listening) return;
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeIdleConnections?.();
  server.closeAllConnections?.();
  await Promise.race([closed, new Promise((r) => setTimeout(r, 2000))]);
}

export function removeProfile(profileDir) {
  try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* Best-effort profile cleanup. */ }
}
