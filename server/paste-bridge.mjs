/**
 * GameCraft Studio — Chat-Surface Paste Bridge (gamecraft-paste/v1).
 *
 * Relay for chat-surface AIs (ChatGPT, Claude, Gemini, Grok, etc.) without API keys:
 *  1. Studio emits a compact, lane-scoped text block with session handle + expected seq.
 *  2. User pastes it into a chat AI; the AI replies with one fenced JSON block of calls.
 *  3. User pastes the reply back; server validates every call atomically against the live
 *     CommandRegistry and builder role, executes as builder (never gatekeeper or admin),
 *     and emits the next compact result/error block.
 *
 * Hard security invariants:
 *  - Always authenticates/executes as role "builder" (immutable; no admin/gatekeeper mode).
 *  - Verdict authority unchanged: only QaGateSuite writes QA verdicts.
 *  - Atomic pre-execution validation: unknown actions, out-of-role calls, malformed blocks,
 *    oversized blocks, unknown handles, and replayed/out-of-order seqs execute ZERO calls
 *    and return a paste-able error block.
 *  - Replay protection: every session tracks applied sequence numbers; pasting a block
 *    twice is always a no-op rejection.
 */
import crypto from "node:crypto";
import { CommandError } from "./command-registry.mjs";
import { WORKSPACE_LANES } from "./workspaces.mjs";

export const PASTE_PROTOCOL = "gamecraft-paste/v1";
export const PASTE_ROLE = "builder";

export const PASTE_LIMITS = Object.freeze({
  maxInputBytes: 64 * 1024,
  maxBlockBytes: 48 * 1024,
  maxHttpBytes: 256 * 1024,
  maxCallsPerTurn: 12,
  maxJsonDepth: 16,
  maxResultCharsPerCall: 1400,
  maxSessions: 32,
  maxHistoryPerSession: 24
});

// Lane-scoped builder-permitted action subsets (always intersected with live registry.list("builder"))
export const LANE_BUILDER_ACTIONS = Object.freeze({
  game: [
    "get_scene",
    "get_state",
    "load_template",
    "spawn_entity",
    "update_entity",
    "delete_entity",
    "set_entity_script",
    "update_scene",
    "play",
    "step",
    "reset",
    "set_input",
    "get_console_logs",
    "save_project",
    "list_assets",
    "import_asset",
    "shape_list",
    "shape_generate",
    "photoshoot_status",
    "photoshoot_render",
    "stock_catalog",
    "stock_file_asset",
    "stock_import",
    "recorder_status",
    "recorder_start",
    "recorder_capture",
    "recorder_stop",
    "engine_status",
    "engine_export_godot",
    "engine_export_unity",
    "proc_catalog",
    "proc_sprite",
    "proc_sfx",
    "proc_texture",
    "proc_map",
    "voxel_catalog",
    "proc_voxel",
    "proc_voxel_terrain",
    "proc_voxel_sculpt",
    "addons_catalog",
    "spritebooth_status",
    "spritebooth_import",
    "get_design_md",
    "set_design_md",
    "workflow_update_step",
    "workspace_get",
    "qa_status",
    "undo"
  ],
  "web-db": [
    "webapp_list_files",
    "webapp_write_file",
    "db_query",
    "get_design_md",
    "set_design_md",
    "workspace_get",
    "workspace_set",
    "viewport_set_mode",
    "workflow_set_steps",
    "workflow_update_step",
    "recorder_status",
    "recorder_start",
    "recorder_capture",
    "recorder_stop",
    "qa_status",
    "qa_ledger",
    "undo"
  ],
  "fab-3d": [
    "list_assets",
    "import_asset",
    "shape_list",
    "shape_generate",
    "voxel_catalog",
    "proc_voxel",
    "proc_voxel_terrain",
    "proc_voxel_sculpt",
    "photoshoot_status",
    "photoshoot_render",
    "stock_catalog",
    "stock_file_asset",
    "stock_import",
    "recorder_status",
    "recorder_start",
    "recorder_capture",
    "recorder_stop",
    "engine_status",
    "engine_export_godot",
    "engine_export_unity",
    "blender_status",
    "fleet_catalog",
    "fleet_status",
    "workspace_get",
    "viewport_set_mode",
    "workflow_update_step",
    "get_design_md",
    "set_design_md",
    "qa_status",
    "qa_ledger"
  ],
  "print-pod": [
    "list_assets",
    "import_asset",
    "shape_list",
    "shape_generate",
    "stock_catalog",
    "stock_file_asset",
    "stock_import",
    "recorder_status",
    "aseprite_status",
    "pixelcraft_status",
    "fleet_status",
    "workspace_get",
    "viewport_set_mode",
    "workflow_update_step",
    "get_design_md",
    "set_design_md",
    "qa_status",
    "qa_ledger"
  ],
  media: [
    "cutscene_styles",
    "cutscene_list",
    "cutscene_build",
    "recorder_status",
    "recorder_start",
    "recorder_capture",
    "recorder_stop",
    "photoshoot_status",
    "photoshoot_render",
    "stock_catalog",
    "stock_import",
    "list_assets",
    "import_asset",
    "workspace_get",
    "viewport_set_mode",
    "workflow_update_step",
    "get_design_md",
    "set_design_md",
    "qa_status",
    "qa_ledger"
  ],
  "all-in-one": [
    "workspace_list",
    "workspace_get",
    "workspace_set",
    "viewport_set_mode",
    "workflow_set_steps",
    "workflow_update_step",
    "get_design_md",
    "set_design_md",
    "webapp_write_file",
    "db_query",
    "get_scene",
    "spawn_entity",
    "cutscene_build",
    "shape_list",
    "shape_generate",
    "photoshoot_status",
    "photoshoot_render",
    "stock_catalog",
    "stock_file_asset",
    "stock_import",
    "recorder_status",
    "recorder_start",
    "recorder_capture",
    "recorder_stop",
    "engine_status",
    "engine_export_godot",
    "engine_export_unity",
    "proc_catalog",
    "proc_sprite",
    "proc_sfx",
    "proc_texture",
    "proc_map",
    "addons_catalog",
    "spritebooth_status",
    "spritebooth_import",
    "list_assets",
    "qa_status",
    "undo"
  ]
});

