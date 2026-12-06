/**
 * Gatule v1 — Standalone Zero-Dependency Independent Verification Harness
 * ("AI can't grade its own homework.")
 *
 * Contract: schema_version: 1
 * 5-State Verdicts: PASS | FAIL | NOT_RUN | STALE | NOT_APPLICABLE
 * Invariants:
 *  - Workers submit `ready_for_qa` ONLY; self-passing is refused (403).
 *  - Artifacts are SHA-256 hashed BEFORE and AFTER gate execution (TOCTOU guard).
 *  - Live disk verification (`verifyGates`) detects post-pass edits -> STALE.
 *  - Optional Ed25519 cryptographic receipt signatures prevent local ledger forgery.
 *  - FAIL -> repair -> PASS transitions auto-log into .gatule/repairs.jsonl for Clean Data Factory.
 *  - rust-anything runs strictly as an outside verification tool (setup/enable/disable/go blocked 403).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

export const GATULE_SCHEMA_VERSION = 1;
export const GATULE_VERSION = "0.2.1";
export const VALID_VERDICTS = Object.freeze(["PASS", "FAIL", "NOT_RUN", "STALE", "NOT_APPLICABLE"]);

const IGNORED_DIRS = new Set([".git", ".gatule", ".gatekeeper", "node_modules", ".gamecraft-projects", ".gamecraft-tools"]);
const RUST_ANYTHING_BLOCKED = new Set(["setup", "enable", "disable", "install", "uninstall", "go", "mcp"]);
const RUST_ANYTHING_ALLOWED = new Set(["analyze", "profile", "record", "diff", "bench", "fuzz", "gate", "report", "map", "log", "doctor", "--version", "--help", "-V", "-h"]);

export class GatuleError extends Error {
  constructor(status = 400, message = "Gatule error") {
    super(message);
    this.status = status;
  }
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256Json(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

/** Maker-side outbox (submissions only). Never holds keys, ledger, or pins. */
export function gatuleDirFor(cwd) {
  return path.join(path.resolve(cwd), ".gatule");
}

