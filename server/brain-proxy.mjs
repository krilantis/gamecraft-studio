import crypto from "node:crypto";
import { CommandError } from "./command-registry.mjs";

function coerceXmlParamValue(raw) {
  const s = String(raw ?? "").trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  }
  return s;
}

export function parseMiniCpmXmlToolCalls(rawText) {
  const text = String(rawText || "");
  if (!text.includes("<function")) return [];
  // Strip any stray <think>...</think> reasoning wrapper first
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const calls = [];
  // Match complete <function name="...">...</function> OR stop-token-truncated <function name="...">...
  const fnRe = /<function\s+name=["']([a-zA-Z0-9_.-]+)["']\s*>([\s\S]*?)(?:<\/function>|$)/gi;
  let m;
  let idx = 0;
  while ((m = fnRe.exec(cleaned)) !== null) {
    const name = m[1].trim();
    const body = m[2] || "";
    const args = {};
    const paramRe = /<param\s+name=["']([a-zA-Z0-9_.-]+)["']\s*>([\s\S]*?)<\/param>/gi;
    let pm;
    while ((pm = paramRe.exec(body)) !== null) {
      args[pm[1].trim()] = coerceXmlParamValue(pm[2]);
    }
    calls.push({ id: `minicpm_${++idx}_${name}`, name, args });
    // MiniCPM5 runtime contract: treat the FIRST completed <function> block as the action boundary
    break;
  }
  return calls;
}

export class BrainProxy {
  constructor({
    brainUrl = "",
    brainKey = "",
    brainModel = "gpt-4o-mini",
    brainFormat = "",
    brainAllowExec = false,
    getBaseUrl,
    apiToken,
    builderToken = null,
    session
  } = {}) {
    this.brainUrl = String(brainUrl || "").trim();
    this.brainKey = String(brainKey || "").trim();
    this.brainModel = String(brainModel || "gpt-4o-mini").trim();
    this.brainFormat = String(brainFormat || "").trim().toLowerCase();
    this.allowExec = Boolean(brainAllowExec);
    this.getBaseUrl = getBaseUrl;
    // Server-enforced RBAC: Brain authenticates with builder role token by default.
    // Only uses admin token when operator explicitly sets --brain-allow-exec.
    this.apiToken = this.allowExec ? apiToken : (builderToken || apiToken);
    this.role = this.allowExec ? "admin" : "builder";
    this.session = session;
    this.activeRun = null;
    this.history = [];
  }

  resolveFormat() {
    if (this.brainFormat === "anthropic" || this.brainFormat === "openai" || this.brainFormat === "minicpm5") {
      return this.brainFormat;
    }
    if (/minicpm5/i.test(this.brainModel)) {
      return "minicpm5";
    }
    if (this.brainUrl.includes("/messages")) {
      return "anthropic";
    }
    return "openai";
  }

  getStatus() {
    return {
      configured: Boolean(this.brainUrl),
      hasKey: Boolean(this.brainKey),
      model: this.brainModel,
      format: this.resolveFormat(),
      role: this.role,
      allowExec: this.allowExec,
      running: Boolean(this.activeRun),
      runId: this.activeRun ? this.activeRun.id : null,
      historyLength: this.history.length,
      undoDepth: this.session?.undoStack?.length || 0,
      hasDesignMd: Boolean(this.session?.designMd)
    };
  }

  clearHistory() {
    this.history = [];
    this.session.broadcast("brain_cleared", { historyLength: 0 });
    return { cleared: true, historyLength: 0 };
  }

  stop(runId = null) {
    if (!this.activeRun) {
      return { stopped: false, runId: null };
    }
    if (runId && this.activeRun.id !== runId) {
      return { stopped: false, runId: this.activeRun.id };
    }
    this.activeRun.stopped = true;
    this.activeRun.abortController.abort();
    this.session.broadcast("brain_stopped", { runId: this.activeRun.id });
    return { stopped: true, runId: this.activeRun.id };
  }

  async #agentFetch(pathname, { method = "GET", body = null, signal } = {}) {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new CommandError(500, "Server base URL unavailable for Agent API loopback");
    }
    const headers = {
      Authorization: `Bearer ${this.apiToken}`
    };
    if (body !== null) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    return { status: res.status, data };
  }

  #buildSystemPrompt(format = "openai") {
    let sys = "You are GameCraft Brain operating with the builder role inside GameCraft Studio. Inspect and modify artifacts ONLY via the provided Agent Control API tools. You cannot assign QA verdicts — submit ready_for_qa and let the independent gatekeeper verify. Keep responses concise.";
    if (format === "minicpm5") {
      sys += '\nEmit exactly one tool call per turn using XML format: <function name="tool_name"><param name="key">value</param></function>. Stop immediately after </function>.';
    }
    const design = this.session?.designMd?.trim();
    if (design) {
      sys += `\n\nFollow this project DESIGN.md visual style guide:\n${design}`;
    }
    return sys;
  }

  async #callProvider({ format, systemPrompt, messages, actions, signal }) {
    const headers = { "Content-Type": "application/json" };
    let body;

    if (format === "anthropic") {
      if (this.brainKey) {
        headers["x-api-key"] = this.brainKey;
      }
      headers["anthropic-version"] = "2023-06-01";
      const tools = actions.map((a) => ({
        name: a.name,
        description: a.description || "",
        input_schema: a.inputSchema || { type: "object", properties: {} }
      }));
      body = {
        model: this.brainModel,
        max_tokens: 2048,
        system: systemPrompt,
        messages,
        tools
      };
    } else {
      if (this.brainKey) {
        headers.Authorization = `Bearer ${this.brainKey}`;
      }
      const tools = actions.map((a) => ({
        type: "function",
        function: {
          name: a.name,
          description: a.description || "",
          parameters: a.inputSchema || { type: "object", properties: {} }
        }
      }));
      body = {
        model: this.brainModel,
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        tools,
        tool_choice: "auto"
      };
      if (format === "minicpm5") {
        // MiniCPM5-1B v2/v3 contract: disable thinking for tool calling + stop immediately at </function>
        body.temperature = 0;
        body.stop = ["</function>"];
        body.chat_template_kwargs = { enable_thinking: false };
      }
    }

    const llmRes = await fetch(this.brainUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!llmRes.ok) {
      const errText = await llmRes.text().catch(() => "");
      throw new CommandError(502, `Brain provider returned HTTP ${llmRes.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`);
    }

    const llmData = await llmRes.json();

    if (format === "anthropic") {
      const blocks = Array.isArray(llmData?.content) ? llmData.content : [];
      const textParts = blocks.filter((b) => b?.type === "text" && b.text).map((b) => b.text);
      const toolCalls = blocks
        .filter((b) => b?.type === "tool_use")
        .map((b) => ({
          id: b.id || b.name,
          name: b.name,
          args: b.input && typeof b.input === "object" ? b.input : {}
        }));
      return {
        text: textParts.join("\n").trim(),
        toolCalls,
        rawAssistantMessage: { role: "assistant", content: blocks }
      };
    }

    const msg = llmData?.choices?.[0]?.message || llmData?.message || llmData;
    const rawToolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
    let toolCalls = rawToolCalls.map((tc) => {
      const name = tc?.function?.name || tc?.name || "";
      let args = {};
      const rawArgs = tc?.function?.arguments ?? tc?.arguments;
      if (typeof rawArgs === "string") {
        try {
          args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
        } catch {
          args = {};
        }
      } else if (rawArgs && typeof rawArgs === "object") {
        args = rawArgs;
      }
      return { id: tc.id || name, name, args };
    });

    const rawText = typeof msg?.content === "string" ? msg.content : "";
    if (toolCalls.length === 0 && rawText.includes("<function")) {
      toolCalls = parseMiniCpmXmlToolCalls(rawText);
    }

    return {
      text: rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim(),
      toolCalls,
      rawAssistantMessage: {
        role: "assistant",
        content: msg?.content || null,
        ...(rawToolCalls.length > 0 ? { tool_calls: rawToolCalls } : {})
      }
    };
  }

  #recordHistory(prompt, reply) {
    this.history.push({ role: "user", content: prompt });
    if (reply) {
      this.history.push({ role: "assistant", content: reply });
    }
    if (this.history.length > 24) {
      this.history.splice(0, this.history.length - 24);
    }
  }

  async run({ prompt, maxSteps = 8 } = {}) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) {
      throw new CommandError(400, "Provide a prompt for the brain");
    }
    if (!this.brainUrl) {
      throw new CommandError(400, "Brain endpoint is not configured on the server (set GAMECRAFT_BRAIN_URL or --brain-url)");
    }
    if (this.activeRun) {
      throw new CommandError(409, "Brain is already running; stop the current run first");
    }

    const limit = Math.max(1, Math.min(20, Math.floor(Number(maxSteps) || 8)));
    const runId = `brain_${crypto.randomBytes(6).toString("hex")}`;
    const abortController = new AbortController();
    const runState = { id: runId, stopped: false, abortController };
    this.activeRun = runState;

    const steps = [];
    let lastContent = "";

    // Snapshot before brain edits so user can Undo the whole run in one click
    if (typeof this.session?.pushUndo === "function") {
      this.session.pushUndo(`brain:${cleanPrompt.slice(0, 32)}`);
    }

    try {
      this.session.broadcast("brain_start", { runId, prompt: cleanPrompt });

      // Discover actions exclusively via GET /api/agent/actions
      const { status: actionsStatus, data: actionsData } = await this.#agentFetch("/api/agent/actions", {
        method: "GET",
        signal: abortController.signal
      });
      if (actionsStatus !== 200 || !actionsData?.ok || !Array.isArray(actionsData.actions)) {
        throw new CommandError(502, "Failed to read Agent Control API actions list");
      }

      const format = this.resolveFormat();
      const systemPrompt = this.#buildSystemPrompt(format);
      const messages = [
        ...this.history.map((m) => ({ role: m.role, content: m.content })),
        { role: "user", content: cleanPrompt }
      ];

      for (let turn = 0; turn < limit; turn++) {
        if (runState.stopped) break;

        const reply = await this.#callProvider({
          format,
          systemPrompt,
          messages,
          actions: actionsData.actions,
          signal: abortController.signal
        });

        if (reply.text) {
          lastContent = reply.text;
        }

        if (reply.toolCalls.length === 0) {
          this.#recordHistory(cleanPrompt, lastContent);
          this.session.broadcast("brain_done", { runId, reply: lastContent, steps });
          return { runId, stopped: false, reply: lastContent, steps };
        }

        messages.push(reply.rawAssistantMessage);

        const anthropicToolResults = [];
        const hasNativeOpenAiToolCalls = Array.isArray(reply.rawAssistantMessage?.tool_calls) && reply.rawAssistantMessage.tool_calls.length > 0;
        for (const tc of reply.toolCalls) {
          if (runState.stopped) break;
          // Act exclusively via POST /api/agent/actions/:name
          const { status: actStatus, data: actData } = await this.#agentFetch(
            `/api/agent/actions/${encodeURIComponent(tc.name)}`,
            {
              method: "POST",
              body: tc.args,
              signal: abortController.signal
            }
          );

          const stepRecord = {
            action: tc.name,
            status: actStatus,
            ok: Boolean(actData?.ok),
            result: actData?.result ?? null,
            error: actData?.error ?? null
          };
          steps.push(stepRecord);
          this.session.broadcast("brain_step", { runId, ...stepRecord });

          if (format === "anthropic") {
            anthropicToolResults.push({
              type: "tool_result",
              tool_use_id: tc.id,
              content: JSON.stringify(actData)
            });
          } else if (format === "minicpm5" && !hasNativeOpenAiToolCalls) {
            messages.push({
              role: "user",
              content: `<tool_response name="${tc.name}">${JSON.stringify(actData)}</tool_response>`
            });
          } else {
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              name: tc.name,
              content: JSON.stringify(actData)
            });
          }
        }

        if (format === "anthropic" && anthropicToolResults.length > 0) {
          messages.push({ role: "user", content: anthropicToolResults });
        }
      }

      if (runState.stopped) {
        return { runId, stopped: true, reply: "Stopped by user.", steps };
      }

      this.#recordHistory(cleanPrompt, lastContent);
      this.session.broadcast("brain_done", { runId, reply: lastContent, steps });
      return { runId, stopped: false, reply: lastContent, steps };
    } catch (err) {
      if (runState.stopped || err?.name === "AbortError") {
        return { runId, stopped: true, reply: "Stopped by user.", steps };
      }
      this.session.broadcast("brain_error", { runId, error: err.message || "Brain run failed" });
      throw err;
    } finally {
      if (this.activeRun && this.activeRun.id === runId) {
        this.activeRun = null;
      }
    }
  }
}
