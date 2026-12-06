/**
 * pi-gatule v0.2.1 — Gatule Verification Helmet & Harness for Pi (@earendil-works/pi-coding-agent, tested on 1.7.0)
 *
 * Puts Pi (the maker) inside the Gatule helmet:
 *  1. Maker tools only: gatule_status, gatule_submit_ready, gatule_verify. The maker can NOT run gates
 *     (gatule_run is checker-side: CLI `gatule run` on the checker seat, or MCP `gatule mcp --checker`).
 *  2. `tool_call` (Pi's real pre-execution hook) blocks, before they run:
 *       - `rust-anything setup|enable|disable|install|uninstall|go|mcp`
 *       - any bash invocation of `gatule run|keygen|pin` (checker-only commands)
 *       - any tool input that touches the checker dir (keys, ledger, pin) or edits gatule.json (rulebook)
 *  3. `tool_result` flips the footer pill to STALE after write/edit/bash.
 *  4. `agent_before_settle` (Pi's real final boundary) refuses to let the agent settle while any required gate
 *     is not PASS: it injects the findings and requests a continuation (bounded by maxContinuations to avoid
 *     endless loops); when the bound is reached the session ends BLOCKED, an entry is recorded, and
 *     `agent_settled` sets a non-zero process exit code (3) so `pi -p` cannot report success.
 *
 * Honest limit: the helmet blocks the maker's tools, but a determined bash payload could still be obfuscated.
 * Real custody needs the checker dir owned by a different OS user (or a separate machine/seat).
 */
import fs from "node:fs";
import path from "node:path";
import {
  GATULE_VERSION,
  initGatuleConfig,
  generateSigningKeys,
  loadLedger,
  submitReadyForQa,
  runGates,
  verifyGates,
  repairsPathFor,
  checkerDirFor
} from "../lib/engine.mjs";

const MUTATING_TOOLS = new Set([
  "write",
  "edit",
  "multi_edit",
  "patch",
  "apply_patch",
  "bash",
  "shell",
  "delete",
  "rm"
]);