function realOrResolved(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

/**
 * Checker-side directory (keys, ledger, repairs, rulebook pin). Lives OUTSIDE the maker's workdir.
 * Priority: explicit checkerDir option -> GATULE_CHECKER_DIR env -> ~/.gatule-checker/<project>-<hash>.
 * Throws if it resolves inside the maker's workdir.
 */
export function checkerDirFor(cwd, { checkerDir = null } = {}) {
  const root = realOrResolved(path.resolve(cwd));
  let dir;
  if (checkerDir) {
    dir = path.resolve(String(checkerDir));
  } else if (process.env.GATULE_CHECKER_DIR) {
    const base = path.resolve(process.env.GATULE_CHECKER_DIR);
    dir = path.join(base, `${path.basename(root)}-${crypto.createHash("sha256").update(root).digest("hex").slice(0, 12)}`);
  } else {
    dir = path.join(os.homedir(), ".gatule-checker", `${path.basename(root)}-${crypto.createHash("sha256").update(root).digest("hex").slice(0, 12)}`);
  }
  const realDir = realOrResolved(dir);
  if (realDir === root || realDir.startsWith(root + path.sep)) {
    throw new GatuleError(400, `Checker dir ${dir} is inside the maker workdir ${root}; keys and ledger must live outside the maker's reach.`);
  }
  return dir;
}

export function ledgerPathFor(cwd, opts = {}) {
  return path.join(checkerDirFor(cwd, opts), "ledger.json");
}

export function repairsPathFor(cwd, opts = {}) {
  return path.join(checkerDirFor(cwd, opts), "repairs.jsonl");
}

export function pinPathFor(cwd, opts = {}) {
  return path.join(checkerDirFor(cwd, opts), "pin.json");
}

function submissionsPathFor(cwd) {
  return path.join(gatuleDirFor(cwd), "submissions.json");
}

export function loadPin(cwd, opts = {}) {
  const pp = pinPathFor(cwd, opts);
  if (!fs.existsSync(pp)) return {};
  try { return JSON.parse(fs.readFileSync(pp, "utf8")) || {}; } catch { return {}; }
}

function savePin(cwd, pin, opts = {}) {
  atomicWriteJson(pinPathFor(cwd, opts), pin);
}

function fingerprintPem(pem) {
  return sha256Buffer(Buffer.from(String(pem), "utf8")).slice(0, 16);
}

/** Checker pins the current rulebook hash (and records the checker pubkey fingerprint if present). */
export function pinRulebook(cwd, { configPath = null, checkerDir = null } = {}) {
  const { rulebookSha256, configPath: cfgPath } = loadGatuleConfig(cwd, configPath);
  const pin = loadPin(cwd, { checkerDir });
  pin.schema_version = GATULE_SCHEMA_VERSION;
  pin.project_root = realOrResolved(path.resolve(cwd));
  pin.rulebook_path = cfgPath;
  pin.rulebook_sha256 = rulebookSha256;
  pin.rulebook_pinned_at = new Date().toISOString();
  savePin(cwd, pin, { checkerDir });
  return { ok: true, pinPath: pinPathFor(cwd, { checkerDir }), rulebook_sha256: rulebookSha256 };
}

export function generateSigningKeys(cwd, { force = false, checkerDir = null } = {}) {
  const dir = checkerDirFor(cwd, { checkerDir });
  const privPath = path.join(dir, "signing.key");
  const pubPath = path.join(dir, "signing.pub");
  if (!force && fs.existsSync(privPath) && fs.existsSync(pubPath)) {
    return {
      ok: true,
      created: false,
      checkerDir: dir,
      privateKeyPath: privPath,
      publicKeyPath: pubPath,
      publicKeyFingerprint: fingerprintPem(fs.readFileSync(pubPath, "utf8"))
    };
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  fs.writeFileSync(privPath, privateKey, { encoding: "utf8", mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey, { encoding: "utf8", mode: 0o644 });
  const pin = loadPin(cwd, { checkerDir });
  pin.schema_version = GATULE_SCHEMA_VERSION;
  pin.pubkey_pem = publicKey;
  pin.pubkey_fingerprint = fingerprintPem(publicKey);
  pin.pubkey_pinned_at = new Date().toISOString();
  savePin(cwd, pin, { checkerDir });
  return {
    ok: true,
    created: true,
    checkerDir: dir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    publicKeyFingerprint: pin.pubkey_fingerprint
  };
}

function canonicalSignPayload(receipt) {
  const copy = { ...receipt };
  delete copy.signature;
  delete copy.signature_alg;
  return JSON.stringify(copy);
}

export function signReceiptPayload(receipt, privateKeyPem) {
  const sig = crypto.sign(null, Buffer.from(canonicalSignPayload(receipt), "utf8"), privateKeyPem);
  return sig.toString("base64");
}

export function verifyReceiptSignature(receipt, publicKeyPem) {
  if (!receipt?.signature || !publicKeyPem) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(canonicalSignPayload(receipt), "utf8"),
      publicKeyPem,
      Buffer.from(String(receipt.signature), "base64")
    );
  } catch {
    return false;
  }
}

export function hashWatchedPaths(cwd, watchList = ["."]) {
  const root = path.resolve(cwd);
  const paths = Array.isArray(watchList) && watchList.length > 0 ? watchList : ["."];
  const hashes = {};

  const walk = (absPath, relPrefix) => {
    let st;
    try {
      st = fs.lstatSync(absPath);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      hashes[relPrefix.replace(/\\/g, "/")] = sha256Buffer(fs.readFileSync(absPath));
      return;
    }
    if (st.isDirectory()) {
      const entries = fs.readdirSync(absPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        const childAbs = path.join(absPath, ent.name);
        const childRel = relPrefix === "." ? ent.name : `${relPrefix}/${ent.name}`;
        walk(childAbs, childRel);
      }
    }
  };

  for (const raw of paths) {
    const clean = String(raw || ".").trim();
    if (!clean) continue;
    const abs = path.resolve(root, clean);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new GatuleError(400, `Watched path escapes workspace root: ${clean}`);
    }
    const rel = path.relative(root, abs) || ".";
    if (!fs.existsSync(abs)) {
      hashes[rel.replace(/\\/g, "/")] = "MISSING";
    } else {
      walk(abs, rel);
    }
  }
  return hashes;
}

