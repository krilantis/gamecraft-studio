/**
 * Modular Multi-Workspace Studio, Guided Step-by-Step Factory Workflows,
 * Sandboxed Web App Preview Store, and Restricted Node 22 SQLite Database Engine.
 *
 * Trust boundaries enforced here:
 *  - Workers may submit artifacts/notes and move steps to pending/in_progress/ready_for_qa.
 *  - Workers CANNOT set step status to passed/failed or assign qaPassed/verdict.
 *  - Only the independent Gatekeeper (QaGateSuite) holding the internal authority symbol
 *    can issue verdicts (PASS | FAIL | NOT_RUN | STALE | NOT_APPLICABLE).
 *  - Artifact hash changes automatically flip previously PASSed steps to STALE.
 *  - SQLite queries pass a strict positive SQL grammar allowlist + zero extension loading
 *    + Node 24 native authorizer hook (when available) + post-query database_list check.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";

let cachedSqlite = undefined;
async function getSqliteModule() {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    cachedSqlite = await import("node:sqlite");
  } catch {
    cachedSqlite = null;
  }
  return cachedSqlite;
}

export const VALID_VERDICTS = Object.freeze(["PASS", "FAIL", "NOT_RUN", "STALE", "NOT_APPLICABLE"]);
export const WORKER_ALLOWED_STEP_STATUSES = Object.freeze(["pending", "in_progress", "ready_for_qa"]);

export function verdictToStepStatus(verdict) {
  switch (verdict) {
    case "PASS": return "passed";
    case "FAIL": return "failed";
    case "STALE": return "stale";
    case "NOT_APPLICABLE": return "not_applicable";
    default: return "not_run";
  }
}

export const WORKSPACE_LANES = Object.freeze({
  game: {
    id: "game",
    name: "Game Studio (2D / 2.5D)",
    shortName: "Game",
    defaultViewport: "game",
    recommendedPack: "game-2d",
    defaultWindows: ["scene", "assets", "inspector", "code", "workflow"],
    description: "Build playable 2D/2.5D HTML5 games with sprites, audio, scripting, and isolated playtest QA.",
    defaultSteps: [
      { id: "design", title: "Lock Concept & DESIGN.md", toolHint: "Brain / DESIGN.md", qaGate: "design_tokens", guidance: "Define visual palette, genre, win condition, and controls in DESIGN.md before spawning assets." },
      { id: "assets", title: "Forge Sprites, Tiles & Audio", toolHint: "PixelCraft / Aseprite / SoundCraft", qaGate: "sprite_hygiene", guidance: "Generate or import sprites and SFX; verify crisp borders and locked palette." },
      { id: "scene", title: "Assemble Level & Entity Scripts", toolHint: "Scene / Inspector / Script", qaGate: "scene_integrity", guidance: "Place player, solids, collectibles, hazards, and attach onUpdate / onCollide behaviors." },
      { id: "playtest", title: "Run Isolated Simulation & QA", toolHint: "QA Gate / Playtest", qaGate: "game_playtest", guidance: "Step physics and controls inside the OS sandbox to confirm zero runtime script errors." },
      { id: "export", title: "Export Standalone HTML Build", toolHint: "Export HTML", qaGate: "export_html", guidance: "Export a self-contained single-file HTML5 game ready to publish or archive." }
    ]
  },
  "web-db": {
    id: "web-db",
    name: "Web / App / DB Builder",
    shortName: "Web + DB",
    defaultViewport: "web",
    recommendedPack: "web-db",
    defaultWindows: ["workflow", "brain", "qa", "fabricators"],
    description: "Lovable-style web pages, internal tools, and real local SQLite databases with hard QA after every step.",
    defaultSteps: [
      { id: "spec", title: "UI Blueprint & DESIGN.md", toolHint: "FigCraft / FireCraft / DESIGN.md", qaGate: "design_tokens", guidance: "Lock layout, typography, colors, and responsive breakpoints (360 / 720 / 1280)." },
      { id: "schema", title: "Create SQLite Schema & Seed Data", toolHint: "db_query / DataCraft", qaGate: "db_schema", guidance: "Create normalized SQLite tables, constraints, and sample seed rows; verify queries return clean data." },
      { id: "ui", title: "Build Live HTML / CSS / JS App", toolHint: "webapp_write_file / Ferrite", qaGate: "web_bundle", guidance: "Write sandboxed web pages served live in the isolated preview origin." },
      { id: "qa", title: "Run Responsive Browser & REA QA Gate", toolHint: "QA Gate / CDP Browser / REA", qaGate: "web_responsive", guidance: "Verify zero JS console errors, zero broken assets, and zero horizontal overflow on 360, 720, and 1280px." },
      { id: "ship", title: "Verify & Archive Web/DB Bundle", toolHint: "QA Gate / Export", qaGate: "full_pass", guidance: "Confirm all prior QA gates are green and un-staled before shipping or handing off." }
    ]
  },
  "fab-3d": {
    id: "fab-3d",
    name: "3D / CAD / CNC / Print Fab",
    shortName: "3D / CAD",
    defaultViewport: "model3d",
    recommendedPack: "3d-cad",
    defaultWindows: ["workflow", "fabricators", "qa", "brain"],
    description: "Parametric 3D CAD, STL/OBJ/GLB inspection, FEA simulation, manifold print checks, and CNC toolpaths.",
    defaultSteps: [
      { id: "cad", title: "Author Parametric 3D Part / Mesh", toolHint: "SolidCraft / ShapeCraft / Blender", qaGate: "mesh_bounds", guidance: "Create or import STEP / STL / OBJ / GLB geometry with target millimeter dimensions." },
      { id: "inspect", title: "3D Orbit, Dimensions & Wall Check", toolHint: "3D Model Viewport", qaGate: "mesh_bounds", guidance: "Inspect triangle count, bounding box (mm), orientation, and flat bed contact in the 3D viewport." },
      { id: "manifold", title: "Watertight Manifold & Structural QA", toolHint: "Manifold QA / FieldCraft", qaGate: "stl_manifold", guidance: "Verify zero non-manifold edges, zero holes, valid volume, and structural margin before printing/cutting." },
      { id: "toolpath", title: "Generate Export / G-Code / PCB", toolHint: "CamCraft / PCBCraft / SolidCraft", qaGate: "artifact_exists", guidance: "Export production STL, STEP, DXF, Gerber, or CNC G-code into the sandboxed artifact folder." }
    ]
  },
  "print-pod": {
    id: "print-pod",
    name: "Sticker / Print / Book / POD",
    shortName: "Print / POD",
    defaultViewport: "sheet2d",
    recommendedPack: "print-pod",
    defaultWindows: ["workflow", "assets", "fabricators", "qa"],
    description: "Stickers, vinyl/laser cutting sheets, KDP book interiors, and print-ready vector/PDF packs.",
    defaultSteps: [
      { id: "art", title: "Create Vector / High-DPI Artwork", toolHint: "VectorCraft / PhotoCraft / PixelCraft", qaGate: "sprite_hygiene", guidance: "Build transparent-background artwork or crisp print vector paths." },
      { id: "cut", title: "Prepare Cut Lines, Margins & Bleed", toolHint: "StencilCraft / 2D Sheet Viewport", qaGate: "border_clean", guidance: "Check kiss-cut/die-cut contours, bleed guides, and zero halo/stray pixels." },
      { id: "layout", title: "Compose Print Sheet / PDF-X Layout", toolHint: "DesignCraft / PdfCraft", qaGate: "artifact_exists", guidance: "Assemble final sticker sheet, card sheet, or KDP interior PDF." },
      { id: "audit", title: "Run Pack & Print Audit QA Gate", toolHint: "QA Gate", qaGate: "full_pass", guidance: "Confirm resolution, dimensions, clean borders, and valid output files." }
    ]
  },
  media: {
    id: "media",
    name: "Video / Audio / Cutscene Studio",
    shortName: "Media",
    defaultViewport: "media",
    recommendedPack: "media",
    defaultWindows: ["workflow", "fabricators", "assets", "brain", "qa"],
    description: "Procedural canvas cutscenes, FilmCraft/Concat timelines, AniCraft/EffectCraft motion, and SoundCraft/Transit audio.",
    defaultSteps: [
      { id: "script", title: "Draft Beat Sheet & Pronunciation", toolHint: "WordCraft / Brain / DESIGN.md", qaGate: "design_tokens", guidance: "Define timed beats, aspect ratio (16:9 / 9:16), narration cues, and palette." },
      { id: "visuals", title: "Render Procedural Cutscene / Frames", toolHint: "Cutscene Kit / AniCraft / EffectCraft", qaGate: "cutscene_ready", guidance: "Build deterministic canvas cutscene or keyframed video layers." },
      { id: "audio", title: "Mix Music Stems & SFX", toolHint: "SoundCraft / Transit / BeatCraft", qaGate: "audio_assets", guidance: "Compose or import WAV/MP3/OGG tracks and sync with beats." },
      { id: "verify", title: "Frame-Freeze Visual & Audio QA", toolHint: "Media Viewport / QA Gate", qaGate: "full_pass", guidance: "Preview playback and frozen timestamps (?t=) to confirm clean typography and framing." }
    ]
  },
  "all-in-one": {
    id: "all-in-one",
    name: "AI Conglomerate All-in-One",
    shortName: "All-in-One",
    defaultViewport: "wasm",
    recommendedPack: "all",
    defaultWindows: ["workflow", "brain", "fabricators", "qa"],
    description: "Full multi-discipline hub combining Game, Web/DB, 3D/CAD/CNC, Print, Media, and isolated local WASM Craft apps.",
    defaultSteps: [
      { id: "brief", title: "State Goal & Let AI Build Recipe", toolHint: "Brain / Guided Workflow", qaGate: "design_tokens", guidance: "Tell the Brain what you want to create; it breaks the mission into tool-backed steps with QA gates." },
      { id: "fabricate", title: "Run Fleet Apps & Native Fabricators", toolHint: "Craft Fleet / Blender / Aseprite", qaGate: "artifact_exists", guidance: "Generate real deterministic assets (SVG, PNG, WAV, STL, GLB, HTML, SQLite) across lanes." },
      { id: "verify", title: "Verify Every Artifact via QA Gate", toolHint: "QA Gate Suite", qaGate: "full_pass", guidance: "Run independent gate checks before advancing." },
      { id: "package", title: "Inspect in Viewports & Ship", toolHint: "Multi-Mode Viewport", qaGate: "full_pass", guidance: "Inspect final deliverables live across isolated 2D, 3D, Web, Media, and WASM viewports." }
    ]
  }
});

export const VALID_VIEWPORT_MODES = Object.freeze(["game", "model3d", "sheet2d", "web", "media", "wasm"]);

const STARTER_WEBAPP_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI Conglomerate — Live Web/DB Workspace</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px; }
    .card { max-width: 720px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 20px; }
    h1 { margin: 0 0 8px; font-size: 22px; color: #38bdf8; }
    p { margin: 0 0 14px; color: #94a3b8; line-height: 1.5; }
    .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(56,189,248,0.16); color: #7dd3fc; font-size: 12px; font-weight: 700; }
    code { background: #0f172a; padding: 2px 6px; border-radius: 4px; color: #f8fafc; }
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">LIVE WEB + SQLITE WORKSPACE</span>
    <h1>Ready to Build with Step-by-Step QA</h1>
    <p>Ask the Brain or call <code>webapp_write_file</code> and <code>db_query</code> to build web pages, dashboards, and real SQLite-backed tools here. Every edit reloads live inside this isolated preview and is verified across 360px, 720px, and 1280px by the Gatekeeper.</p>
  </div>
</body>
</html>
`;

// --- Strict Positive SQL Grammar Allowlist (Defense for Node 22 + Node 24) ---
const ALLOWED_READONLY_PRAGMAS = new Set([
  "table_info",
  "table_xinfo",
  "table_list",
  "index_list",
  "index_info",
  "foreign_key_list",
  "foreign_key_check",
  "integrity_check",
  "quick_check",
  "database_list"
]);

const FORBIDDEN_SQL_WORDS = new Set([
  "ATTACH",
  "DETACH",
  "VACUUM",
  "REINDEX",
  "LOAD_EXTENSION",
  "FTS3_TOKENIZER"
]);

export function tokenizeSql(sql) {
  const s = String(sql || "");
  const tokens = [];
  let i = 0;
  const n = s.length;

  while (i < n) {
    const ch = s[i];
    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment --
    if (ch === "-" && s[i + 1] === "-") {
      i += 2;
      while (i < n && s[i] !== "\n") i++;
      continue;
    }
    // Block comment /* ... */
    if (ch === "/" && s[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (s[i] === "*" && s[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new CommandError(400, "SQLite policy rejected unterminated block comment");
      }
      continue;
    }
    // Single-quoted string literal
    if (ch === "'") {
      let val = "";
      i++;
      let closed = false;
      while (i < n) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            val += "'";
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          val += s[i++];
        }
      }
      if (!closed) throw new CommandError(400, "SQLite policy rejected unterminated string literal");
      tokens.push({ type: "string", value: val });
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      let val = "";
      i++;
      let closed = false;
      while (i < n) {
        if (s[i] === '"') {
          if (s[i + 1] === '"') {
            val += '"';
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          val += s[i++];
        }
      }
      if (!closed) throw new CommandError(400, "SQLite policy rejected unterminated quoted identifier");
      tokens.push({ type: "ident", value: val });
      continue;
    }
    // Backtick identifier
    if (ch === "`") {
      let val = "";
      i++;
      let closed = false;
      while (i < n) {
        if (s[i] === "`") {
          if (s[i + 1] === "`") {
            val += "`";
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          val += s[i++];
        }
      }
      if (!closed) throw new CommandError(400, "SQLite policy rejected unterminated backtick identifier");
      tokens.push({ type: "ident", value: val });
      continue;
    }
    // Bracket identifier [...]
    if (ch === "[") {
      let val = "";
      i++;
      let closed = false;
      while (i < n) {
        if (s[i] === "]") {
          i++;
          closed = true;
          break;
        }
        val += s[i++];
      }
      if (!closed) throw new CommandError(400, "SQLite policy rejected unterminated bracket identifier");
      tokens.push({ type: "ident", value: val });
      continue;
    }
    // Word / keyword
    if (/[a-zA-Z_]/.test(ch)) {
      let val = "";
      while (i < n && /[a-zA-Z0-9_$]/.test(s[i])) val += s[i++];
      tokens.push({ type: "word", value: val, upper: val.toUpperCase() });
      continue;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      let val = "";
      while (i < n && /[0-9.eExXa-fA-F]/.test(s[i])) val += s[i++];
      tokens.push({ type: "number", value: val });
      continue;
    }
    // Punctuation / operator
    tokens.push({ type: "punct", value: ch });
    i++;
  }
  return tokens;
}