const RUST_ANYTHING_BLOCKED_RE = /\brust-anything\b[^\n;|&]*\b(setup|enable|disable|install|uninstall|go|mcp)\b/i;
const GATULE_CHECKER_CMD_RE = /\bgatule(?:\.mjs)?["']?\s+(?:[^\n;|&]*\s)?(run|keygen|pin)\b|\bgatule(?:\.mjs)?["']?\s+mcp\b[^\n;|&]*--checker\b/i;
const CHECKER_MARKERS_RE = /\.gatule-checker\b|GATULE_CHECKER_DIR|signing\.key\b/i;
const PATH_TOOLS = new Set(["read", "write", "edit", "multi_edit", "patch", "apply_patch", "grep", "find", "ls", "delete", "rm"]);
const RULEBOOK_WRITERS = new Set(["write", "edit", "multi_edit", "patch", "apply_patch", "delete", "rm"]);

export function formatHelmetPill(verdict, detail = null) {
  switch (verdict) {
    case "PASS": {
      const count = Array.isArray(detail?.gates) ? detail.gates.length : null;
      const signed = detail?.signed_keys_present ? " [Ed25519]" : "";
      return count !== null ? `Gatule: PASS (${count}/${count})${signed}` : `Gatule: PASS${signed}`;
    }
    case "FAIL": {
      const n = Array.isArray(detail?.findings) ? detail.findings.length : 1;
      return `Gatule: FAIL (${n} finding${n === 1 ? "" : "s"})`;
    }
    case "STALE":
      return "Gatule: STALE (files edited — re-verify)";
    case "NOT_RUN":
      return "Gatule: NOT_RUN (gates pending)";
    case "NOT_APPLICABLE":
      return "Gatule: N/A";
    case "NO_CONFIG":
      return "Gatule: NO CONFIG (/gatule-init)";
    default:
      return `Gatule: ${String(verdict || "UNKNOWN")}`;
  }
}

function countRepairPairs(cwd, copts = {}) {
  let rp;
  try { rp = repairsPathFor(cwd, copts); } catch { return 0; }
  if (!fs.existsSync(rp)) return 0;
  try {
    return fs.readFileSync(rp, "utf8").split(/\r?\n/).filter(Boolean).length;
  } catch {
    return 0;
  }
}

// Name fragments that identify this workdir's checker dir in a shell command (full path, its folder
// name, and the checker root's folder name when it is distinctive). Globs like `../checker/*/ledger.json`
// still contain the root name. A determined same-user shell can still obfuscate; see README.
const GENERIC_DIR_NAMES = new Set(["tmp", "var", "home", "workspace", "root", "users", "opt", "srv", "data"]);
function checkerTokens(cdir) {
  const out = [cdir, path.basename(cdir)];
  const rootName = path.basename(path.dirname(cdir));
  if (rootName.length >= 5 && !GENERIC_DIR_NAMES.has(rootName.toLowerCase())) out.push(rootName);
  return out.filter(Boolean);
}

export function createGatuleHelmetController({ cwd = process.cwd(), configPath = null, checkerDir = null, maxContinuations = null } = {}) {
  const copts = { checkerDir: checkerDir || null };
  const envMax = Number(process.env.GATULE_MAX_CONTINUATIONS);
  const state = {
    cwd: path.resolve(cwd),
    configPath,
    checkerDir: checkerDir || null,
    maxContinuations: Number.isFinite(Number(maxContinuations)) && maxContinuations !== null
      ? Math.max(0, Number(maxContinuations))
      : Number.isFinite(envMax) && process.env.GATULE_MAX_CONTINUATIONS ? Math.max(0, envMax) : 2,
    continuations: 0,
    blocked: null,
    dirtySinceRun: false,
    dirtyEvents: [],
    lastVerdict: "NOT_RUN",
    lastVerify: null
  };

  function resolveConfigFile(activeCwd = state.cwd) {
    return state.configPath
      ? path.resolve(activeCwd, state.configPath)
      : path.join(path.resolve(activeCwd), "gatule.json");
  }

  function hasConfig(activeCwd = state.cwd) {
    return fs.existsSync(resolveConfigFile(activeCwd));
  }

  function getStatus(activeCwd = state.cwd) {
    const root = path.resolve(activeCwd);
    const ledger = loadLedger(root, copts);
    const repairsLogged = countRepairPairs(root, copts);
    if (!hasConfig(root)) {
      state.lastVerdict = "NO_CONFIG";
      return {
        ok: true,
        configured: false,
        verdict: "NO_CONFIG",
        pill: formatHelmetPill("NO_CONFIG"),
        dirtySinceRun: state.dirtySinceRun,
        submissions: ledger.submissions,
        repairsLogged,
        gatuleVersion: GATULE_VERSION
      };
    }
    const verify = verifyGates(root, { configPath: state.configPath, ...copts });
    state.lastVerify = verify;
    state.lastVerdict = verify.verdict;
    if (verify.ok) state.dirtySinceRun = false;
    return {
      ok: verify.ok,
      configured: true,
      verdict: verify.verdict,
      pill: formatHelmetPill(verify.verdict, verify),
      dirtySinceRun: state.dirtySinceRun,
      verify,
      submissions: ledger.submissions,
      repairsLogged,
      gatuleVersion: GATULE_VERSION
    };
  }

  function markDirty(toolName, detail = "") {
    state.dirtySinceRun = true;
    state.lastVerdict = "STALE";
    state.dirtyEvents.push({
      tool: String(toolName || "unknown"),
      detail: String(detail || "").slice(0, 200),
      at: new Date().toISOString()
    });
    if (state.dirtyEvents.length > 50) state.dirtyEvents.shift();
    return {
      dirty: true,
      verdict: "STALE",
      pill: formatHelmetPill("STALE")
    };
  }

  function checkerDirSafe(activeCwd = state.cwd) {
    try { return checkerDirFor(activeCwd, copts); } catch { return null; }
  }

  function inspectToolCall(toolName, input = {}, activeCwd = state.cwd) {
    const name = String(toolName || "").toLowerCase();
    const root = path.resolve(activeCwd);
    const cdir = checkerDirSafe(root);
    const blocked = (reason) => ({ block: true, status: 403, reason });
    if (name === "bash" || name === "shell") {
      const cmd = String(input?.command || input?.cmd || input?.script || "");
      if (RUST_ANYTHING_BLOCKED_RE.test(cmd)) {
        return blocked(
          "Gatule sandbox policy blocked `rust-anything setup|enable|disable|install|uninstall|go|mcp` because it rewrites agent configurations. Use read-only subcommands (analyze, gate, diff, report, bench) only."
        );
      }
      if (GATULE_CHECKER_CMD_RE.test(cmd)) {
        return blocked("Gatule: `gatule run|keygen|pin` (and `mcp --checker`) are checker-only. The maker submits ready_for_qa and waits for the independent checker.");
      }
      if (CHECKER_MARKERS_RE.test(cmd) || (cdir && checkerTokens(cdir).some((t) => cmd.includes(t)))) {
        return blocked("Gatule: the checker dir (keys, ledger, rulebook pin) is outside the maker's reach.");
      }
      // Harmless redirections (2>/dev/null, 2>&1) do not count as writes, so reading the rulebook stays allowed.
      const cmdForWrites = cmd.replace(/\d*>>?\s*\/dev\/null/g, "").replace(/\d*>&\d/g, "");
      if (/\bgatule\.json\b/.test(cmd) && /(>|\bsed\b[^\n]*-i|\btee\b|\bmv\b|\bcp\b|\brm\b|\btruncate\b|writeFile)/.test(cmdForWrites)) {
        return blocked("Gatule: the rulebook (gatule.json) is checker-owned; the maker may not modify it.");
      }
      return { block: false };
    }
    if (PATH_TOOLS.has(name)) {
      const raw = input?.path ?? input?.file_path ?? input?.file ?? input?.filePath ?? "";
      const rawStr = String(raw || "");
      if (rawStr) {
        const abs = path.resolve(root, rawStr);
        if (CHECKER_MARKERS_RE.test(rawStr) || (cdir && (abs === cdir || abs.startsWith(cdir + path.sep)))) {
          return blocked("Gatule: the checker dir (keys, ledger, rulebook pin) is outside the maker's reach.");
        }
        const cfg = resolveConfigFile(root);
        if (RULEBOOK_WRITERS.has(name) && abs === cfg) {
          return blocked("Gatule: the rulebook (gatule.json) is checker-owned; the maker may not modify it.");
        }
      }
    }
    return { block: false };
  }

  function submitReady(args = {}, activeCwd = state.cwd) {
    return submitReadyForQa(path.resolve(activeCwd), args);
  }

  async function run({ gateId = null, onMidRunHook = null } = {}, activeCwd = state.cwd) {
    const root = path.resolve(activeCwd);
    const res = await runGates(root, { configPath: state.configPath, gateId, onMidRunHook, ...copts });
    const verify = hasConfig(root) ? verifyGates(root, { configPath: state.configPath, ...copts }) : null;
    state.dirtySinceRun = false;
    state.lastVerify = verify;
    state.lastVerdict = res.verdict;
    return {
      ...res,
      verify,
      pill: formatHelmetPill(res.verdict, verify || { findings: res.receipts.flatMap((r) => r.findings || []) })
    };
  }

  function verify({ requireSignature = false } = {}, activeCwd = state.cwd) {
    const root = path.resolve(activeCwd);
    const res = verifyGates(root, { configPath: state.configPath, requireSignature, ...copts });
    state.lastVerify = res;
    state.lastVerdict = res.verdict;
    if (res.ok) state.dirtySinceRun = false;
    return {
      ...res,
      pill: formatHelmetPill(res.verdict, res)
    };
  }

  function evaluateCompletionGate(activeCwd = state.cwd) {
    const root = path.resolve(activeCwd);
    if (!hasConfig(root)) {
      return {
        block: false,
        configured: false,
        verdict: "NOT_APPLICABLE",
        pill: formatHelmetPill("NO_CONFIG"),
        reason: "No gatule.json in workspace; Gatule helmet passive."
      };
    }
    const res = verifyGates(root, { configPath: state.configPath, ...copts });
    state.lastVerify = res;
    state.lastVerdict = res.verdict;
    if (res.ok) {
      state.dirtySinceRun = false;
      return {
        block: false,
        configured: true,
        verdict: res.verdict,
        verify: res,
        pill: formatHelmetPill(res.verdict, res),
        reason: "All required Gatule gates verified PASS on live disk hashes."
      };
    }
    const findingsText = (res.findings || []).map((f) => `- ${f}`).join("\n");
    const reason = `Gatule helmet blocked sign-off (${res.verdict}). Required gates are not PASS:\n${findingsText}`;
    const repairPrompt = [
      `GATULE VERIFICATION GATE BLOCKED COMPLETION (verdict: ${res.verdict}).`,
      "You cannot declare the task complete until every required gate is freshly verified PASS.",
      "Findings:",
      findingsText || "- Required gates have not passed against the current files on disk.",
      "You (the maker) cannot run gates or issue verdicts. Fix the root cause if there is a finding, call `gatule_submit_ready` with notes, and tell the user the work is SUBMITTED and AWAITING THE INDEPENDENT CHECKER — never that it is done or passed."
    ].join("\n");
    return {
      block: true,
      configured: true,
      verdict: res.verdict,
      verify: res,
      pill: formatHelmetPill(res.verdict, res),
      reason,
      repairPrompt
    };
  }

  return {
    state,
    checkerDirSafe,
    hasConfig,
    getStatus,
    markDirty,
    inspectToolCall,
    submitReady,
    run,
    verify,
    evaluateCompletionGate
  };
}

function updatePiFooter(ctx, pill) {
  if (ctx?.ui && typeof ctx.ui.setStatus === "function") {
    ctx.ui.setStatus("gatule", pill);
  }
}

function notifyPi(ctx, msg, level = "info") {
  if (ctx?.ui && typeof ctx.ui.notify === "function") {
    ctx.ui.notify(msg, level);
  }
}

function formatToolReply(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: payload
  };
}

