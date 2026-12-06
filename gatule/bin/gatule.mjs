#!/usr/bin/env node
/**
 * Gatule CLI & Zero-Dep Stdio MCP Server
 * ("AI can't grade its own homework.")
 *
 * Usage:
 *   gatule init
 *   gatule keygen [--checker-dir <dir>]        (checker side)
 *   gatule pin [--checker-dir <dir>]           (checker side)
 *   gatule submit --gate <id> [--notes "..."]
 *   gatule run [--gate <id>] [--config gatule.json] [--json]
 *   gatule verify [--require-sig] [--config gatule.json] [--json]
 *   gatule status [--json]
 *   gatule ledger [--json]
 *   gatule mcp
 */
import readline from "node:readline";
import {
  GATULE_VERSION,
  GatuleError,
  generateSigningKeys,
  initGatuleConfig,
  loadLedger,
  pinRulebook,
  checkerDirFor,
  runGates,
  submitReadyForQa,
  verifyGates
} from "../lib/engine.mjs";

const USAGE = `Gatule v${GATULE_VERSION} — Independent QA Gate Helmet & Harness ("AI can't grade its own homework.")

Maker side:
  gatule init [--force]                      Create starter gatule.json in current directory
  gatule submit --gate <id> [--notes "..."]  Worker submits ready_for_qa (self-passing refused 403)
  gatule verify [--require-sig]              Verify live disk hashes against latest checker receipts (exit 0/1)
  gatule status                              Show current live gate verdicts (PASS/FAIL/NOT_RUN/STALE/NOT_APPLICABLE)

Checker side (keys, ledger and rulebook pin live in the checker dir, outside the maker workdir):
  gatule keygen [--force]                    Generate Ed25519 signing keys in the checker dir and pin the public key
  gatule pin                                 Pin the current gatule.json hash (any later edit fails closed)
  gatule run [--gate <id>] [--runs N] [--checker-id <id>] [--notes "..."]
                                             Run gate(s) N times (any fail = FAIL), hash before/after, sign receipt
  gatule ledger                              Print recent receipt ledger entries
  gatule where                               Print the checker dir for this workdir
  gatule mcp [--checker]                     Stdio JSON-RPC 2.0 MCP server (gatule_run only exposed with --checker)

Common flags: --cwd <maker workdir>, --checker-dir <dir> (or env GATULE_CHECKER_DIR), --config <path>, --json
`;