export function validateWorkspaceSql(sql) {
  const tokens = tokenizeSql(sql);
  if (tokens.length === 0) {
    throw new CommandError(400, "Provide SQL query string");
  }

  // Split into individual statements by semicolon
  const statements = [];
  let cur = [];
  for (const tok of tokens) {
    if (tok.type === "punct" && tok.value === ";") {
      if (cur.length > 0) statements.push(cur);
      cur = [];
    } else {
      cur.push(tok);
    }
  }
  if (cur.length > 0) statements.push(cur);

  if (statements.length === 0) {
    throw new CommandError(400, "Provide SQL query string");
  }
  if (statements.length > 20) {
    throw new CommandError(400, "Too many SQL statements in a single call (max 20)");
  }

  let allReads = true;

  for (const stmt of statements) {
    // Reject forbidden words anywhere (including inside CTEs, expressions, quoted function names)
    for (const tok of stmt) {
      const upper = tok.type === "word"
        ? tok.upper
        : (tok.type === "ident" ? tok.value.toUpperCase() : "");
      if (upper && FORBIDDEN_SQL_WORDS.has(upper)) {
        throw new CommandError(403, `SQLite workspace policy denied forbidden operation: ${upper}`);
      }
    }

    const first = stmt[0];
    if (first.type !== "word") {
      throw new CommandError(403, "SQLite workspace policy requires a valid allowlisted SQL keyword");
    }
    const kw = first.upper;

    if (kw === "SELECT" || kw === "WITH" || kw === "EXPLAIN") {
      // Read query — verify WITH/EXPLAIN doesn't wrap forbidden verbs (already checked globally)
      if (kw === "WITH" && !stmt.some((t) => t.type === "word" && ["SELECT", "INSERT", "UPDATE", "DELETE"].includes(t.upper))) {
        throw new CommandError(403, "SQLite policy rejected malformed WITH statement");
      }
      if (stmt.some((t) => t.type === "word" && ["INSERT", "UPDATE", "DELETE"].includes(t.upper))) {
        allReads = false;
      }
      continue;
    }

    if (kw === "PRAGMA") {
      // Allow ONLY strictly read-only introspection PRAGMAs without '=' assignment
      if (stmt.some((t) => t.type === "punct" && t.value === "=")) {
        throw new CommandError(403, "SQLite workspace policy denies PRAGMA write assignments");
      }
      let pIdx = 1;
      if (stmt[pIdx]?.type === "word" && stmt[pIdx].upper === "MAIN" && stmt[pIdx + 1]?.value === ".") {
        pIdx += 2;
      }
      const pNameTok = stmt[pIdx];
      const pName = (pNameTok?.type === "word" || pNameTok?.type === "ident") ? pNameTok.value.toLowerCase() : "";
      if (!ALLOWED_READONLY_PRAGMAS.has(pName)) {
        throw new CommandError(403, `SQLite workspace policy denied PRAGMA "${pName || "unknown"}"`);
      }
      continue;
    }

    if (kw === "INSERT" || kw === "REPLACE" || kw === "UPDATE" || kw === "DELETE") {
      allReads = false;
      continue;
    }

    if (kw === "CREATE") {
      allReads = false;
      let idx = 1;
      if (stmt[idx]?.type === "word" && ["TEMP", "TEMPORARY", "UNIQUE"].includes(stmt[idx].upper)) {
        idx += 1;
      }
      const objType = stmt[idx]?.type === "word" ? stmt[idx].upper : "";
      if (!["TABLE", "INDEX", "VIEW"].includes(objType)) {
        throw new CommandError(403, `SQLite workspace policy only permits CREATE TABLE/INDEX/VIEW (denied CREATE ${objType || "unknown"})`);
      }
      continue;
    }

    if (kw === "ALTER") {
      allReads = false;
      const objType = stmt[1]?.type === "word" ? stmt[1].upper : "";
      if (objType !== "TABLE") {
        throw new CommandError(403, `SQLite workspace policy only permits ALTER TABLE`);
      }
      continue;
    }

    if (kw === "DROP") {
      allReads = false;
      const objType = stmt[1]?.type === "word" ? stmt[1].upper : "";
      if (!["TABLE", "INDEX", "VIEW"].includes(objType)) {
        throw new CommandError(403, `SQLite workspace policy only permits DROP TABLE/INDEX/VIEW`);
      }
      continue;
    }

    if (kw === "BEGIN" || kw === "COMMIT" || kw === "END" || kw === "ROLLBACK") {
      allReads = false;
      continue;
    }

    throw new CommandError(403, `SQLite workspace policy denied statement starting with "${kw}"`);
  }

  return {
    statementCount: statements.length,
    isRead: allReads && statements.length === 1
  };
}