const ACTION_INLINE_HINTS = Object.freeze({
  workflow_update_step: "status: pending|in_progress|ready_for_qa only (no QA verdicts)",
  db_query: "allowlisted SQLite only (no ATTACH/VACUUM/load_extension)",
  play: "OS-isolated playtest sandbox",
  step: "OS-isolated step sandbox"
});

const HANDLE_RE = /^pb_[a-f0-9]{12}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function inspectJsonSafety(value, maxDepth, depth = 0) {
  if (depth > maxDepth) {
    return { ok: false, code: "OVERSIZED_BLOCK", reason: `JSON nesting exceeds maximum depth (${maxDepth}).` };
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const check = inspectJsonSafety(item, maxDepth, depth + 1);
      if (!check.ok) return check;
    }
    return { ok: true };
  }
  if (value && typeof value === "object") {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (DANGEROUS_KEYS.has(key)) {
        return { ok: false, code: "MALFORMED_BLOCK", reason: `Forbidden key "${key}" in JSON payload.` };
      }
      const check = inspectJsonSafety(value[key], maxDepth, depth + 1);
      if (!check.ok) return check;
    }
  }
  return { ok: true };
}

/**
 * Line-oriented markdown code-fence extractor (O(n), ReDoS-safe).
 * Collects fenced blocks tagged ```json or ```gamecraft-paste (or falls back to
 * a single unlabeled ``` block starting with '{').
 */
export function extractFencedJsonBlock(rawText) {
  const normalized = String(rawText || "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const taggedBlocks = [];
  const unlabeledJsonBlocks = [];

  let inFence = false;
  let fenceLen = 0;
  let fenceTag = "";
  let buf = [];

  for (const line of lines) {
    if (!inFence) {
      const trimmed = line.trim();
      if (trimmed.startsWith("```")) {
        let ticks = 0;
        while (ticks < trimmed.length && trimmed[ticks] === "`") ticks++;
        if (ticks >= 3) {
          const rest = trimmed.slice(ticks).trim();
          // Ignore single-line inline ```...``` constructs
          if (rest.includes("`")) continue;
          inFence = true;
          fenceLen = ticks;
          fenceTag = rest.split(/\s+/)[0].toLowerCase();
          buf = [];
        }
      }
    } else {
      const trimmed = line.trim();
      let ticks = 0;
      while (ticks < trimmed.length && trimmed[ticks] === "`") ticks++;
      if (ticks >= fenceLen && trimmed.slice(ticks).trim() === "") {
        const content = buf.join("\n").trim();
        if (fenceTag === "json" || fenceTag === "gamecraft-paste") {
          taggedBlocks.push({ tag: fenceTag, content });
        } else if (fenceTag === "" && content.startsWith("{")) {
          unlabeledJsonBlocks.push({ tag: "", content });
        }
        inFence = false;
        fenceLen = 0;
        fenceTag = "";
        buf = [];
      } else {
        buf.push(line);
      }
    }
  }

  if (inFence) {
    return {
      ok: false,
      code: "MALFORMED_BLOCK",
      reason: "Unterminated code fence (missing closing ```)."
    };
  }

  const candidates = taggedBlocks.length > 0 ? taggedBlocks : unlabeledJsonBlocks;
  if (candidates.length === 0) {
    return {
      ok: false,
      code: "MALFORMED_BLOCK",
      reason: "No fenced ```json action block found in pasted reply."
    };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      code: "MALFORMED_BLOCK",
      reason: `Expected exactly 1 fenced JSON block, found ${candidates.length}. Send a single consolidated block.`
    };
  }
  if (!candidates[0].content) {
    return {
      ok: false,
      code: "MALFORMED_BLOCK",
      reason: "Fenced JSON block is empty."
    };
  }

  return { ok: true, content: candidates[0].content, tag: candidates[0].tag };
}

function formatCompactActionSignature(actionMeta) {
  const schema = actionMeta?.inputSchema || {};
  const props = schema.properties && typeof schema.properties === "object"
    ? Object.keys(schema.properties)
    : [];
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const sigArgs = props.map((k) => (required.has(k) ? `${k}*` : `${k}?`));
  const hint = ACTION_INLINE_HINTS[actionMeta.name];
  return `${actionMeta.name}(${sigArgs.join(", ")})${hint ? `  # ${hint}` : ""}`;
}