function parseFlags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        out[k] = next;
        i += 1;
      } else {
        out[k] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

const MCP_TOOLS = [
  {
    name: "gatule_status",
    description: "Inspect live Gatule verification status (PASS, FAIL, NOT_RUN, STALE) against current files on disk.",
    inputSchema: { type: "object", properties: { configPath: { type: "string" } } }
  },
  {
    name: "gatule_submit_ready",
    description: "Worker submits a gate as ready_for_qa with notes. Workers can NEVER self-pass.",
    inputSchema: {
      type: "object",
      required: ["gate"],
      properties: {
        gate: { type: "string" },
        notes: { type: "string" },
        artifactRef: { type: "string" }
      }
    }
  },
  {
    name: "gatule_run",
    description: "Run independent Gatule gate checks, verify TOCTOU artifact hashes before/after, and write signed receipts.",
    inputSchema: {
      type: "object",
      properties: {
        gate: { type: "string" },
        configPath: { type: "string" }
      }
    }
  },
  {
    name: "gatule_verify",
    description: "Verify every required Gatule gate has a fresh, matching PASS receipt against live disk files.",
    inputSchema: {
      type: "object",
      properties: {
        configPath: { type: "string" },
        requireSignature: { type: "boolean" }
      }
    }
  },
  {
    name: "gatule_ledger",
    description: "Read recent Gatule v1 signed verification receipts.",
    inputSchema: { type: "object", properties: {} }
  }
];

function startMcpServer(cwd, { checker = false, checkerDir = null } = {}) {
  const tools = checker ? MCP_TOOLS : MCP_TOOLS.filter((t) => t.name !== "gatule_run");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      writeMsg({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const id = req.id ?? null;
    try {
      if (req.method === "initialize") {
        writeMsg({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            serverInfo: { name: "gatule", version: GATULE_VERSION },
            capabilities: { tools: {} }
          }
        });
      } else if (req.method === "notifications/initialized") {
        // notification — no reply
      } else if (req.method === "tools/list") {
        writeMsg({ jsonrpc: "2.0", id, result: { tools } });
      } else if (req.method === "tools/call") {
        const name = req.params?.name;
        const args = req.params?.arguments || {};
        let result;
        if (name === "gatule_status" || name === "gatule_verify") {
          result = verifyGates(cwd, {
            configPath: args.configPath || null,
            requireSignature: Boolean(args.requireSignature),
            checkerDir
          });
        } else if (name === "gatule_submit_ready") {
          result = submitReadyForQa(cwd, args);
        } else if (name === "gatule_run") {
          if (!checker) throw new GatuleError(403, "gatule_run is checker-only; start the MCP server with --checker on the checker seat.");
          result = await runGates(cwd, {
            configPath: args.configPath || null,
            gateId: args.gate || null,
            checkerDir
          });
        } else if (name === "gatule_ledger") {
          const l = loadLedger(cwd, { checkerDir });
          result = { schema_version: l.schema_version, recent: l.entries.slice(0, 20), submissions: l.submissions };
        } else {
          throw new GatuleError(404, `Unknown MCP tool: ${name}`);
        }
        writeMsg({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: result?.ok === false
          }
        });
      } else {
        if (id !== null) {
          writeMsg({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } });
        }
      }
    } catch (err) {
      if (id !== null) {
        writeMsg({
          jsonrpc: "2.0",
          id,
          error: { code: err instanceof GatuleError ? err.status : -32000, message: err.message }
        });
      }
    }
  });
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const cmd = flags._[0] || "help";
  const cwd = flags.cwd ? String(flags.cwd) : process.cwd();
  const asJson = Boolean(flags.json);

  if (cmd === "help" || cmd === "-h" || cmd === "--help" || flags.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  const checkerDir = flags["checker-dir"] ? String(flags["checker-dir"]) : null;
  if (cmd === "mcp") {
    startMcpServer(cwd, { checker: Boolean(flags.checker), checkerDir });
    return;
  }

  try {
    if (cmd === "init") {
      const out = initGatuleConfig(cwd, { force: Boolean(flags.force) });
      console.log(asJson ? JSON.stringify(out, null, 2) : `Gatule config ready: ${out.path}`);
      process.exit(0);
    } else if (cmd === "keygen") {
      const out = generateSigningKeys(cwd, { force: Boolean(flags.force), checkerDir });
      console.log(asJson ? JSON.stringify(out, null, 2) : `Ed25519 keys ready (${out.publicKeyFingerprint}): ${out.publicKeyPath}`);
      process.exit(0);
    } else if (cmd === "pin") {
      const out = pinRulebook(cwd, { configPath: flags.config || null, checkerDir });
      console.log(asJson ? JSON.stringify(out, null, 2) : `Rulebook pinned (${out.rulebook_sha256.slice(0, 16)}…): ${out.pinPath}`);
      process.exit(0);
    } else if (cmd === "where") {
      const dir = checkerDirFor(cwd, { checkerDir });
      console.log(asJson ? JSON.stringify({ checkerDir: dir }) : dir);
      process.exit(0);
    } else if (cmd === "submit") {
      const out = submitReadyForQa(cwd, {
        gate: flags.gate,
        notes: flags.notes || "",
        artifactRef: flags.artifact || "",
        status: flags.status || "ready_for_qa",
        verdict: flags.verdict ?? null
      });
      console.log(asJson ? JSON.stringify(out, null, 2) : `Submitted gate "${out.submission.gate_id}" as ${out.submission.status}.`);
      process.exit(0);
    } else if (cmd === "run") {
      const out = await runGates(cwd, {
        configPath: flags.config || null,
        gateId: flags.gate || null,
        checkerDir,
        runs: flags.runs !== undefined ? Number(flags.runs) : undefined,
        checkerId: flags["checker-id"] ? String(flags["checker-id"]) : undefined,
        notes: typeof flags.notes === "string" ? flags.notes : undefined
      });
      if (asJson) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        for (const r of out.receipts) {
          console.log(`[${r.verdict}] ${r.gate_id} — ${r.summary} (${r.receipt_id}${r.signature ? ", ed25519" : ""})`);
        }
      }
      process.exit(out.ok ? 0 : 1);
    } else if (cmd === "verify" || cmd === "status") {
      const out = verifyGates(cwd, { configPath: flags.config || null, requireSignature: Boolean(flags["require-sig"]), checkerDir });
      if (asJson) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(`Gatule ${cmd.toUpperCase()}: ${out.verdict}`);
        for (const g of out.gates) {
          console.log(`  [${g.verdict}] ${g.gate_id}${g.reason ? ` — ${g.reason}` : ""}`);
        }
      }
      process.exit(cmd === "verify" && !out.ok ? 1 : 0);
    } else if (cmd === "ledger") {
      const l = loadLedger(cwd, { checkerDir });
      console.log(JSON.stringify(l, null, 2));
      process.exit(0);
    } else {
      console.error(`Unknown Gatule command: ${cmd}\n`);
      process.stderr.write(USAGE);
      process.exit(2);
    }
  } catch (err) {
    const code = err instanceof GatuleError && err.status === 403 ? 2 : 1;
    if (asJson) {
      console.error(JSON.stringify({ ok: false, status: err.status || 500, error: err.message }));
    } else {
      console.error(`Gatule error: ${err.message}`);
    }
    process.exit(code);
  }
}

main();