function sanitizeRelFilePath(raw) {
  const cleaned = String(raw || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || cleaned.includes("..") || /^[a-zA-Z]:/.test(cleaned)) {
    throw new CommandError(400, `Unsafe web workspace path: ${raw}`);
  }
  const lower = cleaned.toLowerCase();
  const base = path.posix.basename(lower);
  if (
    base.startsWith(".") ||
    base.endsWith(".db") ||
    base.endsWith(".db-wal") ||
    base.endsWith(".db-shm") ||
    base.endsWith(".sqlite") ||
    base === "_qa_ledger.json" ||
    base === "_workspace.json"
  ) {
    throw new CommandError(403, `Protected workspace filename cannot be written via webapp_write_file: ${raw}`);
  }
  return cleaned;
}

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256FileOrMissing(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return "MISSING";
    return sha256Buf(fs.readFileSync(filePath));
  } catch {
    return "MISSING";
  }
}

export class StudioWorkspaceManager {
  constructor({ projectsDir, assetsDir = null, cutscenesDir = null, session = null } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.assetsDir = assetsDir ? path.resolve(assetsDir) : null;
    this.cutscenesDir = cutscenesDir ? path.resolve(cutscenesDir) : path.join(this.projectsDir, "_cutscenes");
    this.session = session || null;
    this.stateFile = path.join(this.projectsDir, "_workspace.json");
    this.webAppDir = path.join(this.projectsDir, "_webapp");
    this.dbFile = path.join(this.webAppDir, "app.db");
    this._gateAuthority = Symbol("gamecraft.gate.authority");
    this._authorityBound = false;
    this.state = this._loadOrDefault();
    this._ensureStarterWebApp();
  }