export function initGatuleConfig(cwd, { force = false } = {}) {
  const root = path.resolve(cwd);
  const cfgPath = path.join(root, "gatule.json");
  if (!force && fs.existsSync(cfgPath)) {
    return { ok: true, created: false, path: cfgPath };
  }
  const hasPkg = fs.existsSync(path.join(root, "package.json"));
  const starter = {
    schema_version: GATULE_SCHEMA_VERSION,
    project: path.basename(root),
    gates: [
      {
        id: "tests",
        name: "Automated Test Suite",
        kind: "command",
        cmd: hasPkg ? "npm" : "node",
        args: hasPkg ? ["test"] : ["--version"],
        watch: ["."],
        required: true,
        timeoutMs: 60000
      }
    ]
  };
  atomicWriteJson(cfgPath, starter);
  return { ok: true, created: true, path: cfgPath, config: starter };
}

export function loadGatuleConfig(cwd, configPath = null) {
  const root = path.resolve(cwd);
  const cfgPath = configPath ? path.resolve(root, configPath) : path.join(root, "gatule.json");
  if (!fs.existsSync(cfgPath)) {
    throw new GatuleError(404, `Gatule config not found at ${cfgPath}. Run "gatule init" first.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    throw new GatuleError(400, `Invalid gatule.json: ${err.message}`);
  }
  if (!parsed || !Array.isArray(parsed.gates) || parsed.gates.length === 0) {
    throw new GatuleError(400, "gatule.json must contain a non-empty gates array");
  }
  return { configPath: cfgPath, config: parsed, rulebookSha256: sha256Json(parsed) };
}

function emptyLedger() {
  return { schema_version: GATULE_SCHEMA_VERSION, gatule_version: GATULE_VERSION, submissions: {}, latest: {}, entries: [] };
}

/** Checker-side ledger. Submissions are merged in from the maker-side outbox (.gatule/submissions.json). */
export function loadLedger(cwd, opts = {}) {
  const lp = ledgerPathFor(cwd, opts);
  let ledger = emptyLedger();
  if (fs.existsSync(lp)) {
    try {
      const raw = JSON.parse(fs.readFileSync(lp, "utf8"));
      ledger = {
        schema_version: GATULE_SCHEMA_VERSION,
        gatule_version: raw.gatule_version || GATULE_VERSION,
        submissions: {},
        latest: raw.latest && typeof raw.latest === "object" ? raw.latest : {},
        entries: Array.isArray(raw.entries) ? raw.entries : []
      };
    } catch {
      ledger = emptyLedger();
    }
  }
  ledger.submissions = loadSubmissions(cwd);
  return ledger;
}

function loadSubmissions(cwd) {
  const sp = submissionsPathFor(cwd);
  if (!fs.existsSync(sp)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(sp, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveLedger(cwd, ledger, opts = {}) {
  const { submissions, ...rest } = ledger;
  atomicWriteJson(ledgerPathFor(cwd, opts), rest);
}

export function submitReadyForQa(cwd, { gate, notes = "", artifactRef = "", status = "ready_for_qa", verdict = null } = {}) {
  const cleanGate = String(gate || "").trim();
  if (!cleanGate) throw new GatuleError(400, "Provide a gate id to submit ready_for_qa");
  // Hard Gatule separation of powers: workers may NEVER self-assign PASS or forge a verdict
  const forbiddenStatus = String(status || "ready_for_qa").toLowerCase();
  if (verdict !== null || !["ready_for_qa", "in_progress", "pending"].includes(forbiddenStatus)) {
    throw new GatuleError(403, "Workers may only submit ready_for_qa (never PASS/FAIL verdicts). Run gatule run / verify via independent gatekeeper.");
  }
  const submissions = loadSubmissions(cwd);
  const record = {
    gate_id: cleanGate,
    status: forbiddenStatus,
    notes: String(notes || "").slice(0, 500),
    artifactRef: String(artifactRef || "").slice(0, 260) || null,
    submitted_at: new Date().toISOString()
  };
  submissions[cleanGate] = record;
  atomicWriteJson(submissionsPathFor(cwd), submissions);
  return { ok: true, submission: record };
}

function execGateCommand(cmd, args, cwd, timeoutMs = 60000) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: false });
    } catch (err) {
      done({ missingBinary: err.code === "ENOENT", ok: false, exitCode: -1, stdout: "", stderr: err.message });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      done({ missingBinary: false, ok: false, exitCode: 124, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms`.trim() });
    }, Math.max(1000, Number(timeoutMs) || 60000));

    child.stdout?.on("data", (d) => { if (stdout.length < 32000) stdout += d.toString("utf8"); });
    child.stderr?.on("data", (d) => { if (stderr.length < 32000) stderr += d.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ missingBinary: err.code === "ENOENT", ok: false, exitCode: -1, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ missingBinary: false, ok: code === 0, exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function assertRustAnythingAllowed(gate) {
  const args = Array.isArray(gate.args) ? gate.args.map(String) : [];
  const firstSub = (args.find((a) => !a.startsWith("-")) || args[0] || "").toLowerCase();
  if (args.some((a) => RUST_ANYTHING_BLOCKED.has(a.toLowerCase()))) {
    throw new GatuleError(403, `Gate "${gate.id}": rust-anything setup/enable/disable/go is blocked by Gatule sandbox policy.`);
  }
  if (!firstSub || !RUST_ANYTHING_ALLOWED.has(firstSub)) {
    throw new GatuleError(403, `Gate "${gate.id}": rust-anything subcommand "${firstSub}" is not permitted.`);
  }
}

export const DEFAULT_GATE_RUNS = 3;

function resolveRunCount(gate, config, override) {
  const raw = override !== undefined && override !== null && !Number.isNaN(Number(override))
    ? Number(override)
    : gate.runs !== undefined ? Number(gate.runs)
      : config?.defaults?.runs !== undefined ? Number(config.defaults.runs)
        : DEFAULT_GATE_RUNS;
  return Math.min(20, Math.max(1, Math.floor(raw) || DEFAULT_GATE_RUNS));
}

export function describeEnvironment() {
  return {
    os: `${os.type()} ${os.release()}`,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    hostname: os.hostname(),
    gatule_version: GATULE_VERSION
  };
}

export function resolveCheckerId(explicit) {
  if (explicit) return String(explicit).slice(0, 120);
  if (process.env.GATULE_CHECKER_ID) return String(process.env.GATULE_CHECKER_ID).slice(0, 120);
  let user = "unknown";
  try { user = os.userInfo().username; } catch { /* ignore */ }
  return `${user}@${os.hostname()}`;
}

export async function runGates(cwd, { configPath = null, gateId = null, onMidRunHook = null, checkerDir = null, runs = undefined, checkerId = undefined, notes = undefined } = {}) {
  const root = path.resolve(cwd);
  const copts = { checkerDir };
  const { config, rulebookSha256 } = loadGatuleConfig(root, configPath);
  // Rulebook pin: trust-on-first-use if the checker never pinned; afterwards any edit fails closed.
  let pin = loadPin(root, copts);
  let pinNote = null;
  if (!pin.rulebook_sha256) {
    pinRulebook(root, { configPath, checkerDir });
    pin = loadPin(root, copts);
    pinNote = "rulebook pinned on first checker run (trust-on-first-use); prefer an explicit `gatule pin` by the checker";
  }
  const rulebookMismatch = pin.rulebook_sha256 !== rulebookSha256;
  const selected = gateId
    ? config.gates.filter((g) => g.id === gateId)
    : config.gates;
  if (selected.length === 0) {
    throw new GatuleError(404, `Gate "${gateId}" not found in gatule.json`);
  }

  // Sandbox policy is enforced before anything else (even a mismatched rulebook never runs a blocked tool).
  for (const gate of selected) {
    const kind = String(gate.kind || "command").toLowerCase();
    const cmd = kind === "rust_anything" ? (gate.cmd || "rust-anything") : String(gate.cmd || "").trim();
    if (kind === "rust_anything" || path.basename(cmd).toLowerCase() === "rust-anything") {
      assertRustAnythingAllowed(gate);
    }
  }

  const privKeyPath = path.join(checkerDirFor(root, copts), "signing.key");
  const privKeyPem = fs.existsSync(privKeyPath) ? fs.readFileSync(privKeyPath, "utf8") : null;
  const ledger = loadLedger(root, copts);
  const receipts = [];
  const environment = describeEnvironment();
  const pinForReceipt = loadPin(root, copts);
  const checker = {
    id: resolveCheckerId(checkerId),
    pubkey_fingerprint: pinForReceipt.pubkey_fingerprint || null,
    signing: privKeyPem ? "ed25519" : "unsigned"
  };

  for (const gate of selected) {
    const watch = Array.isArray(gate.watch) && gate.watch.length > 0 ? gate.watch : ["."];
    const beforeHashes = hashWatchedPaths(root, watch);
    const kind = String(gate.kind || "command").toLowerCase();

    let verdict = "FAIL";
    let summary = "";
    const findings = [];
    const checks = [];
    let gateRuns = [];

    if (rulebookMismatch) {
      verdict = "FAIL";
      summary = "gatule.json does not match the checker's pinned rulebook hash; gate not executed (checker must review and re-pin)";
      findings.push(summary);
      checks.push({ id: "rulebook_pin", status: "FAIL", detail: `pinned ${pin.rulebook_sha256} != live ${rulebookSha256}` });
    } else if (gate.notApplicableReason) {
      verdict = "NOT_APPLICABLE";
      summary = String(gate.notApplicableReason);
      checks.push({ id: gate.id, status: "NOT_APPLICABLE", detail: summary });
    } else if (kind === "file_exists") {
      const files = Array.isArray(gate.files) ? gate.files : watch;
      const missing = [];
      for (const f of files) {
        const abs = path.resolve(root, f);
        if (!abs.startsWith(root + path.sep) && abs !== root) {
          missing.push(`${f} (escapes root)`);
        } else if (!fs.existsSync(abs)) {
          missing.push(f);
        }
      }
      if (typeof onMidRunHook === "function") await onMidRunHook(gate.id);
      verdict = missing.length === 0 ? "PASS" : "FAIL";
      if (missing.length > 0) findings.push(`Missing required file(s): ${missing.join(", ")}`);
      summary = verdict === "PASS" ? `Verified ${files.length} required file(s)` : findings[0];
      checks.push({ id: "file_exists", status: verdict, detail: summary });
      gateRuns = [{ run: 1, ok: verdict === "PASS", exit_code: verdict === "PASS" ? 0 : 1, missing_binary: false, ms: 0 }];
    } else if (kind === "command" || kind === "rust_anything") {
      const cmd = kind === "rust_anything" ? (gate.cmd || "rust-anything") : String(gate.cmd || "").trim();
      const args = Array.isArray(gate.args) ? gate.args.map(String) : [];
      if (!cmd) throw new GatuleError(400, `Gate "${gate.id}" is missing cmd`);

      if (kind === "rust_anything" || path.basename(cmd).toLowerCase() === "rust-anything") {
        assertRustAnythingAllowed(gate);
      }

      // N-run rule: execute the gate runCount times; any failing run = FAIL (flaky is failing).
      const runCount = resolveRunCount(gate, config, runs);
      const runResults = [];
      for (let i = 0; i < runCount; i++) {
        const started = Date.now();
        const res = await execGateCommand(cmd, args, root, gate.timeoutMs || 60000);
        runResults.push({
          run: i + 1,
          exit_code: res.exitCode,
          ok: res.ok,
          missing_binary: Boolean(res.missingBinary),
          ms: Date.now() - started,
          output_tail: (res.stderr || res.stdout || "").trim().slice(-200)
        });
        if (res.missingBinary) break;
      }
      if (typeof onMidRunHook === "function") await onMidRunHook(gate.id);
      gateRuns = runResults;

      const failed = runResults.filter((r) => !r.ok && !r.missing_binary);
      if (runResults.some((r) => r.missing_binary)) {
        verdict = "NOT_RUN";
        summary = `Required command "${cmd}" not found; failing closed to NOT_RUN`;
        findings.push(summary);
      } else if (failed.length === 0) {
        verdict = "PASS";
        summary = `${cmd} ${args.join(" ")} exited 0 on ${runResults.length}/${runResults.length} runs`.trim();
      } else {
        verdict = "FAIL";
        summary = failed.length < runResults.length
          ? `${cmd} is flaky: failed ${failed.length}/${runResults.length} runs (any failing run = FAIL)`
          : `${cmd} failed (exit ${failed[0].exit_code}) on ${failed.length}/${runResults.length} runs`;
        findings.push(summary);
        if (failed[0].output_tail) findings.push(failed[0].output_tail.slice(0, 400));
      }
      checks.push({ id: gate.id, status: verdict, detail: summary });
    } else {
      throw new GatuleError(400, `Unsupported gate kind "${kind}" on gate "${gate.id}"`);
    }

    // TOCTOU check: if any watched file mutated during gate execution -> STALE!
    const afterHashes = hashWatchedPaths(root, watch);
    if (JSON.stringify(beforeHashes) !== JSON.stringify(afterHashes)) {
      verdict = "STALE";
      summary = `Watched artifact mutated while gate "${gate.id}" was running (TOCTOU mismatch)`;
      findings.unshift(summary);
      checks.push({ id: "toctou_guard", status: "STALE", detail: "Files changed mid-run" });
    }

    const receipt = {
      schema_version: GATULE_SCHEMA_VERSION,
      receipt_id: `gatule_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      project_id: config.project || path.basename(root),
      gate_id: gate.id,
      gate_name: gate.name || gate.id,
      required: gate.required !== false,
      gatule_version: GATULE_VERSION,
      rulebook_sha256: rulebookSha256,
      artifact_sha256: sha256Json(afterHashes),
      artifact_hashes: afterHashes,
      verdict,
      passed: verdict === "PASS",
      run_count: gateRuns.length,
      runs: gateRuns,
      summary,
      // Gatule v1.1: notes ride along on any verdict (including PASS) and never change it
      notes: [
        typeof notes === "string" && notes.trim() ? `checker: ${notes.trim().slice(0, 500)}` : null,
        ledger.submissions?.[gate.id]?.notes ? `maker submission: ${String(ledger.submissions[gate.id].notes).slice(0, 500)}` : null,
        pinNote
      ].filter(Boolean),
      environment,
      checker,
      findings,
      checks,
      checked_at: new Date().toISOString()
    };

    if (privKeyPem) {
      receipt.signature_alg = "ed25519";
      receipt.signature = signReceiptPayload(receipt, privKeyPem);
    }

    // Clean Data Factory repair-pair logging: FAIL -> PASS transition!
    const prev = ledger.latest[gate.id];
    if (prev && prev.verdict === "FAIL" && verdict === "PASS" && prev.artifact_sha256 !== receipt.artifact_sha256) {
      fs.mkdirSync(checkerDirFor(root, copts), { recursive: true });
      const repairRecord = {
        schema_version: 1,
        gate_id: gate.id,
        project_id: receipt.project_id,
        failed_receipt_id: prev.receipt_id,
        failed_findings: prev.findings || [],
        failed_artifact_sha256: prev.artifact_sha256,
        passed_receipt_id: receipt.receipt_id,
        passed_artifact_sha256: receipt.artifact_sha256,
        repaired_at: receipt.checked_at
      };
      fs.appendFileSync(repairsPathFor(root, copts), JSON.stringify(repairRecord) + "\n", "utf8");
    }

    ledger.latest[gate.id] = receipt;
    ledger.entries.unshift(receipt);
    if (ledger.entries.length > 200) ledger.entries = ledger.entries.slice(0, 200);
    receipts.push(receipt);
  }

  saveLedger(root, ledger, copts);

  const allPassed = receipts.every((r) => r.verdict === "PASS" || r.verdict === "NOT_APPLICABLE");
  const overall = allPassed
    ? "PASS"
    : receipts.some((r) => r.verdict === "FAIL")
      ? "FAIL"
      : receipts.some((r) => r.verdict === "STALE")
        ? "STALE"
        : "NOT_RUN";

  return { ok: allPassed, verdict: overall, receipts, pinNote };
}

export function verifyGates(cwd, { configPath = null, requireSignature = false, checkerDir = null } = {}) {
  const root = path.resolve(cwd);
  const copts = { checkerDir };
  const { config, rulebookSha256 } = loadGatuleConfig(root, configPath);
  const ledger = loadLedger(root, copts);
  const pin = loadPin(root, copts);
  // Only the checker-side pinned public key counts; keys found in the maker's workdir are ignored.
  const pubKeyPem = pin.pubkey_pem || null;
  const rulebookMismatch = Boolean(pin.rulebook_sha256) && pin.rulebook_sha256 !== rulebookSha256;

  const results = [];
  const findings = [];

  // Rulebook check comes first and is independent of any gate, so a maker cannot dodge it by
  // marking gates optional, renaming them, or deleting them from gatule.json.
  if (rulebookMismatch) {
    const msg = `gatule.json (sha256 ${rulebookSha256.slice(0, 12)}…) does not match the checker's pinned rulebook (${String(pin.rulebook_sha256).slice(0, 12)}…). FAIL until the checker reviews and re-pins.`;
    findings.push(msg);
    results.push({ gate_id: "(rulebook)", verdict: "FAIL", reason: msg });
  }

  for (const gate of config.gates) {
    if (gate.required === false) continue;
    const watch = Array.isArray(gate.watch) && gate.watch.length > 0 ? gate.watch : ["."];
    const latest = ledger.latest[gate.id] || null;

    if (!latest) {
      const msg = `Gate "${gate.id}" has never been run (NOT_RUN).`;
      findings.push(msg);
      results.push({ gate_id: gate.id, verdict: "NOT_RUN", reason: msg });
      continue;
    }

    if (rulebookMismatch) {
      const msg = `Gate "${gate.id}": gatule.json does not match the checker's pinned rulebook hash (FAIL until the checker reviews and re-pins).`;
      findings.push(msg);
      results.push({ gate_id: gate.id, verdict: "FAIL", receipt_id: latest.receipt_id, reason: msg });
      continue;
    }

    if (requireSignature || pubKeyPem) {
      if (!pubKeyPem || !verifyReceiptSignature(latest, pubKeyPem)) {
        const msg = `Gate "${gate.id}" receipt failed Ed25519 signature verification.`;
        findings.push(msg);
        results.push({ gate_id: gate.id, verdict: "FAIL", receipt_id: latest.receipt_id, reason: msg });
        continue;
      }
    }

    if (latest.verdict === "NOT_APPLICABLE") {
      results.push({ gate_id: gate.id, verdict: "NOT_APPLICABLE", receipt_id: latest.receipt_id });
      continue;
    }

    if (latest.rulebook_sha256 !== rulebookSha256) {
      const msg = `Gate "${gate.id}" receipt is STALE (gatule.json changed since last run).`;
      findings.push(msg);
      results.push({ gate_id: gate.id, verdict: "STALE", receipt_id: latest.receipt_id, reason: msg });
      continue;
    }

    const liveHashes = hashWatchedPaths(root, watch);
    const liveSha = sha256Json(liveHashes);
    if (latest.artifact_sha256 !== liveSha) {
      const msg = `Gate "${gate.id}" is STALE (watched files changed after receipt ${latest.receipt_id}).`;
      findings.push(msg);
      results.push({ gate_id: gate.id, verdict: "STALE", receipt_id: latest.receipt_id, reason: msg });
      continue;
    }

    if (latest.verdict !== "PASS") {
      const msg = `Gate "${gate.id}" latest verdict is ${latest.verdict}: ${latest.summary || ""}`.trim();
      findings.push(msg);
      results.push({ gate_id: gate.id, verdict: latest.verdict, receipt_id: latest.receipt_id, reason: msg });
      continue;
    }

    results.push({ gate_id: gate.id, verdict: "PASS", receipt_id: latest.receipt_id, signed: Boolean(latest.signature) });
  }

  const ok = results.length > 0 && results.every((r) => r.verdict === "PASS" || r.verdict === "NOT_APPLICABLE");
  const verdict = ok
    ? "PASS"
    : results.some((r) => r.verdict === "FAIL")
      ? "FAIL"
      : results.some((r) => r.verdict === "STALE")
        ? "STALE"
        : "NOT_RUN";

  return {
    ok,
    verdict,
    verified_at: new Date().toISOString(),
    signed_keys_present: Boolean(pubKeyPem),
    checker_pubkey_fingerprint: pin.pubkey_fingerprint || null,
    rulebook_pinned: Boolean(pin.rulebook_sha256),
    gates: results,
    findings
  };
}