function summarizeActionResult(actionName, result, maxChars) {
  let payload = result;
  if (actionName === "get_scene" && result && typeof result === "object" && result.scene) {
    const ents = Array.isArray(result.scene.entities) ? result.scene.entities : [];
    payload = {
      name: result.scene.name,
      mode: result.mode,
      version: result.version,
      score: result.score,
      won: result.won,
      entityCount: ents.length,
      entities: ents.slice(0, 16).map((e) => ({
        id: e.id,
        name: e.name,
        type: e.type,
        x: e.x,
        y: e.y,
        w: e.w,
        h: e.h
      }))
    };
  } else if (actionName === "export_html" && result && typeof result === "object" && typeof result.html === "string") {
    payload = {
      bytes: Buffer.byteLength(result.html, "utf8"),
      html: "[omitted from compact paste block]"
    };
  } else if (actionName === "workflow_update_step" && result && typeof result === "object" && Array.isArray(result.steps)) {
    payload = {
      lane: result.lane,
      steps: result.steps.map((s) => `${s.id}:${s.status}(${s.verdict || "NOT_RUN"})`)
    };
  }

  let text;
  try {
    text = JSON.stringify(payload);
  } catch {
    text = String(payload);
  }
  if (!text) return "{}";
  if (text.length > maxChars) {
    const omitted = text.length - maxChars;
    return `${text.slice(0, maxChars)}... [truncated ${omitted} chars]`;
  }
  return text;
}

export function formatPasteErrorBlock({
  handle = null,
  expectedSeq = null,
  lane = null,
  code = "ERROR",
  reason = "Request rejected.",
  hint = null
} = {}) {
  const lines = [
    `[GAMECRAFT-PASTE v1 | ERROR]`,
    `handle: ${handle || "(none)"}`,
    `expect_seq: ${expectedSeq ?? "(unknown)"}`,
    `role: ${PASTE_ROLE}`
  ];
  if (lane) lines.push(`lane: ${lane}`);
  lines.push(`code: ${code}`);
  lines.push(`executed: false (0 calls ran)`);
  lines.push(`reason: ${reason}`);
  if (hint) {
    lines.push(`hint: ${hint}`);
  }
  if (handle && Number.isInteger(expectedSeq)) {
    lines.push("");
    lines.push(`RETRY: Reply with ONE \`\`\`json block using handle "${handle}" and seq ${expectedSeq}:`);
    lines.push("```json");
    lines.push(JSON.stringify({
      protocol: PASTE_PROTOCOL,
      handle,
      seq: expectedSeq,
      calls: [{ action: "<builder_action>", params: {} }]
    }));
    lines.push("```");
  }
  return lines.join("\n");
}

export class PasteBridge {
  #builderToken;

  constructor({
    registry,
    workspace = null,
    session = null,
    projectsDir = null,
    assetsDir = null,
    importedAssets = [],
    getBaseUrl = null,
    builderToken = null,
    limits = {}
  } = {}) {
    if (!registry) {
      throw new Error("PasteBridge requires a CommandRegistry instance");
    }
    this.registry = registry;
    this.workspace = workspace;
    this.session = session;
    this.projectsDir = projectsDir;
    this.assetsDir = assetsDir;
    this.importedAssets = importedAssets;
    this.getBaseUrl = typeof getBaseUrl === "function" ? getBaseUrl : null;
    // Immutable builder credential only — PasteBridge NEVER receives admin or gatekeeper tokens
    this.#builderToken = builderToken ? String(builderToken) : null;
    this.role = PASTE_ROLE;
    this.limits = Object.freeze({ ...PASTE_LIMITS, ...limits });
    this.sessions = new Map();
  }