  /**
   * Issued once at server boot to the independent QaGateSuite instance.
   * Never exposed over HTTP, CommandRegistry, or Brain tools.
   */
  claimGateAuthority() {
    if (this._authorityBound) {
      throw new Error("Gate authority has already been bound");
    }
    this._authorityBound = true;
    return this._gateAuthority;
  }

  _defaultStepsForLane(laneId) {
    const lane = WORKSPACE_LANES[laneId] || WORKSPACE_LANES.game;
    return lane.defaultSteps.map((s, idx) => ({
      ...s,
      status: idx === 0 ? "in_progress" : "pending",
      verdict: "NOT_RUN",
      notes: "",
      artifactRef: "",
      qaPassed: null,
      receiptId: null,
      artifactSha256: null,
      artifactHashes: null,
      checkedAt: null,
      updatedAt: null
    }));
  }

  _loadOrDefault() {
    if (fs.existsSync(this.stateFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
        const laneId = WORKSPACE_LANES[raw.lane] ? raw.lane : "game";
        const viewportMode = VALID_VIEWPORT_MODES.includes(raw.viewportMode)
          ? raw.viewportMode
          : WORKSPACE_LANES[laneId].defaultViewport;
        return {
          lane: laneId,
          viewportMode,
          viewportTarget: raw.viewportTarget || null,
          steps: Array.isArray(raw.steps) && raw.steps.length ? raw.steps : this._defaultStepsForLane(laneId),
          updatedAt: raw.updatedAt || new Date().toISOString()
        };
      } catch {
        // Fall through to clean default
      }
    }
    return {
      lane: "game",
      viewportMode: "game",
      viewportTarget: null,
      steps: this._defaultStepsForLane("game"),
      updatedAt: new Date().toISOString()
    };
  }

