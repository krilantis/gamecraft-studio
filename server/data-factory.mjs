/**
 * GameCraft Studio — Clean Synthetic Data Factory & Verified Skill Packager.
 *
 * Turns normal Studio sessions (human, Brain Proxy, Paste Bridge) and headless
 * teacher-model rollouts (e.g., NVIDIA Nemotron over OpenAI-compatible NIM API)
 * into clean, secret-scrubbed, QA-verified training bundles:
 *   - sft_pass.jsonl    (multi-turn tool-call conversations with final PASS receipt only)
 *   - dpo_repairs.jsonl (contrastive QA FAIL -> QA PASS repair pairs)
 *   - skills/           (distilled reusable Agent Skill recipes + index.json)
 *   - manifest.json     (provenance, teacher model/license breakdown, dedup counts)
 *   - SHA256SUMS.txt    (integrity checksums for every packaged file)
 *
 * Zero npm dependencies; pure Node.js v22 ESM.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CommandError } from "./command-registry.mjs";

export const DATA_FACTORY_SCHEMA_VERSION = 1;

const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|nvapi|ghp|gho|ghu|github_pat)_[A-Za-z0-9_-]{8,}\b/g,
  /\/preview-box\/[a-f0-9]{16,}\//gi,
  /gamecraft_session=[^;\s"']+/gi,
  /code=[a-f0-9]{16,}/gi
];

const HOST_PATH_RE = /(?:\/home\/[^/\s"']+|[A-Z]:\\Users\\[^\\\s"']+|\/tmp\/gamecraft-[^\s/"']+)/g;

export const DEFAULT_TASK_SEEDS = Object.freeze([
  {
    id: "web_bookmark_tracker",
    lane: "web-db",
    requiredGate: "web_responsive",
    goal: "Create a responsive mobile-first bookmark tracker in index.html (360/720/1280px clean, zero horizontal overflow) and a bookmarks table in SQLite via db_query, then mark steps ready_for_qa.",
    setupCalls: []
  },
  {
    id: "web_fix_mobile_overflow",
    lane: "web-db",
    requiredGate: "web_responsive",
    goal: "Fix the 5000px horizontal mobile overflow bug in index.html so all viewports (360/720/1280px) have 0px overflow, then submit ui and qa steps as ready_for_qa.",
    setupCalls: [
      {
        action: "webapp_write_file",
        params: {
          path: "index.html",
          content: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>.broken{width:5000px;height:40px;background:#e11d48;}</style></head><body><h1>Broken Card</h1><div class="broken">Overflow</div></body></html>'
        }
      }
    ]
  },
  {
    id: "db_inventory_schema",
    lane: "web-db",
    requiredGate: "db_schema",
    goal: "Create normalized SQLite tables items and categories with a foreign key and seed 3 valid rows using db_query, then submit schema step ready_for_qa.",
    setupCalls: []
  },
  {
    id: "game_coin_collectible_fix",
    lane: "game",
    requiredGate: "game_playtest",
    goal: "Load the platformer template, add a collectible gem entity with a safe onCollide script that awards +10 score, verify with step(30), and mark playtest ready_for_qa.",
    setupCalls: []
  },
  {
    id: "media_trailer_cutscene",
    lane: "media",
    requiredGate: "cutscene_ready",
    goal: "Set DESIGN.md with a 3-color hex palette and build a 3-beat procedural cutscene using cutscene_build, then mark visuals ready_for_qa.",
    setupCalls: []
  }
]);

function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function slugify(str) {
  return String(str || "skill")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "skill";
}

function atomicWrite(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

export function scrubSecrets(value, extraSecrets = [], depth = 0) {
  if (depth > 16) return "[MAX_DEPTH]";
  if (typeof value === "string") {
    let out = value;
    for (const secret of extraSecrets) {
      if (secret && typeof secret === "string" && secret.length >= 6) {
        out = out.split(secret).join("[REDACTED_SECRET]");
      }
    }
    for (const re of SECRET_PATTERNS) {
      out = out.replace(re, "[REDACTED]");
    }
    out = out.replace(HOST_PATH_RE, "[WORKSPACE_PATH]");
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item, extraSecrets, depth + 1));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(token|api_?key|authorization|password|secret|cookie|brain_?key)$/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = scrubSecrets(v, extraSecrets, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function compactForRecord(obj, maxChars = 6000) {
  const s = JSON.stringify(obj);
  if (s.length <= maxChars) return obj;
  return { truncated: true, preview: `${s.slice(0, maxChars)}...` };
}

function buildSkillMarkdown(episode) {
  const actions = [];
  for (const round of episode.rounds || []) {
    for (const step of round.steps || []) {
      if (step.ok && step.action) {
        actions.push({ action: step.action, params: step.params || {} });
      }
    }
  }
  const uniqueTools = [...new Set(actions.map((a) => a.action))];
  const lines = [
    `---`,
    `name: ${slugify(`${episode.lane}_${episode.task_id || episode.episode_id}`)}`,
    `lane: ${episode.lane}`,
    `verified_gate: ${episode.required_gate || episode.final_receipt?.gate_id || "unknown"}`,
    `receipt_id: ${episode.final_receipt?.receipt_id || "none"}`,
    `teacher_model: ${episode.teacher_model || "human"}`,
    `teacher_license: ${episode.teacher_license || "unspecified"}`,
    `---`,
    ``,
    `# Skill: ${episode.goal || episode.task_id}`,
    ``,
    `## Verified Tool Chain (${actions.length} call(s))`,
    `Tools used: ${uniqueTools.map((t) => `\`${t}\``).join(", ") || "none"}`,
    ``
  ];
  actions.slice(0, 20).forEach((call, idx) => {
    const paramSummary = JSON.stringify(call.params || {}).slice(0, 240);
    lines.push(`${idx + 1}. \`${call.action}\` — \`${paramSummary}\``);
  });
  lines.push(
    ``,
    `## Verification Receipt`,
    `- Gate: \`${episode.final_receipt?.gate_id || episode.required_gate || "qa"}\``,
    `- Verdict: **${episode.final_verdict}**`,
    `- Rulebook SHA-256: \`${episode.final_receipt?.rulebook_sha256 || "n/a"}\``,
    `- Summary: ${episode.final_receipt?.summary || "Passed independent QA gate."}`
  );
  return lines.join("\n") + "\n";
}

export class DataFactory {
  constructor({
    projectsDir,
    registry = null,
    qaSuite = null,
    workspace = null,
    session = null,
    getRedactedSecrets = () => [],
    createIsolatedServer = null
  } = {}) {
    this.projectsDir = path.resolve(projectsDir);
    this.registry = registry;
    this.qaSuite = qaSuite;
    this.workspace = workspace;
    this.session = session;
    this.getRedactedSecrets = getRedactedSecrets;
    this.createIsolatedServer = createIsolatedServer;

    // Protected hidden directory (blocked from project/web/db worker APIs)
    this.rootDir = path.join(this.projectsDir, ".data-factory");
    this.episodesDir = path.join(this.rootDir, "episodes");
    this.bundlesDir = path.join(this.rootDir, "bundles");

    this.activeRecording = null;
    this._unsubRegistry = null;
    this._unsubQa = null;

    if (this.registry && typeof this.registry.addObserver === "function") {
      this._unsubRegistry = this.registry.addObserver((ev) => this._onCommandExecuted(ev));
    }
    if (this.qaSuite && typeof this.qaSuite.addReceiptObserver === "function") {
      this._unsubQa = this.qaSuite.addReceiptObserver((receipt) => this._onQaReceipt(receipt));
    }
  }

  close() {
    this._unsubRegistry?.();
    this._unsubQa?.();
  }

  _secretsList() {
    const raw = typeof this.getRedactedSecrets === "function" ? this.getRedactedSecrets() : [];
    return [this.projectsDir, ...raw].filter((s) => typeof s === "string" && s.length >= 6);
  }

  _onCommandExecuted(ev) {
    if (!this.activeRecording) return;
    if (String(ev.action || "").startsWith("data_factory_")) return;
    const secrets = this._secretsList();
    const currentRound = this.activeRecording.rounds[this.activeRecording.rounds.length - 1];
    currentRound.steps.push({
      ts: ev.ts,
      action: ev.action,
      role: ev.role,
      ok: Boolean(ev.ok),
      params: compactForRecord(scrubSecrets(ev.params || {}, secrets), 4000),
      result: ev.ok ? compactForRecord(scrubSecrets(ev.result ?? null, secrets), 4000) : null,
      error: ev.ok ? null : scrubSecrets(String(ev.error || "Command failed"), secrets),
      durationMs: ev.durationMs || 0
    });
  }

  _onQaReceipt(receipt) {
    if (!this.activeRecording) return;
    const secrets = this._secretsList();
    const cleanReceipt = scrubSecrets(receipt, secrets);
    const currentRound = this.activeRecording.rounds[this.activeRecording.rounds.length - 1];
    currentRound.qa_receipt = cleanReceipt;
    this.activeRecording.receipts.push(cleanReceipt);
    if (cleanReceipt.verdict === "FAIL") {
      // Open a fresh repair round so subsequent builder calls become a contrastive FAIL -> PASS pair
      this.activeRecording.rounds.push({
        round: this.activeRecording.rounds.length + 1,
        prompt: `QA gate "${cleanReceipt.gate_id}" failed: ${(cleanReceipt.findings || []).join("; ")}. Fix the issues and resubmit.`,
        steps: [],
        qa_receipt: null
      });
    }
  }

  startRecording({
    goal = "Interactive Studio session",
    lane = null,
    requiredGate = null,
    teacherModel = "human-or-session",
    teacherLicense = "self-authored",
    taskId = null
  } = {}) {
    if (this.activeRecording) {
      throw new CommandError(409, `Recording already active (${this.activeRecording.episode_id}); stop it first.`);
    }
    const activeLane = lane || this.workspace?.state?.lane || "game";
    const id = `ep_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    this.activeRecording = {
      schema_version: DATA_FACTORY_SCHEMA_VERSION,
      episode_id: id,
      task_id: taskId || id,
      source: "live_session",
      lane: activeLane,
      goal: String(goal || "Interactive Studio session").slice(0, 600),
      required_gate: requiredGate || null,
      teacher_model: String(teacherModel || "human-or-session").slice(0, 120),
      teacher_license: String(teacherLicense || "self-authored").slice(0, 120),
      started_at: new Date().toISOString(),
      receipts: [],
      rounds: [
        {
          round: 1,
          prompt: String(goal || "Interactive Studio session").slice(0, 600),
          steps: [],
          qa_receipt: null
        }
      ]
    };
    this.session?.broadcast?.("data_factory_updated", this.getStatus());
    return { recording: true, episode_id: id, lane: activeLane };
  }

  stopRecording({ discard = false } = {}) {
    if (!this.activeRecording) {
      return { recording: false, saved: false, episode: null };
    }
    const ep = this.activeRecording;
    this.activeRecording = null;
    if (discard) {
      this.session?.broadcast?.("data_factory_updated", this.getStatus());
      return { recording: false, saved: false, discarded: true, episode_id: ep.episode_id };
    }
    const finalized = this.saveEpisode(ep);
    this.session?.broadcast?.("data_factory_updated", this.getStatus());
    return { recording: false, saved: true, episode: finalized };
  }

  saveEpisode(rawEpisode) {
    fs.mkdirSync(this.episodesDir, { recursive: true });
    const secrets = this._secretsList();
    const cleaned = scrubSecrets(rawEpisode, secrets);

    // Drop trailing empty repair round with no steps and no receipt
    const rounds = (cleaned.rounds || []).filter((r, idx) => idx === 0 || (r.steps && r.steps.length > 0) || r.qa_receipt);
    const receipts = cleaned.receipts || rounds.map((r) => r.qa_receipt).filter(Boolean);
    const finalReceipt = cleaned.final_receipt || receipts[receipts.length - 1] || null;
    const initialReceipt = receipts[0] || finalReceipt || null;

    const initialVerdict = initialReceipt?.verdict || "NOT_RUN";
    const finalVerdict = finalReceipt?.verdict || "NOT_RUN";
    const hadRepair = Boolean(
      rounds.some((r) => r.qa_receipt?.verdict === "FAIL") &&
      finalVerdict === "PASS"
    );

    const canonicalPayload = {
      lane: cleaned.lane,
      goal: cleaned.goal,
      required_gate: cleaned.required_gate || finalReceipt?.gate_id || null,
      rounds: rounds.map((r) => ({
        steps: (r.steps || []).map((s) => ({ action: s.action, params: s.params, ok: s.ok })),
        verdict: r.qa_receipt?.verdict || null
      }))
    };
    const contentSha256 = sha256Text(JSON.stringify(canonicalPayload));

    const finalized = {
      schema_version: DATA_FACTORY_SCHEMA_VERSION,
      episode_id: cleaned.episode_id || `ep_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`,
      task_id: cleaned.task_id || cleaned.episode_id || "task",
      source: cleaned.source || "batch",
      lane: cleaned.lane || "game",
      goal: cleaned.goal || "",
      required_gate: cleaned.required_gate || finalReceipt?.gate_id || null,
      teacher_model: cleaned.teacher_model || "unknown",
      teacher_license: cleaned.teacher_license || "unspecified",
      started_at: cleaned.started_at || new Date().toISOString(),
      completed_at: new Date().toISOString(),
      initial_verdict: initialVerdict,
      final_verdict: finalVerdict,
      had_repair: hadRepair,
      total_calls: rounds.reduce((acc, r) => acc + (r.steps?.length || 0), 0),
      rounds,
      final_receipt: finalReceipt,
      content_sha256: contentSha256
    };

    const filePath = path.join(this.episodesDir, `${finalized.episode_id}.json`);
    atomicWrite(filePath, JSON.stringify(finalized, null, 2));
    return finalized;
  }

  listEpisodes() {
    if (!fs.existsSync(this.episodesDir)) return [];
    const files = fs.readdirSync(this.episodesDir).filter((f) => f.endsWith(".json")).sort();
    const out = [];
    for (const f of files) {
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.episodesDir, f), "utf8")));
      } catch {
        // Skip corrupt episode file
      }
    }
    return out;
  }

  getStatus() {
    const episodes = this.listEpisodes();
    const passed = episodes.filter((e) => e.final_verdict === "PASS").length;
    const failed = episodes.filter((e) => e.final_verdict === "FAIL").length;
    const repairs = episodes.filter((e) => e.had_repair).length;
    const notRun = episodes.filter((e) => !["PASS", "FAIL"].includes(e.final_verdict)).length;
    const bundles = fs.existsSync(this.bundlesDir)
      ? fs.readdirSync(this.bundlesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
      : [];
    return {
      schema_version: DATA_FACTORY_SCHEMA_VERSION,
      recording: Boolean(this.activeRecording),
      activeEpisodeId: this.activeRecording?.episode_id || null,
      totalEpisodes: episodes.length,
      passedEpisodes: passed,
      failedEpisodes: failed,
      repairPairs: repairs,
      unverifiedEpisodes: notRun,
      defaultSeedCount: DEFAULT_TASK_SEEDS.length,
      bundles
    };
  }

  packageBundle({
    bundleName = null,
    outDir = null,
    includeSkills = true,
    requirePass = true
  } = {}) {
    const episodes = this.listEpisodes();
    const cleanName = bundleName
      ? slugify(bundleName)
      : `bundle_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
    const targetDir = outDir ? path.resolve(outDir) : path.join(this.bundlesDir, cleanName);
    fs.mkdirSync(targetDir, { recursive: true });

    const seenHashes = new Set();
    const sftRows = [];
    const dpoRows = [];
    const skillsIndex = [];
    const licenseCounts = {};
    const teacherCounts = {};
    const rulebooks = new Set();

    let skippedUnverified = 0;
    let skippedDuplicate = 0;

    for (const ep of episodes) {
      if (requirePass && ep.final_verdict !== "PASS") {
        skippedUnverified += 1;
        continue;
      }
      if (ep.final_verdict === "STALE" || ep.final_verdict === "NOT_RUN") {
        skippedUnverified += 1;
        continue;
      }
      if (seenHashes.has(ep.content_sha256)) {
        skippedDuplicate += 1;
        continue;
      }
      seenHashes.add(ep.content_sha256);

      const lic = ep.teacher_license || "unspecified";
      const model = ep.teacher_model || "unknown";
      licenseCounts[lic] = (licenseCounts[lic] || 0) + 1;
      teacherCounts[model] = (teacherCounts[model] || 0) + 1;
      if (ep.final_receipt?.rulebook_sha256) rulebooks.add(ep.final_receipt.rulebook_sha256);

      // Build OpenAI/tool-call SFT conversation
      const messages = [
        {
          role: "system",
          content: `You are GameCraft Builder operating in the "${ep.lane}" lane. Use Studio Agent Control API tools to satisfy the goal and pass independent QA gate "${ep.required_gate || "qa"}".`
        }
      ];
      let callCounter = 0;
      for (const round of ep.rounds || []) {
        messages.push({ role: "user", content: round.prompt || ep.goal });
        const steps = round.steps || [];
        if (steps.length > 0) {
          const toolCalls = steps.map((s) => {
            callCounter += 1;
            return {
              id: `call_${callCounter}`,
              type: "function",
              function: {
                name: s.action,
                arguments: JSON.stringify(s.params || {})
              }
            };
          });
          messages.push({ role: "assistant", content: null, tool_calls: toolCalls });
          steps.forEach((s, idx) => {
            messages.push({
              role: "tool",
              tool_call_id: toolCalls[idx].id,
              name: s.action,
              content: JSON.stringify(s.ok ? { ok: true, result: s.result } : { ok: false, error: s.error })
            });
          });
        }
        messages.push({
          role: "assistant",
          content: round.reply || (round.qa_receipt?.verdict === "PASS"
            ? `Completed and verified by ${round.qa_receipt.gate_id} (${round.qa_receipt.verdict}).`
            : "Submitted step changes for QA verification.")
        });
      }

      sftRows.push({
        id: ep.episode_id,
        metadata: {
          schema_version: DATA_FACTORY_SCHEMA_VERSION,
          task_id: ep.task_id,
          lane: ep.lane,
          required_gate: ep.required_gate,
          verdict: ep.final_verdict,
          receipt_id: ep.final_receipt?.receipt_id || null,
          rulebook_sha256: ep.final_receipt?.rulebook_sha256 || null,
          teacher_model: model,
          teacher_license: lic,
          content_sha256: ep.content_sha256
        },
        messages
      });

      // Extract contrastive DPO repair pairs (QA FAIL round -> QA PASS round)
      const failRound = (ep.rounds || []).find((r) => r.qa_receipt?.verdict === "FAIL");
      const passRound = [...(ep.rounds || [])].reverse().find((r) => r.qa_receipt?.verdict === "PASS");
      if (failRound && passRound && failRound !== passRound) {
        dpoRows.push({
          id: `${ep.episode_id}_repair`,
          metadata: {
            lane: ep.lane,
            gate_id: passRound.qa_receipt?.gate_id || ep.required_gate,
            fail_findings: failRound.qa_receipt?.findings || [],
            pass_receipt_id: passRound.qa_receipt?.receipt_id || null,
            teacher_model: model,
            teacher_license: lic
          },
          prompt: ep.goal,
          rejected: {
            calls: (failRound.steps || []).map((s) => ({ action: s.action, params: s.params })),
            qa_findings: failRound.qa_receipt?.findings || []
          },
          chosen: {
            calls: (passRound.steps || []).map((s) => ({ action: s.action, params: s.params })),
            qa_summary: passRound.qa_receipt?.summary || "PASS"
          }
        });
      }

      // Distill verified Agent Skill recipe
      if (includeSkills && ep.final_verdict === "PASS") {
        const skillsDir = path.join(targetDir, "skills");
        fs.mkdirSync(skillsDir, { recursive: true });
        const skillFilename = `${slugify(`${ep.lane}_${ep.task_id || ep.episode_id}`)}.md`;
        const skillPath = path.join(skillsDir, skillFilename);
        atomicWrite(skillPath, buildSkillMarkdown(ep));
        skillsIndex.push({
          file: `skills/${skillFilename}`,
          episode_id: ep.episode_id,
          lane: ep.lane,
          goal: ep.goal,
          gate_id: ep.final_receipt?.gate_id || ep.required_gate,
          receipt_id: ep.final_receipt?.receipt_id || null,
          teacher_model: model,
          teacher_license: lic
        });
      }
    }

    const sftPath = path.join(targetDir, "sft_pass.jsonl");
    const dpoPath = path.join(targetDir, "dpo_repairs.jsonl");
    atomicWrite(sftPath, sftRows.map((r) => JSON.stringify(r)).join("\n") + (sftRows.length ? "\n" : ""));
    atomicWrite(dpoPath, dpoRows.map((r) => JSON.stringify(r)).join("\n") + (dpoRows.length ? "\n" : ""));

    if (includeSkills) {
      const skillsDir = path.join(targetDir, "skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      atomicWrite(path.join(skillsDir, "index.json"), JSON.stringify({ count: skillsIndex.length, skills: skillsIndex }, null, 2));
    }

    const manifest = {
      schema_version: DATA_FACTORY_SCHEMA_VERSION,
      bundle_name: cleanName,
      created_at: new Date().toISOString(),
      require_pass: Boolean(requirePass),
      counts: {
        total_episodes_scanned: episodes.length,
        sft_pass_records: sftRows.length,
        dpo_repair_pairs: dpoRows.length,
        skills_distilled: skillsIndex.length,
        skipped_unverified: skippedUnverified,
        skipped_duplicate: skippedDuplicate
      },
      provenance: {
        teacher_models: teacherCounts,
        teacher_licenses: licenseCounts,
        rulebook_sha256s: [...rulebooks]
      }
    };
    const manifestPath = path.join(targetDir, "manifest.json");
    atomicWrite(manifestPath, JSON.stringify(manifest, null, 2));

    // Write SHA256SUMS.txt covering every packaged artifact
    const checksumEntries = [];
    const walkFiles = (dir, relBase = "") => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name === "SHA256SUMS.txt") continue;
        const full = path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walkFiles(full, rel);
        else if (entry.isFile()) checksumEntries.push(`${sha256File(full)}  ${rel}`);
      }
    };
    walkFiles(targetDir);
    const sumsPath = path.join(targetDir, "SHA256SUMS.txt");
    atomicWrite(sumsPath, checksumEntries.join("\n") + (checksumEntries.length ? "\n" : ""));

    return {
      ok: true,
      bundleName: cleanName,
      outDir: targetDir,
      manifest,
      files: checksumEntries.map((line) => line.split("  ")[1])
    };
  }

  async runTeacherBatch({
    tasks = null,
    brainUrl = "",
    brainKey = "",
    brainModel = "nvidia/nemotron-3-nano",
    brainFormat = "openai",
    teacherLicense = "NVIDIA-Nemotron-Open-Model-License",
    maxSteps = 8,
    maxRepairs = 2,
    dryRun = false,
    autoPackage = true,
    bundleName = null,
    chromeBin = undefined
  } = {}) {
    const taskList = Array.isArray(tasks) && tasks.length > 0 ? tasks : DEFAULT_TASK_SEEDS;
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        teacherModel: brainModel,
        teacherLicense,
        taskCount: taskList.length,
        tasks: taskList.map((t) => ({ id: t.id, lane: t.lane, requiredGate: t.requiredGate, goal: t.goal }))
      };
    }
    if (!brainUrl) {
      throw new CommandError(400, "Provide brainUrl (OpenAI or Anthropic-compatible teacher endpoint, e.g., NVIDIA NIM / Nemotron)");
    }
    if (typeof this.createIsolatedServer !== "function") {
      throw new CommandError(500, "Isolated server factory unavailable for headless Data Factory batch execution");
    }

    const episodes = [];
    const repairLimit = Math.max(0, Math.min(4, Math.floor(Number(maxRepairs) || 2)));

    for (const task of taskList) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamecraft-df-ep-"));
      const epProjects = path.join(tmpDir, "projects");
      const epAssets = path.join(tmpDir, "assets");
      fs.mkdirSync(epProjects, { recursive: true });
      fs.mkdirSync(epAssets, { recursive: true });

      const epServer = this.createIsolatedServer({
        projectsDir: epProjects,
        assetsDir: epAssets,
        brainUrl,
        brainKey,
        brainModel,
        brainFormat,
        brainAllowExec: false,
        chromeBin
      });

      await new Promise((resolve) => epServer.listen(0, "127.0.0.1", resolve));

      const epSecrets = [
        brainKey,
        epServer.apiToken,
        epServer.roleTokens?.builder,
        epServer.roleTokens?.gatekeeper,
        epServer.roleTokens?.viewer,
        epServer.previewKey,
        tmpDir
      ].filter(Boolean);

      const rounds = [];
      const receipts = [];
      const startedAt = new Date().toISOString();
      const episodeId = `ep_${slugify(task.id)}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;

      try {
        // Switch lane & apply optional pre-broken setup calls
        await epServer.registry.execute("workspace_set", { lane: task.lane || "game", resetSteps: true }, {
          role: "builder",
          session: epServer.session,
          projectsDir: epProjects,
          assetsDir: epAssets,
          importedAssets: []
        });

        for (const setup of task.setupCalls || []) {
          await epServer.registry.execute(setup.action, setup.params || {}, {
            role: "builder",
            session: epServer.session,
            projectsDir: epProjects,
            assetsDir: epAssets,
            importedAssets: []
          });
        }

        let currentPrompt = String(task.goal || "Complete the workspace task cleanly.");

        for (let attempt = 0; attempt <= repairLimit; attempt++) {
          const roundSteps = [];
          const unsub = epServer.registry.addObserver((ev) => {
            if (ev.role === "gatekeeper") return;
            roundSteps.push({
              ts: ev.ts,
              action: ev.action,
              role: ev.role,
              ok: Boolean(ev.ok),
              params: compactForRecord(scrubSecrets(ev.params || {}, epSecrets), 4000),
              result: ev.ok ? compactForRecord(scrubSecrets(ev.result ?? null, epSecrets), 4000) : null,
              error: ev.ok ? null : scrubSecrets(String(ev.error || "Command failed"), epSecrets)
            });
          });

          let brainReply = "";
          let brainError = null;
          try {
            const runOut = await epServer.brainProxy.run({ prompt: currentPrompt, maxSteps });
            brainReply = scrubSecrets(runOut.reply || "", epSecrets);
          } catch (err) {
            brainError = scrubSecrets(err?.message || "Brain run error", epSecrets);
          } finally {
            unsub();
          }

          // Run independent Gatekeeper QA gate (never callable by builder teacher!)
          const gateName = task.requiredGate || "game_playtest";
          const qaOut = await epServer.registry.execute(
            "qa_run_gate",
            { gate: gateName, targetPath: task.targetPath || undefined },
            { role: "gatekeeper", session: epServer.session, projectsDir: epProjects, assetsDir: epAssets }
          );
          const cleanReceipt = scrubSecrets(qaOut.result, epSecrets);
          receipts.push(cleanReceipt);

          rounds.push({
            round: attempt + 1,
            prompt: currentPrompt,
            reply: brainReply,
            brain_error: brainError,
            steps: roundSteps,
            qa_receipt: cleanReceipt
          });

          if (cleanReceipt.verdict === "PASS" || cleanReceipt.verdict === "NOT_RUN" || cleanReceipt.verdict === "NOT_APPLICABLE") {
            break;
          }
          // Feed exact QA failure findings into the next repair turn
          const findingsText = (cleanReceipt.findings || []).join("; ") || cleanReceipt.summary || "QA gate failed";
          currentPrompt = `Independent QA gate "${gateName}" returned FAIL with findings: ${findingsText}. Fix every finding using Studio builder tools and verify cleanly.`;
        }

        const saved = this.saveEpisode({
          episode_id: episodeId,
          task_id: task.id || episodeId,
          source: "teacher_batch",
          lane: task.lane || "game",
          goal: task.goal || "",
          required_gate: task.requiredGate || "game_playtest",
          teacher_model: brainModel,
          teacher_license: teacherLicense,
          started_at: startedAt,
          rounds,
          receipts,
          final_receipt: receipts[receipts.length - 1] || null
        });
        episodes.push(saved);
      } finally {
        await new Promise((resolve) => epServer.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const bundle = autoPackage ? this.packageBundle({ bundleName, includeSkills: true, requirePass: true }) : null;
    this.session?.broadcast?.("data_factory_updated", this.getStatus());

    return {
      ok: true,
      dryRun: false,
      teacherModel: brainModel,
      teacherLicense,
      totalTasks: taskList.length,
      passed: episodes.filter((e) => e.final_verdict === "PASS").length,
      failed: episodes.filter((e) => e.final_verdict === "FAIL").length,
      repairs: episodes.filter((e) => e.had_repair).length,
      episodes: episodes.map((e) => ({
        episode_id: e.episode_id,
        task_id: e.task_id,
        lane: e.lane,
        initial_verdict: e.initial_verdict,
        final_verdict: e.final_verdict,
        had_repair: e.had_repair,
        total_calls: e.total_calls
      })),
      bundle
    };
  }
}

export function registerDataFactoryActions(registry, dataFactory) {
  if (!dataFactory) return;

  registry.register({
    name: "data_factory_status",
    roles: ["viewer", "builder", "gatekeeper", "admin"],
    description: "Inspect Studio Clean Data Factory recording state, QA-verified episode counts, repair pairs, and packaged dataset bundles.",
    inputSchema: { type: "object", properties: {} },
    handler: () => dataFactory.getStatus()
  });

  registry.register({
    name: "data_factory_record",
    roles: ["builder", "admin"],
    description: "Start or stop recording the live Studio session as a secret-scrubbed, QA-linked training episode.",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: ["start", "stop", "discard"] },
        goal: { type: "string" },
        lane: { type: "string" },
        requiredGate: { type: "string" },
        teacherModel: { type: "string" },
        teacherLicense: { type: "string" },
        taskId: { type: "string" }
      }
    },
    handler: (params = {}) => {
      if (params.mode === "start") return dataFactory.startRecording(params);
      if (params.mode === "discard") return dataFactory.stopRecording({ discard: true });
      if (params.mode === "stop") return dataFactory.stopRecording({ discard: false });
      throw new CommandError(400, 'data_factory_record mode must be "start", "stop", or "discard"');
    }
  });

  registry.register({
    name: "data_factory_export",
    roles: ["gatekeeper", "admin"],
    description: "Package QA-verified PASS episodes into a clean, deduplicated, SHA-256 checksummed dataset bundle (sft_pass.jsonl, dpo_repairs.jsonl, skills/, manifest.json, SHA256SUMS.txt).",
    inputSchema: {
      type: "object",
      properties: {
        bundleName: { type: "string" },
        includeSkills: { type: "boolean" },
        requirePass: { type: "boolean" }
      }
    },
    handler: (params = {}) => dataFactory.packageBundle({
      bundleName: params.bundleName || null,
      includeSkills: params.includeSkills !== false,
      requirePass: params.requirePass !== false
    })
  });

  registry.register({
    name: "data_factory_run_batch",
    roles: ["admin"],
    description: "Run a headless synthetic data generation batch using a configured teacher LLM (e.g., NVIDIA Nemotron) inside isolated temp workspaces with independent QA gate verification & repair rounds.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: { type: "array", items: { type: "object" } },
        brainUrl: { type: "string" },
        brainKey: { type: "string" },
        brainModel: { type: "string" },
        brainFormat: { type: "string" },
        teacherLicense: { type: "string" },
        maxSteps: { type: "number" },
        maxRepairs: { type: "number" },
        dryRun: { type: "boolean" },
        autoPackage: { type: "boolean" },
        bundleName: { type: "string" }
      }
    },
    handler: (params = {}) => dataFactory.runTeacherBatch(params)
  });
}