/**
 * Standard Pi Coding Agent Extension entrypoint.
 * Compatible with `@earendil-works/pi-coding-agent` (`export default function (pi)`).
 */
export default function piGatuleExtension(pi, options = {}) {
  const controller = createGatuleHelmetController({
    cwd: options.cwd || pi?.cwd || process.cwd(),
    configPath: options.configPath || null,
    checkerDir: options.checkerDir || null,
    maxContinuations: options.maxContinuations ?? null
  });
  // gatule_run is checker-side. Only a human-operated checker session may opt in explicitly.
  const allowMakerRun = options.allowMakerRun === true;

  const activeCwdOf = (ctx) => ctx?.cwd || controller.state.cwd;

  if (typeof pi?.registerTool === "function") {
    pi.registerTool({
      name: "gatule_status",
      label: "Gatule Status",
      description: "Check live Gatule gate verdicts (PASS/FAIL/STALE/NOT_RUN/NOT_APPLICABLE) from the independent checker's ledger.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const st = controller.getStatus(activeCwdOf(ctx));
        updatePiFooter(ctx, st.pill);
        return formatToolReply(st);
      }
    });

    pi.registerTool({
      name: "gatule_submit_ready",
      label: "Gatule Submit Ready",
      description: "Maker handoff ONLY: submit a gate as ready_for_qa with notes. The maker can NEVER assign PASS or FAIL; an independent checker runs the gates.",
      parameters: {
        type: "object",
        properties: {
          gate: { type: "string", description: "Gate id from gatule.json" },
          notes: { type: "string", description: "Summary of changes ready for verification" },
          artifactRef: { type: "string", description: "Optional artifact file path" }
        },
        required: ["gate"],
        additionalProperties: false
      },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const res = controller.submitReady(
          {
            gate: params?.gate,
            notes: params?.notes || "",
            artifactRef: params?.artifactRef || "",
            status: params?.status || "ready_for_qa",
            verdict: params?.verdict ?? null
          },
          activeCwdOf(ctx)
        );
        return formatToolReply(res);
      }
    });

    pi.registerTool({
      name: "gatule_verify",
      label: "Gatule Verify Receipts",
      description: "Read-only: re-hash watched files and validate the checker's signed receipts. Detects post-pass edits as STALE.",
      parameters: {
        type: "object",
        properties: { requireSignature: { type: "boolean", description: "Fail if no checker signing key is pinned" } },
        additionalProperties: false
      },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const res = controller.verify({ requireSignature: Boolean(params?.requireSignature) }, activeCwdOf(ctx));
        updatePiFooter(ctx, res.pill);
        return formatToolReply(res);
      }
    });

    if (allowMakerRun) {
      pi.registerTool({
        name: "gatule_run",
        label: "Gatule Run Gates (checker session only)",
        description: "Checker-only: run gates N times with TOCTOU hashing and signed receipts.",
        parameters: {
          type: "object",
          properties: { gateId: { type: "string", description: "Optional single gate id" } },
          additionalProperties: false
        },
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
          const res = await controller.run({ gateId: params?.gateId || null }, activeCwdOf(ctx));
          updatePiFooter(ctx, res.pill);
          return formatToolReply(res);
        }
      });
    }
  }

  // Slash commands are typed by the human operator (not callable by the model).
  if (typeof pi?.registerCommand === "function") {
    pi.registerCommand("gatule", {
      description: "Show live Gatule helmet verification status",
      async handler(_args, ctx) {
        const st = controller.getStatus(activeCwdOf(ctx));
        updatePiFooter(ctx, st.pill);
        notifyPi(ctx, st.pill, st.ok ? "info" : "warning");
        return st;
      }
    });

    pi.registerCommand("gatule-init", {
      description: "Initialize a starter gatule.json in the current workspace",
      async handler(_args, ctx) {
        const res = initGatuleConfig(activeCwdOf(ctx));
        const st = controller.getStatus(activeCwdOf(ctx));
        updatePiFooter(ctx, st.pill);
        notifyPi(ctx, res.created ? `Created ${res.path}` : `gatule.json already exists at ${res.path}`, "info");
        return res;
      }
    });

    pi.registerCommand("gatule-verify", {
      description: "Verify Gatule receipts against live files on disk",
      async handler(_args, ctx) {
        const res = controller.verify({}, activeCwdOf(ctx));
        updatePiFooter(ctx, res.pill);
        notifyPi(ctx, res.pill, res.ok ? "info" : "warning");
        return res;
      }
    });

    pi.registerCommand("gatule-where", {
      description: "Show where the checker dir lives (keys/ledger/pin are checker-side)",
      async handler(_args, ctx) {
        const dir = controller.checkerDirSafe(activeCwdOf(ctx));
        notifyPi(ctx, `Gatule checker dir: ${dir}. Run \`gatule keygen/pin/run\` there as the checker, not from this maker session.`, "info");
        return { checkerDir: dir };
      }
    });
  }

  if (typeof pi?.on === "function") {
    pi.on("session_start", async (_event, ctx) => {
      controller.state.continuations = 0;
      controller.state.blocked = null;
      const st = controller.getStatus(activeCwdOf(ctx));
      updatePiFooter(ctx, st.pill);
      return undefined;
    });

    // Pi 1.7 pre-execution hook: return { block: true, reason } to stop the call before it runs.
    pi.on("tool_call", async (event, ctx) => {
      const toolName = event?.toolName || "";
      const input = event?.input || {};
      const verdict = controller.inspectToolCall(toolName, input, activeCwdOf(ctx));
      if (verdict.block) {
        notifyPi(ctx, verdict.reason, "error");
        return { block: true, reason: verdict.reason };
      }
      return undefined;
    });

    // Pi 1.7 post-execution hook: event.toolName, event.input, event.isError ...
    pi.on("tool_result", async (event, ctx) => {
      const toolName = String(event?.toolName || "").toLowerCase();
      if (toolName.startsWith("gatule_")) return undefined;
      if (MUTATING_TOOLS.has(toolName)) {
        const dirty = controller.markDirty(toolName, event?.input?.path || event?.input?.file_path || event?.input?.command || "");
        updatePiFooter(ctx, dirty.pill);
      }
      return undefined; // never patch the tool result
    });

    // Pi 1.7 final actionable boundary: refuse to settle while a required gate is not PASS.
    pi.on("agent_before_settle", async (event, ctx) => {
      const gate = controller.evaluateCompletionGate(activeCwdOf(ctx));
      updatePiFooter(ctx, gate.pill);
      if (!gate.block) {
        controller.state.continuations = 0;
        controller.state.blocked = null;
        return undefined;
      }
      const prior = Array.isArray(event?.entries) ? event.entries : [];
      if (controller.state.continuations < controller.state.maxContinuations) {
        controller.state.continuations += 1;
        notifyPi(ctx, gate.reason, "warning");
        return {
          entries: [
            ...prior,
            {
              type: "custom_message",
              customType: "gatule-blocked",
              content: `${gate.repairPrompt}\n(Gatule continuation ${controller.state.continuations}/${controller.state.maxContinuations})`,
              display: true
            }
          ],
          continue: true
        };
      }
      controller.state.blocked = { verdict: gate.verdict, reason: gate.reason, at: new Date().toISOString() };
      try {
        if (typeof pi.appendEntry === "function") pi.appendEntry("gatule-blocked", controller.state.blocked);
      } catch { /* best effort */ }
      notifyPi(ctx, `GATULE BLOCKED: session ended NOT cleared (${gate.verdict}).`, "error");
      return undefined;
    });

    pi.on("agent_settled", async (_event, ctx) => {
      if (controller.state.blocked) {
        const msg = `GATULE BLOCKED: required gates are ${controller.state.blocked.verdict}; this run is NOT done (awaiting independent checker).`;
        notifyPi(ctx, msg, "error");
        try { process.stderr.write(`${msg}\n`); } catch { /* ignore */ }
        process.exitCode = 3;
      }
      return undefined;
    });
  }

  return controller;
}