  _save() {
    fs.mkdirSync(this.projectsDir, { recursive: true });
    this.state.updatedAt = new Date().toISOString();
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2), "utf8");
  }

  _ensureStarterWebApp() {
    fs.mkdirSync(this.webAppDir, { recursive: true });
    const idx = path.join(this.webAppDir, "index.html");
    if (!fs.existsSync(idx)) {
      fs.writeFileSync(idx, STARTER_WEBAPP_HTML, "utf8");
    }
  }

  computeHashForKey(key) {
    if (key === "scene") {
      const json = JSON.stringify(this.session?.world?.toJSON?.() || {});
      return sha256Buf(Buffer.from(json, "utf8"));
    }
    if (key === "design_md") {
      return sha256Buf(Buffer.from(String(this.session?.designMd || ""), "utf8"));
    }
    if (key === "web_tree") {
      const files = this.listWebFiles().filter((f) => !f.path.endsWith(".db"));
      const lines = files.map((f) => `${f.path}:${sha256FileOrMissing(path.join(this.webAppDir, f.path))}`);
      return sha256Buf(Buffer.from(lines.join("\n"), "utf8"));
    }
    if (key === "db") {
      const mainH = sha256FileOrMissing(this.dbFile);
      const walH = sha256FileOrMissing(`${this.dbFile}-wal`);
      return sha256Buf(Buffer.from(`${mainH}|${walH}`, "utf8"));
    }
    if (key === "cutscenes_tree") {
      if (!fs.existsSync(this.cutscenesDir)) return "MISSING";
      const files = fs.readdirSync(this.cutscenesDir).filter((f) => f.endsWith(".html")).sort();
      const lines = files.map((f) => `${f}:${sha256FileOrMissing(path.join(this.cutscenesDir, f))}`);
      return files.length ? sha256Buf(Buffer.from(lines.join("\n"), "utf8")) : "MISSING";
    }
    if (key === "artifacts_tree") {
      const arts = this.listArtifacts();
      const lines = arts.map((a) => `${a.name}:${sha256FileOrMissing(path.join(this.assetsDir || "", a.name))}`);
      return arts.length ? sha256Buf(Buffer.from(lines.join("\n"), "utf8")) : "MISSING";
    }
    if (key.startsWith("file:")) {
      return sha256FileOrMissing(key.slice(5));
    }
    return "UNKNOWN";
  }

  invalidateStaleSteps(reason = "artifact_modified") {
    let changed = false;
    for (const step of this.state.steps) {
      if (step.verdict !== "PASS" || !step.artifactHashes || typeof step.artifactHashes !== "object") {
        continue;
      }
      const entries = Object.entries(step.artifactHashes);
      if (entries.length === 0) continue;
      let mismatch = false;
      for (const [k, prevHash] of entries) {
        const nowHash = this.computeHashForKey(k);
        if (nowHash !== prevHash) {
          mismatch = true;
          break;
        }
      }
      if (mismatch) {
        step.verdict = "STALE";
        step.status = "stale";
        step.qaPassed = null;
        step.notes = `Artifact changed (${reason}) after QA pass; re-run gatekeeper QA.`;
        step.updatedAt = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) {
      this._save();
      this.session?.broadcast?.("workflow_updated", { lane: this.state.lane, steps: this.state.steps, reason });
    }
    return changed;
  }

  getState() {
    this.invalidateStaleSteps("freshness_check");
    const laneMeta = WORKSPACE_LANES[this.state.lane] || WORKSPACE_LANES.game;
    return {
      ...this.state,
      laneMeta,
      webPreviewUrl: "/workspace-preview/",
      webFiles: this.listWebFiles(),
      artifacts: this.listArtifacts()
    };
  }

  setLane(laneId, { resetSteps = true, switchViewport = true } = {}) {
    const lane = WORKSPACE_LANES[String(laneId || "").trim()];
    if (!lane) {
      throw new CommandError(400, `Unknown workspace lane: ${laneId}. Valid: ${Object.keys(WORKSPACE_LANES).join(", ")}`);
    }
    this.state.lane = lane.id;
    if (switchViewport) {
      this.state.viewportMode = lane.defaultViewport;
    }
    if (resetSteps) {
      this.state.steps = this._defaultStepsForLane(lane.id);
    }
    this._save();
    const out = this.getState();
    this.session?.broadcast?.("workspace_changed", out);
    return out;
  }

  setViewportMode(mode, target = null, source = "agent") {
    const clean = String(mode || "").trim();
    if (!VALID_VIEWPORT_MODES.includes(clean)) {
      throw new CommandError(400, `Unknown viewport mode: ${mode}. Valid: ${VALID_VIEWPORT_MODES.join(", ")}`);
    }
    this.state.viewportMode = clean;
    if (target !== undefined) {
      this.state.viewportTarget = target;
    }
    this._save();
    const out = this.getState();
    this.session?.broadcast?.("viewport_changed", {
      viewportMode: out.viewportMode,
      viewportTarget: out.viewportTarget,
      source
    });
    return out;
  }

  setSteps(steps) {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new CommandError(400, "Provide a non-empty steps array");
    }
    for (const s of steps) {
      if (
        s?.qaPassed !== undefined ||
        s?.verdict !== undefined ||
        s?.receiptId !== undefined ||
        (s?.status && !WORKER_ALLOWED_STEP_STATUSES.includes(s.status))
      ) {
        throw new CommandError(403, "Forbidden: workers cannot assign QA verdicts or passed/failed status; only the independent gate engine can issue verdicts.");
      }
    }
    this.state.steps = steps.slice(0, 30).map((s, idx) => ({
      id: String(s.id || `step_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48),
      title: String(s.title || `Step ${idx + 1}`).slice(0, 120),
      toolHint: String(s.toolHint || "").slice(0, 80),
      qaGate: String(s.qaGate || "").slice(0, 48),
      guidance: String(s.guidance || "").slice(0, 600),
      status: WORKER_ALLOWED_STEP_STATUSES.includes(s.status)
        ? s.status
        : (idx === 0 ? "in_progress" : "pending"),
      verdict: "NOT_RUN",
      notes: String(s.notes || "").slice(0, 400),
      artifactRef: String(s.artifactRef || "").slice(0, 200),
      qaPassed: null,
      receiptId: null,
      artifactSha256: null,
      artifactHashes: null,
      checkedAt: null,
      updatedAt: new Date().toISOString()
    }));
    this._save();
    const out = this.getState();
    this.session?.broadcast?.("workflow_updated", { lane: out.lane, steps: out.steps });
    return out;
  }

  /**
   * Worker-accessible step update: workers may ONLY submit artifacts/notes and
   * transition between pending, in_progress, and ready_for_qa.
   * Any attempt to supply qaPassed, verdict, receiptId, or passed/failed status is REFUSED (403).
   */
  updateStep(stepId, patch = {}) {
    if (
      patch.qaPassed !== undefined ||
      patch.verdict !== undefined ||
      patch.receiptId !== undefined ||
      (patch.status !== undefined && !WORKER_ALLOWED_STEP_STATUSES.includes(patch.status))
    ) {
      throw new CommandError(
        403,
        "Forbidden: workers cannot mark workflow steps as QA-passed or assign verdicts. Submit status='ready_for_qa' and run the independent gate engine instead."
      );
    }
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx === -1) {
      throw new CommandError(404, `Workflow step not found: ${stepId}`);
    }
    const step = this.state.steps[idx];
    if (patch.status && WORKER_ALLOWED_STEP_STATUSES.includes(patch.status)) {
      step.status = patch.status;
      if (patch.status === "in_progress" || patch.status === "pending") {
        // Reopening clears any old pass until re-verified
        if (step.verdict === "PASS") {
          step.verdict = "STALE";
          step.qaPassed = null;
        }
      }
    }
    if (typeof patch.notes === "string") step.notes = patch.notes.slice(0, 400);
    if (typeof patch.guidance === "string") step.guidance = patch.guidance.slice(0, 600);
    if (typeof patch.artifactRef === "string") step.artifactRef = patch.artifactRef.slice(0, 200);
    step.updatedAt = new Date().toISOString();

    this._save();
    const out = this.getState();
    this.session?.broadcast?.("workflow_updated", { lane: out.lane, steps: out.steps, changedId: stepId });
    return out;
  }

  /**
   * Gatekeeper-only verdict writer. Requires the private Symbol claimed by QaGateSuite.
   */
  applyGateVerdict(authorityToken, stepId, receipt) {
    if (!authorityToken || authorityToken !== this._gateAuthority) {
      throw new CommandError(403, "Forbidden: invalid gatekeeper authority");
    }
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx === -1) {
      throw new CommandError(404, `Workflow step not found: ${stepId}`);
    }
    const verdict = VALID_VERDICTS.includes(receipt?.verdict) ? receipt.verdict : "FAIL";
    const step = this.state.steps[idx];
    step.verdict = verdict;
    step.status = verdictToStepStatus(verdict);
    step.qaPassed = verdict === "PASS" ? true : (verdict === "FAIL" ? false : null);
    step.receiptId = receipt.receipt_id || receipt.id || null;
    step.artifactSha256 = receipt.artifact_sha256 || null;
    step.artifactHashes = receipt.artifact_hashes || null;
    step.checkedAt = receipt.checked_at || new Date().toISOString();
    step.notes = String(receipt.summary || "").slice(0, 400);
    step.updatedAt = new Date().toISOString();

    // Auto-advance next pending step ONLY on verified gatekeeper PASS
    if (verdict === "PASS" && idx + 1 < this.state.steps.length && this.state.steps[idx + 1].status === "pending") {
      this.state.steps[idx + 1].status = "in_progress";
    }

    this._save();
    const out = this.getState();
    this.session?.broadcast?.("workflow_updated", { lane: out.lane, steps: out.steps, changedId: stepId, receiptId: step.receiptId });
    return out;
  }

  writeWebFile(relPath, content) {
    this._ensureStarterWebApp();
    const clean = sanitizeRelFilePath(relPath);
    const full = path.resolve(this.webAppDir, clean);
    if (full !== this.webAppDir && !full.startsWith(this.webAppDir + path.sep)) {
      throw new CommandError(400, `Path escapes web workspace: ${relPath}`);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(content ?? ""), "utf8");
    const info = { path: clean, bytes: Buffer.byteLength(String(content ?? ""), "utf8"), previewUrl: `/workspace-preview/${clean}` };
    this.invalidateStaleSteps(`webapp_write:${clean}`);
    this.session?.broadcast?.("webapp_updated", info);
    return info;
  }

  listWebFiles() {
    if (!fs.existsSync(this.webAppDir)) return [];
    const results = [];
    const walk = (dir, prefix = "") => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name.endsWith(".db") || entry.name.endsWith(".db-wal") || entry.name.endsWith(".db-shm")) continue;
        const full = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (entry.isFile()) {
          const st = fs.statSync(full);
          results.push({ path: rel, bytes: st.size, previewUrl: `/workspace-preview/${rel}` });
        }
      }
    };
    walk(this.webAppDir);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  listArtifacts() {
    const results = [];
    const scanDir = (dir, urlPrefix, source) => {
      if (!dir || !fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
        const ext = path.extname(entry.name).toLowerCase();
        let kind = null;
        if ([".stl", ".obj", ".glb", ".gltf"].includes(ext)) kind = "model3d";
        else if ([".svg", ".png", ".webp", ".dxf", ".pdf"].includes(ext)) kind = "sheet2d";
        else if ([".wav", ".mp3", ".ogg"].includes(ext)) kind = "audio";
        else if (ext === ".html") kind = "web";
        if (!kind) continue;
        const st = fs.statSync(path.join(dir, entry.name));
        results.push({
          name: entry.name,
          ext,
          kind,
          source,
          bytes: st.size,
          url: `${urlPrefix}/${encodeURIComponent(entry.name)}`
        });
      }
    };
    scanDir(this.assetsDir, "/api/workspace-artifacts", "assets");
    return results;
  }

  async queryDatabase(sql, params = []) {
    const cleanSql = String(sql || "").trim();
    const validated = validateWorkspaceSql(cleanSql);

    const sqlite = await getSqliteModule();
    if (!sqlite?.DatabaseSync) {
      throw new CommandError(503, "Built-in node:sqlite module is unavailable in this Node runtime");
    }
    this._ensureStarterWebApp();
    const expectedDbPath = path.resolve(this.dbFile);
    const db = new sqlite.DatabaseSync(expectedDbPath, { allowExtension: false, defensive: true });
    try {
      // Node 24.10+ native SQLite authorizer defense-in-depth when available
      if (typeof db.setAuthorizer === "function") {
        db.setAuthorizer((actionCode, arg1) => {
          // SQLITE_ATTACH = 24, SQLITE_DETACH = 25, SQLITE_PRAGMA = 19, SQLITE_FUNCTION = 31
          if (actionCode === 24 || actionCode === 25) return 1; // SQLITE_DENY
          if (actionCode === 19 && !ALLOWED_READONLY_PRAGMAS.has(String(arg1 || "").toLowerCase())) return 1;
          if (actionCode === 31 && String(arg1 || "").toLowerCase() === "load_extension") return 1;
          return 0; // SQLITE_OK
        });
      }

      const isRead = validated.isRead;
      let rows = [];
      let changes = 0;
      let lastInsertRowid = null;

      if (isRead) {
        const stmt = db.prepare(cleanSql);
        rows = Array.isArray(params) && params.length ? stmt.all(...params) : stmt.all();
      } else if (Array.isArray(params) && params.length > 0 && validated.statementCount === 1) {
        const stmt = db.prepare(cleanSql);
        const info = stmt.run(...params);
        changes = Number(info?.changes || 0);
        lastInsertRowid = info?.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null;
      } else {
        db.exec(cleanSql);
      }

      // Defense-in-depth: assert only authorized project DB is attached
      const dbList = db.prepare("PRAGMA database_list").all();
      for (const entry of dbList) {
        if (entry.name !== "main" && entry.name !== "temp") {
          throw new CommandError(403, `Unauthorized attached database detected: ${entry.name}`);
        }
        if (entry.file && path.resolve(entry.file) !== expectedDbPath) {
          throw new CommandError(403, "Database escaped authorized project storage");
        }
      }

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => r.name);

      const columns = rows.length > 0 && typeof rows[0] === "object" && rows[0] !== null ? Object.keys(rows[0]) : [];
      if (!isRead) {
        this.invalidateStaleSteps("db_mutated");
      }
      this.session?.broadcast?.("db_updated", { tables, rowCount: rows.length });
      return {
        ok: true,
        dbFile: this.dbFile,
        isRead,
        columns,
        rows: rows.slice(0, 500),
        rowCount: rows.length,
        changes,
        lastInsertRowid,
        tables
      };
    } catch (err) {
      if (err instanceof CommandError) throw err;
      throw new CommandError(400, `SQLite error: ${err.message}`);
    } finally {
      db.close();
    }
  }

  async listDbTables() {
    const sqlite = await getSqliteModule();
    if (!sqlite?.DatabaseSync || !fs.existsSync(this.dbFile)) {
      return { available: Boolean(sqlite?.DatabaseSync), tables: [] };
    }
    const db = new sqlite.DatabaseSync(this.dbFile, { allowExtension: false, defensive: true });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => {
          const countRow = db.prepare(`SELECT COUNT(*) AS c FROM "${String(r.name).replace(/"/g, '""')}"`).get();
          return { name: r.name, rows: Number(countRow?.c || 0) };
        });
      return { available: true, tables };
    } finally {
      db.close();
    }
  }
}