  #normalizeLane(rawLane) {
    if (rawLane === null || rawLane === "") return null;
    if (rawLane === undefined) {
      return this.workspace?.getState?.().lane || null;
    }
    const clean = String(rawLane).trim();
    if (!WORKSPACE_LANES[clean]) {
      throw new CommandError(400, `Unknown workspace lane "${clean}"`);
    }
    return clean;
  }

  #evictOldSessionsIfNeeded() {
    while (this.sessions.size >= this.limits.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      this.sessions.delete(oldestKey);
    }
  }

  #getLiveBuilderActions() {
    return this.registry.list(PASTE_ROLE);
  }

  #getLaneScopedActions(lane) {
    const liveBuilder = this.#getLiveBuilderActions();
    const byName = new Map(liveBuilder.map((a) => [a.name, a]));
    const laneNames = lane && LANE_BUILDER_ACTIONS[lane]
      ? LANE_BUILDER_ACTIONS[lane]
      : LANE_BUILDER_ACTIONS["all-in-one"];
    const scoped = [];
    for (const name of laneNames) {
      const meta = byName.get(name);
      if (meta) scoped.push(meta);
    }
    return scoped;
  }

  #buildCompactStateLines(lane) {
    const lines = [];
    const ws = this.workspace?.getState?.() || null;

    if (ws) {
      const stepsSummary = (ws.steps || [])
        .map((s) => `${s.id}:${s.status}(${s.verdict || "NOT_RUN"})`)
        .join(", ");
      lines.push(`- workspace: ${ws.lane} | viewport: ${ws.viewportMode}`);
      if (stepsSummary) {
        lines.push(`- workflow: [${stepsSummary}]`);
      }
    }

    if (lane === "web-db" && this.workspace) {
      const files = this.workspace.listWebFiles().map((f) => f.path);
      lines.push(`- web_files(${files.length}): ${files.slice(0, 12).join(", ") || "(none)"}`);
    } else if (lane === "game" && this.session?.world) {
      const scene = this.session.world.toJSON();
      const ents = Array.isArray(scene.entities) ? scene.entities : [];
      const preview = ents.slice(0, 10).map((e) => `${e.name || e.id}(${e.type})`).join(", ");
      lines.push(`- scene: "${scene.name || "Untitled"}" | mode: ${this.session.loop?.mode || "edit"} | entities(${ents.length}): ${preview || "(none)"}`);
    } else if (lane === "media" && this.workspace) {
      const arts = this.workspace.listArtifacts().filter((a) => a.kind === "audio" || a.kind === "web");
      lines.push(`- media_artifacts(${arts.length}): ${arts.slice(0, 10).map((a) => a.name).join(", ") || "(none)"}`);
    } else if ((lane === "fab-3d" || lane === "print-pod") && this.workspace) {
      const arts = this.workspace.listArtifacts();
      lines.push(`- artifacts(${arts.length}): ${arts.slice(0, 10).map((a) => a.name).join(", ") || "(none)"}`);
    } else if (this.workspace) {
      const files = this.workspace.listWebFiles();
      const arts = this.workspace.listArtifacts();
      const ents = this.session?.world?.toJSON?.()?.entities?.length || 0;
      lines.push(`- summary: scene_entities=${ents}, web_files=${files.length}, artifacts=${arts.length}`);
    }

    const design = String(this.session?.designMd || "").trim();
    if (design) {
      const snippet = design.replace(/\s+/g, " ").slice(0, 180);
      lines.push(`- design_md: ${snippet}${design.length > 180 ? "..." : ""}`);
    }
    return lines;
  }

  #formatPromptBlock(sess, { goal = "", includeActions = true } = {}) {
    const scopedActions = includeActions ? this.#getLaneScopedActions(sess.lane) : [];
    const stateLines = this.#buildCompactStateLines(sess.lane);
    const lines = [
      `[GAMECRAFT-PASTE v1 | REQUEST]`,
      `handle: ${sess.handle}`,
      `expect_seq: ${sess.nextSeq}`,
      `role: ${PASTE_ROLE} (authoring only; cannot run QA verdicts or admin host-exec)`,
      `lane: ${sess.lane || "unscoped"}`
    ];
    if (goal) {
      lines.push(`goal: ${String(goal).trim().slice(0, 400)}`);
    }
    if (stateLines.length > 0) {
      lines.push("", "STATE:", ...stateLines);
    }
    if (includeActions && scopedActions.length > 0) {
      lines.push(
        "",
        `LANE ACTIONS (${scopedActions.length} builder-permitted for ${sess.lane || "hub"}):`,
        ...scopedActions.map((a) => `- ${formatCompactActionSignature(a)}`)
      );
    }
    lines.push(
      "",
      `REPLY FORMAT (exactly ONE \`\`\`json block, <= ${this.limits.maxCallsPerTurn} calls, <= ${Math.floor(this.limits.maxBlockBytes / 1024)} KiB):`,
      "```json",
      JSON.stringify({
        protocol: PASTE_PROTOCOL,
        handle: sess.handle,
        seq: sess.nextSeq,
        calls: [{ action: scopedActions[0]?.name || "workspace_get", params: {} }]
      }),
      "```"
    );
    return lines.join("\n");
  }

  #formatResultBlock(sess, { completedSeq, results, laneChanged = false }) {
    const okCount = results.filter((r) => r.ok).length;
    const allOk = okCount === results.length;
    const stateLines = this.#buildCompactStateLines(sess.lane);
    const lines = [
      `[GAMECRAFT-PASTE v1 | RESULT]`,
      `handle: ${sess.handle}`,
      `completed_seq: ${completedSeq}`,
      `expect_seq: ${sess.nextSeq}`,
      `role: ${PASTE_ROLE}`,
      `lane: ${sess.lane || "unscoped"}`,
      `status: ${allOk ? `OK (${okCount}/${results.length})` : `PARTIAL_ERROR (${okCount}/${results.length} ok)`}`,
      "",
      "RESULTS:"
    ];
    for (const r of results) {
      if (r.ok) {
        lines.push(`${r.index + 1}. ${r.action} -> OK: ${r.summary}`);
      } else {
        lines.push(`${r.index + 1}. ${r.action} -> ERROR (${r.status}): ${r.error}`);
      }
    }
    if (stateLines.length > 0) {
      lines.push("", "STATE:", ...stateLines);
    }
    if (laneChanged) {
      const scoped = this.#getLaneScopedActions(sess.lane);
      lines.push(
        "",
        `LANE CHANGED -> ${sess.lane || "unscoped"} ACTIONS (${scoped.length}):`,
        ...scoped.map((a) => `- ${formatCompactActionSignature(a)}`)
      );
    }
    lines.push(
      "",
      `NEXT: Reply with ONE \`\`\`json block using handle "${sess.handle}" and seq ${sess.nextSeq}.`
    );
    return lines.join("\n");
  }

  #publicSessionInfo(sess) {
    return {
      handle: sess.handle,
      role: PASTE_ROLE,
      lane: sess.lane,
      nextSeq: sess.nextSeq,
      appliedCount: sess.appliedSeqs.size,
      turnCount: sess.turnCount,
      createdAt: sess.createdAt,
      updatedAt: sess.updatedAt
    };
  }

  listSessions() {
    return [...this.sessions.values()].map((s) => this.#publicSessionInfo(s));
  }

  getSession(handle) {
    const sess = this.sessions.get(String(handle || "").trim());
    return sess ? this.#publicSessionInfo(sess) : null;
  }

  closeSession(handle) {
    const key = String(handle || "").trim();
    const existed = this.sessions.delete(key);
    return { closed: existed, handle: key };
  }

  createSession({ lane = undefined, goal = "" } = {}) {
    this.#evictOldSessionsIfNeeded();
    const resolvedLane = this.#normalizeLane(lane);
    const handle = `pb_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const sess = {
      handle,
      role: PASTE_ROLE,
      lane: resolvedLane,
      nextSeq: 1,
      appliedSeqs: new Set(),
      turnCount: 0,
      history: [],
      createdAt: now,
      updatedAt: now
    };
    this.sessions.set(handle, sess);
    const pasteBlock = this.#formatPromptBlock(sess, { goal, includeActions: true });
    return {
      ok: true,
      session: this.#publicSessionInfo(sess),
      pasteBlock
    };
  }

  emitBlock(handle, { includeActions = true, goal = "", lane = undefined } = {}) {
    const sess = this.sessions.get(String(handle || "").trim());
    if (!sess) {
      const pasteBlock = formatPasteErrorBlock({
        handle: String(handle || "") || null,
        code: "UNKNOWN_HANDLE",
        reason: `No active paste bridge session for handle "${String(handle || "")}". Start a new session in Studio.`
      });
      return { ok: false, status: 404, code: "UNKNOWN_HANDLE", pasteBlock };
    }
    if (lane !== undefined) {
      sess.lane = this.#normalizeLane(lane);
      sess.updatedAt = new Date().toISOString();
    }
    const pasteBlock = this.#formatPromptBlock(sess, { goal, includeActions: Boolean(includeActions) });
    return {
      ok: true,
      status: 200,
      session: this.#publicSessionInfo(sess),
      pasteBlock
    };
  }

  async #executeSingleBuilderCall(action, params) {
    // Prefer loopback HTTP authenticated strictly with builderToken so Paste Bridge traverses
    // the exact same auth, mutation-guard, and CommandRegistry pipeline as BrainProxy.
    const baseUrl = this.getBaseUrl ? this.getBaseUrl() : "";
    if (baseUrl && this.#builderToken) {
      const res = await fetch(`${baseUrl}/api/agent/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#builderToken}`
        },
        body: JSON.stringify({ action, params })
      });
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !data.ok) {
        return {
          ok: false,
          status: res.status || 400,
          error: data?.error || `HTTP ${res.status}`
        };
      }
      return {
        ok: true,
        status: res.status,
        result: data.result,
        version: data.version
      };
    }

    // Fallback for direct headless unit usage without a listening HTTP server
    try {
      const out = await this.registry.execute(action, params, {
        role: PASTE_ROLE,
        session: this.session,
        projectsDir: this.projectsDir,
        assetsDir: this.assetsDir,
        importedAssets: this.importedAssets
      });
      return {
        ok: true,
        status: 200,
        result: out.result,
        version: out.version
      };
    } catch (err) {
      return {
        ok: false,
        status: err instanceof CommandError ? err.status : 500,
        error: err?.message || "Action failed"
      };
    }
  }

  async submit(rawText, { expectedHandle = null } = {}) {
    const activeExpected = expectedHandle ? this.sessions.get(String(expectedHandle).trim()) : null;
    const errContext = (sess = activeExpected) => ({
      handle: sess?.handle || (expectedHandle ? String(expectedHandle) : null),
      expectedSeq: sess?.nextSeq ?? null,
      lane: sess?.lane || null
    });

    // 1. Raw input type & byte-size check
    if (typeof rawText !== "string" || !rawText.trim()) {
      const ctx = errContext();
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: "Paste payload is empty.",
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: "MALFORMED_BLOCK",
          reason: "Paste payload is empty. Paste the AI response containing one fenced ```json block."
        })
      };
    }

    const inputBytes = Buffer.byteLength(rawText, "utf8");
    if (inputBytes > this.limits.maxInputBytes) {
      const ctx = errContext();
      const reason = `Pasted text (${inputBytes} bytes) exceeds maximum limit (${this.limits.maxInputBytes} bytes).`;
      return {
        ok: false,
        status: 413,
        code: "OVERSIZED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: "OVERSIZED_BLOCK",
          reason,
          hint: "Split large file writes or call batches across smaller sequential turns."
        })
      };
    }

    // 2. Extract exactly one fenced JSON block
    const extracted = extractFencedJsonBlock(rawText);
    if (!extracted.ok) {
      const ctx = errContext();
      return {
        ok: false,
        status: 400,
        code: extracted.code,
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: extracted.reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: extracted.code,
          reason: extracted.reason
        })
      };
    }

    const blockBytes = Buffer.byteLength(extracted.content, "utf8");
    if (blockBytes > this.limits.maxBlockBytes) {
      const ctx = errContext();
      const reason = `JSON action block (${blockBytes} bytes) exceeds maximum block size (${this.limits.maxBlockBytes} bytes).`;
      return {
        ok: false,
        status: 413,
        code: "OVERSIZED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: "OVERSIZED_BLOCK",
          reason,
          hint: "Reduce payload size or split edits into multiple turns."
        })
      };
    }

    // 3. Parse JSON & verify safety (nesting depth + prototype pollution keys)
    let parsed;
    try {
      parsed = JSON.parse(extracted.content);
    } catch (err) {
      const ctx = errContext();
      const reason = `Invalid JSON inside fenced block: ${err.message}`;
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: "MALFORMED_BLOCK",
          reason
        })
      };
    }

    const safety = inspectJsonSafety(parsed, this.limits.maxJsonDepth);
    if (!safety.ok) {
      const ctx = errContext();
      return {
        ok: false,
        status: safety.code === "OVERSIZED_BLOCK" ? 413 : 400,
        code: safety.code,
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: safety.reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: safety.code,
          reason: safety.reason
        })
      };
    }

    // 4. Validate top-level block grammar
    if (!isPlainObject(parsed)) {
      const ctx = errContext();
      const reason = "Fenced JSON root must be an object with { handle, seq, calls }.";
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
      };
    }

    if (parsed.protocol !== undefined && parsed.protocol !== PASTE_PROTOCOL) {
      const ctx = errContext();
      const reason = `Unsupported protocol "${String(parsed.protocol)}" (expected "${PASTE_PROTOCOL}").`;
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
      };
    }

    const handle = typeof parsed.handle === "string" ? parsed.handle.trim() : "";
    if (!HANDLE_RE.test(handle)) {
      const ctx = errContext();
      const reason = "Missing or invalid session handle (expected format pb_<12 hex chars>).";
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
      };
    }

    const seq = parsed.seq;
    if (!Number.isInteger(seq) || seq < 1) {
      const ctx = errContext(this.sessions.get(handle) || activeExpected);
      const reason = "Missing or invalid sequence number (seq must be a positive integer >= 1).";
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
      };
    }

    if (!Array.isArray(parsed.calls) || parsed.calls.length === 0) {
      const ctx = errContext(this.sessions.get(handle) || activeExpected);
      const reason = "Field \"calls\" must be a non-empty array of { action, params } objects.";
      return {
        ok: false,
        status: 400,
        code: "MALFORMED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
      };
    }

    if (parsed.calls.length > this.limits.maxCallsPerTurn) {
      const ctx = errContext(this.sessions.get(handle) || activeExpected);
      const reason = `Too many calls in one turn (${parsed.calls.length} > max ${this.limits.maxCallsPerTurn}).`;
      return {
        ok: false,
        status: 413,
        code: "OVERSIZED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          ...ctx,
          code: "OVERSIZED_BLOCK",
          reason,
          hint: `Split work into <= ${this.limits.maxCallsPerTurn} calls per turn.`
        })
      };
    }

    const normalizedCalls = [];
    for (let i = 0; i < parsed.calls.length; i++) {
      const entry = parsed.calls[i];
      if (!isPlainObject(entry) || typeof entry.action !== "string" || !entry.action.trim()) {
        const ctx = errContext(this.sessions.get(handle) || activeExpected);
        const reason = `Call #${i + 1} is malformed: expected { "action": "<name>", "params": { ... } }.`;
        return {
          ok: false,
          status: 400,
          code: "MALFORMED_BLOCK",
          executed: false,
          replayed: false,
          role: PASTE_ROLE,
          error: reason,
          pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
        };
      }
      if (entry.params !== undefined && !isPlainObject(entry.params)) {
        const ctx = errContext(this.sessions.get(handle) || activeExpected);
        const reason = `Call #${i + 1} ("${entry.action}") has invalid "params": must be a JSON object.`;
        return {
          ok: false,
          status: 400,
          code: "MALFORMED_BLOCK",
          executed: false,
          replayed: false,
          role: PASTE_ROLE,
          error: reason,
          pasteBlock: formatPasteErrorBlock({ ...ctx, code: "MALFORMED_BLOCK", reason })
        };
      }
      normalizedCalls.push({
        action: entry.action.trim(),
        params: entry.params ? { ...entry.params } : {}
      });
    }

    // 5. Session handle verification
    if (expectedHandle && handle !== String(expectedHandle).trim()) {
      const ctx = errContext();
      const reason = `Handle mismatch: pasted block targets "${handle}", but active session is "${expectedHandle}".`;
      return {
        ok: false,
        status: 400,
        code: "HANDLE_MISMATCH",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        handle,
        error: reason,
        pasteBlock: formatPasteErrorBlock({ ...ctx, code: "HANDLE_MISMATCH", reason })
      };
    }

    const sess = this.sessions.get(handle);
    if (!sess) {
      const reason = `Unknown or expired session handle "${handle}".`;
      return {
        ok: false,
        status: 404,
        code: "UNKNOWN_HANDLE",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        handle,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          handle,
          expectedSeq: null,
          code: "UNKNOWN_HANDLE",
          reason,
          hint: "Create a new Paste Bridge session in Studio and use the fresh handle."
        })
      };
    }

    // 6. Sequence & replay check (strict no-op on replay)
    if (sess.appliedSeqs.has(seq) || seq < sess.nextSeq) {
      const reason = `Sequence #${seq} was already executed for handle "${handle}". Replay rejected as no-op (next expected seq: ${sess.nextSeq}).`;
      return {
        ok: false,
        status: 409,
        code: "REPLAYED_SEQUENCE",
        executed: false,
        replayed: true,
        role: PASTE_ROLE,
        handle,
        seq,
        expectedSeq: sess.nextSeq,
        lane: sess.lane,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          handle: sess.handle,
          expectedSeq: sess.nextSeq,
          lane: sess.lane,
          code: "REPLAYED_SEQUENCE",
          reason
        })
      };
    }

    if (seq > sess.nextSeq) {
      const reason = `Out-of-order sequence #${seq} (expected seq ${sess.nextSeq}).`;
      return {
        ok: false,
        status: 409,
        code: "SEQUENCE_MISMATCH",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        handle,
        seq,
        expectedSeq: sess.nextSeq,
        lane: sess.lane,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          handle: sess.handle,
          expectedSeq: sess.nextSeq,
          lane: sess.lane,
          code: "SEQUENCE_MISMATCH",
          reason
        })
      };
    }

    // 7. Atomic pre-execution validation against LIVE registry & builder role
    const liveAll = new Map(this.registry.list().map((a) => [a.name, a]));
    const liveBuilderSet = new Set(this.registry.list(PASTE_ROLE).map((a) => a.name));
    const validationErrors = [];
    let hasUnknown = false;
    let hasForbidden = false;

    for (let i = 0; i < normalizedCalls.length; i++) {
      const { action } = normalizedCalls[i];
      if (!this.registry.has(action)) {
        hasUnknown = true;
        validationErrors.push({
          index: i,
          action,
          code: "UNKNOWN_ACTION",
          message: `Call #${i + 1} ("${action}") is not a registered Studio action.`
        });
      } else if (!liveBuilderSet.has(action)) {
        hasForbidden = true;
        const allowed = liveAll.get(action)?.roles?.join(", ") || "admin";
        const isQa = action.startsWith("qa_");
        validationErrors.push({
          index: i,
          action,
          code: "FORBIDDEN_ACTION",
          message: `Call #${i + 1} ("${action}") is not permitted for role "${PASTE_ROLE}" (requires: ${allowed}).${isQa ? " Submit workflow_update_step(status='ready_for_qa') and let the independent Gatekeeper run QA." : ""}`
        });
      }
    }

    if (validationErrors.length > 0) {
      const code = hasForbidden && !hasUnknown ? "FORBIDDEN_ACTION" : (hasUnknown && !hasForbidden ? "UNKNOWN_ACTION" : "FORBIDDEN_ACTION");
      const status = code === "FORBIDDEN_ACTION" ? 403 : 400;
      const reason = validationErrors.map((e) => e.message).join(" ");
      const allowedNames = this.#getLaneScopedActions(sess.lane).map((a) => a.name).join(", ");
      return {
        ok: false,
        status,
        code,
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        handle: sess.handle,
        seq,
        expectedSeq: sess.nextSeq,
        lane: sess.lane,
        errors: validationErrors,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          handle: sess.handle,
          expectedSeq: sess.nextSeq,
          lane: sess.lane,
          code,
          reason,
          hint: allowedNames ? `Lane "${sess.lane || "hub"}" builder actions: ${allowedNames}` : null
        })
      };
    }

    // 8. Claim sequence number BEFORE async execution (prevents concurrent double-execution)
    sess.appliedSeqs.add(seq);
    sess.nextSeq = seq + 1;
    sess.turnCount += 1;
    sess.updatedAt = new Date().toISOString();

    if (typeof this.session?.pushUndo === "function") {
      this.session.pushUndo(`paste:${sess.handle}#${seq}`);
    }

    const prevLane = this.workspace?.getState?.().lane || sess.lane;
    const results = [];
    for (let i = 0; i < normalizedCalls.length; i++) {
      const { action, params } = normalizedCalls[i];
      const exec = await this.#executeSingleBuilderCall(action, params);
      if (!exec.ok) {
        results.push({
          index: i,
          action,
          ok: false,
          status: exec.status,
          error: exec.error
        });
        // Fail-fast remaining calls in this turn so downstream calls don't run on bad state
        break;
      }
      results.push({
        index: i,
        action,
        ok: true,
        status: exec.status,
        result: exec.result,
        summary: summarizeActionResult(action, exec.result, this.limits.maxResultCharsPerCall)
      });
    }

    const afterLane = this.workspace?.getState?.().lane || sess.lane;
    let laneChanged = false;
    if (afterLane && afterLane !== prevLane && WORKSPACE_LANES[afterLane]) {
      sess.lane = afterLane;
      laneChanged = true;
    }

    const allOk = results.length === normalizedCalls.length && results.every((r) => r.ok);
    const pasteBlock = this.#formatResultBlock(sess, {
      completedSeq: seq,
      results,
      laneChanged
    });

    sess.history.push({
      seq,
      at: new Date().toISOString(),
      actions: normalizedCalls.map((c) => c.action),
      ok: allOk
    });
    if (sess.history.length > this.limits.maxHistoryPerSession) {
      sess.history.splice(0, sess.history.length - this.limits.maxHistoryPerSession);
    }

    this.session?.broadcast?.("paste_bridge_turn", {
      handle: sess.handle,
      seq,
      nextSeq: sess.nextSeq,
      lane: sess.lane,
      ok: allOk,
      count: results.length
    });

    return {
      ok: allOk,
      partialError: !allOk,
      status: 200,
      code: allOk ? "OK" : "EXECUTION_ERROR",
      executed: true,
      replayed: false,
      role: PASTE_ROLE,
      handle: sess.handle,
      seq,
      nextSeq: sess.nextSeq,
      lane: sess.lane,
      results,
      pasteBlock
    };
  }
}

function readBoundedJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    const hardAbortCap = Math.max(maxBytes * 4, 2 * 1024 * 1024);

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > hardAbortCap) {
        reject(new CommandError(413, `Paste HTTP payload exceeded hard cap (${maxBytes} bytes)`));
        req.destroy();
        return;
      }
      if (total > maxBytes) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (tooLarge) {
        resolve({ __oversized: true, bytes: total });
        return;
      }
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

/**
 * Mounts /api/agent/paste/* routes on the existing Studio HTTP router.
 * Returns true if the request matched and was handled; false otherwise.
 */
export async function handlePasteBridgeRoute({
  req,
  res,
  method,
  pathname,
  auth,
  pasteBridge,
  enforceMutationGuards,
  readJsonBody,
  sendJson
}) {
  if (!pathname.startsWith("/api/agent/paste")) return false;

  if (method === "GET" && pathname === "/api/agent/paste/sessions") {
    sendJson(res, 200, {
      ok: true,
      protocol: PASTE_PROTOCOL,
      role: PASTE_ROLE,
      limits: pasteBridge.limits,
      sessions: pasteBridge.listSessions()
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/agent/paste/session") {
    if (!["builder", "admin"].includes(auth.role)) {
      sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot create Paste Bridge sessions` });
      return true;
    }
    enforceMutationGuards(req, auth);
    const body = await readJsonBody(req);
    const out = pasteBridge.createSession({
      lane: body.lane,
      goal: body.goal || ""
    });
    sendJson(res, 201, out);
    return true;
  }

  if (method === "POST" && pathname === "/api/agent/paste/block") {
    if (!["builder", "admin"].includes(auth.role)) {
      sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot emit Paste Bridge blocks` });
      return true;
    }
    enforceMutationGuards(req, auth);
    const body = await readJsonBody(req);
    const out = pasteBridge.emitBlock(body.handle, {
      includeActions: body.includeActions !== false,
      goal: body.goal || "",
      lane: body.lane
    });
    sendJson(res, out.status || (out.ok ? 200 : 400), out);
    return true;
  }

  if (method === "POST" && pathname === "/api/agent/paste/submit") {
    if (!["builder", "admin"].includes(auth.role)) {
      sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot submit Paste Bridge blocks` });
      return true;
    }
    enforceMutationGuards(req, auth);
    const body = await readBoundedJsonBody(req, pasteBridge.limits.maxHttpBytes);
    if (body?.__oversized) {
      const reason = `HTTP paste payload (${body.bytes} bytes) exceeds maximum limit (${pasteBridge.limits.maxHttpBytes} bytes).`;
      sendJson(res, 413, {
        ok: false,
        code: "OVERSIZED_BLOCK",
        executed: false,
        replayed: false,
        role: PASTE_ROLE,
        error: reason,
        pasteBlock: formatPasteErrorBlock({
          code: "OVERSIZED_BLOCK",
          reason,
          hint: "Split large edits across smaller sequential paste blocks."
        })
      });
      return true;
    }
    const out = await pasteBridge.submit(body.text, {
      expectedHandle: body.handle || null
    });
    sendJson(res, out.status || (out.ok ? 200 : 400), out);
    return true;
  }

  if (method === "POST" && pathname === "/api/agent/paste/close") {
    if (!["builder", "admin"].includes(auth.role)) {
      sendJson(res, 403, { ok: false, error: `Forbidden: role "${auth.role}" cannot close Paste Bridge sessions` });
      return true;
    }
    enforceMutationGuards(req, auth);
    const body = await readJsonBody(req);
    const out = pasteBridge.closeSession(body.handle);
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }

  sendJson(res, 404, { ok: false, error: "Unknown paste bridge endpoint" });
  return true;
}