export function registerWorkspaceActions(registry, workspace) {
  if (!workspace) return;

  registry.register({
    name: "workspace_list",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List all 6 modular studio workspace lanes (game, web-db, fab-3d, print-pod, media, all-in-one) and valid center viewport modes.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      lanes: Object.values(WORKSPACE_LANES),
      viewportModes: VALID_VIEWPORT_MODES
    })
  });

  registry.register({
    name: "workspace_get",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Return active workspace lane, center viewport mode, guided workflow steps, web workspace files, and detected 3D/2D artifacts.",
    inputSchema: { type: "object", properties: {} },
    handler: async () => ({
      ...workspace.getState(),
      database: await workspace.listDbTables()
    })
  });

  registry.register({
    name: "workspace_set",
    roles: ["builder", "admin"],
    description: "Switch the studio workspace lane (game, web-db, fab-3d, print-pod, media, all-in-one) and optionally reset guided workflow steps and center viewport mode.",
    inputSchema: {
      type: "object",
      required: ["lane"],
      properties: {
        lane: { type: "string", enum: Object.keys(WORKSPACE_LANES) },
        resetSteps: { type: "boolean" },
        switchViewport: { type: "boolean" }
      }
    },
    handler: (params) => workspace.setLane(params.lane, {
      resetSteps: params.resetSteps !== false,
      switchViewport: params.switchViewport !== false
    })
  });

  registry.register({
    name: "viewport_set_mode",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Switch the center viewport mode (game, model3d, sheet2d, web, media, wasm) and optional target URL or WASM app id.",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: VALID_VIEWPORT_MODES },
        target: { type: "object" },
        source: { type: "string" }
      }
    },
    handler: (params) => workspace.setViewportMode(params.mode, params.target, params.source || "agent")
  });

  registry.register({
    name: "workflow_set_steps",
    roles: ["builder", "admin"],
    description: "Define a custom guided step-by-step checklist with human guidance, tool hints, and QA gate names. Workers cannot assign QA verdicts.",
    inputSchema: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: { type: "array", items: { type: "object" } }
      }
    },
    handler: (params) => workspace.setSteps(params.steps)
  });

  registry.register({
    name: "workflow_update_step",
    roles: ["builder", "admin"],
    description: "Submit worker progress (pending, in_progress, ready_for_qa), notes, or artifactRef for a step. QA verdicts can ONLY be assigned by the independent gate engine.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["pending", "in_progress", "ready_for_qa"] },
        notes: { type: "string" },
        guidance: { type: "string" },
        artifactRef: { type: "string" }
      }
    },
    handler: (params) => workspace.updateStep(params.id, params)
  });

  registry.register({
    name: "webapp_write_file",
    roles: ["builder", "admin"],
    description: "Write a sandboxed HTML, CSS, JS, JSON, or SQL file into the live Web/DB preview workspace.",
    inputSchema: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: { type: "string" },
        content: { type: "string" }
      }
    },
    handler: (params) => workspace.writeWebFile(params.path, params.content)
  });

  registry.register({
    name: "webapp_list_files",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "List files in the live Web/DB preview workspace.",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({ previewUrl: "/workspace-preview/", files: workspace.listWebFiles() })
  });

  registry.register({
    name: "db_query",
    roles: ["builder", "admin"],
    description: "Execute allowlisted relational SQL (SELECT, WITH, INSERT, UPDATE, DELETE, CREATE/ALTER/DROP TABLE|INDEX|VIEW, read-only introspection PRAGMA) against the authorized project SQLite database.",
    inputSchema: {
      type: "object",
      required: ["sql"],
      properties: {
        sql: { type: "string" },
        params: { type: "array" }
      }
    },
    handler: (params) => workspace.queryDatabase(params.sql, params.params || [])
  });
}
