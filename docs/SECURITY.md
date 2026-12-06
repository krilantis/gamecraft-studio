# GameCraft Studio — Security Threat Model, Trust Boundaries & Audit Guide

This document describes the Stage 5 security architecture, Gatule-compatible gate authority, remaining honest limitations, and reproducible cold-audit steps for GameCraft Studio.

---

## 1. Trust Boundaries & Isolation Architecture

| Boundary | Enforcement Mechanism | Fail Mode |
|---|---|---|
| **HTTP API Authentication** | Strict authentication on **every** `/api/*`, `/workspace-preview/*`, `/api/cutscenes/*`, and `/wasm-apps/*` route (reads and writes). Only `/healthz`, `/api/health`, static UI shell (`/`, `/public/*`, `/src/*`), `/api/auth/status`, `/api/auth/session`, and single-use `/auth/bootstrap` are unauthenticated. | `401 Unauthorized` |
| **Token Hygiene & CSRF** | Zero API tokens in `localStorage` or URL query strings (`?token=` is rejected). Browser sessions use an `HttpOnly; SameSite=Strict` cookie + required `X-GameCraft-Csrf: 1` header. All JSON mutations enforce `Content-Type: application/json` (`415` on `text/plain`) and reject cross-origin or opaque `Origin: null` headers (`403`). | `401` / `403` / `415` |
| **Role-Based Access Control (RBAC)** | Server-enforced 4-role model (`viewer`, `builder`, `gatekeeper`, `admin`) across HTTP routes and every `CommandRegistry` action. `BrainProxy` authenticates loopback calls with the `builder` role token by default (cannot call `admin` host-exec/install actions or `gatekeeper` verdicts unless explicitly granted `--brain-allow-exec`). | `403 Forbidden` |
| **Worker vs. Gatekeeper Verdict Authority** | Workers calling `workflow_update_step` or `workflow_set_steps` may only submit `pending`, `in_progress`, or `ready_for_qa` with notes/artifactRef. Only the independent `QaGateSuite` holds the internal `Symbol` authority to write verdicts (`PASS`, `FAIL`, `NOT_RUN`, `STALE`, `NOT_APPLICABLE`) and advance steps. QA receipts live in protected `.gatekeeper/qa_ledger.json`, blocked from project/web/DB APIs. | `403 Forbidden` |
| **Preview Origin & Play Stage Isolation** | A dedicated second HTTP server (`previewServer`) listens on a separate loopback host and port (`127.0.0.2:<port>` on Linux, `0.0.0.0` when `--host 0.0.0.0`, fallback `localhost:<port>`) with zero Studio cookies, zero Studio APIs, zero CORS headers, read-only per-boot capability URLs (`/preview-box/<key>/*`), `Content-Security-Policy: sandbox ...` (including `play-stage.html` with `sandbox allow-scripts; connect-src 'none'; form-action 'none';` and `/wasm-apps/*` with `sandbox allow-scripts allow-downloads`), `Referrer-Policy: no-referrer`, and sandboxed iframes (no `allow-same-origin`). | `401` / browser origin isolation |
| **Server-Side Scene Script Execution** | The Node host server never compiles or executes untrusted scene scripts with `new Function`. All server-side `play`, `step`, and `game_playtest` runs execute inside an OS-isolated child sandbox: Linux `unshare --user --net --map-root-user` (zero network) + `prlimit --cpu --fsize=0 --nofile=128` (zero disk writes, hard CPU cap) + Node `--permission --allow-fs-read=<src>,<worker>` + `--max-old-space-size=128` + stripped `env: {}` + V8 `vm` call timeouts + wall-clock `SIGKILL`. | `NOT_RUN` if OS isolation unavailable; `FAIL` on crash/timeout/denial |
| **SQLite Workspace Containment** | `db_query` validates every statement through a real SQL lexer and strict positive relational grammar allowlist (`SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, `CREATE/ALTER/DROP TABLE|INDEX|VIEW`, transactions, and read-only introspection `PRAGMA`s). Rejects `ATTACH`, `DETACH`, `VACUUM`, `LOAD_EXTENSION`, `CREATE TRIGGER`, `CREATE VIRTUAL TABLE`, and write `PRAGMA`s; opens with `{ allowExtension: false, defensive: true }`; attaches native `setAuthorizer()` on Node ≥ 24.10; verifies `PRAGMA database_list` points solely to `_webapp/app.db`. | `403 Forbidden` |
| **Suite Installer & Stock Downloader Supply Chain** | Fail-closed `SHA256SUMS.txt` verification by default (opt-out requires explicit `--allow-unverified`). Pre-extract metadata scan (`tar -tvzf` / `unzip -Z`) rejects all symlinks, hardlinks, device/FIFO nodes, zip-slip paths, and archives exceeding entry/byte/compression-ratio limits. Extracts into an isolated staging directory and verifies every file via `lstatSync` before promotion. `stock_download` enforces HTTPS-only public IPs on every manual redirect hop (blocking SSRF redirects to loopback/private IPs) and a streaming 50 MiB body cap. | Throws `403` / `413` before extraction/write |

---

## 2. Role Matrix (`server.roleTokens`)

| Role | Allowed Capabilities | Explicitly Denied |
|---|---|---|
| **`viewer`** | Read projects, workspace, assets, fleet catalog, QA status/ledger, SSE stream, HTML export. | Any write, SQL write, Brain run, QA verdict execution, host binary execution. |
| **`builder`** | Viewer + create/edit projects, scenes, `DESIGN.md`, web files, allowlisted SQLite queries, cutscenes, submit steps (`ready_for_qa`), and list VST plugins (`vst_list`). | Assigning QA verdicts (`403`), running `qa_run_gate` (`403`), modifying `.gatekeeper/qa_ledger.json` (`400`/`403`), `vst_scan` / `vst_render`, and `fleet_install` / `fleet_run` / Blender / Aseprite / PixelCraft host exec (`403`). |
| **`gatekeeper`** | Viewer + run independent QA gates (`qa_run_gate`, `qa_run_lane_suite`, `qa_external_run`) and issue hash-bound Gatule v1 receipts. | Modifying projects, scenes, web files, SQLite DB, or installing packages (`403`). |
| **`admin`** | Full Studio owner authority (primary `--token` / Studio owner cookie), including package installation and configured native fabricators. | Still **cannot** forge `workflow_update_step(passed)` directly (`403`) — verdicts must come from the independent gate engine. |

---

## 3. Gatule v1 Receipt Contract (`schema_version: 1`)

Every gate run persists an immutable receipt in `<projectsDir>/.gatekeeper/qa_ledger.json`:

```json
{
  "schema_version": 1,
  "receipt_id": "qa_...",
  "project_id": "active_workspace",
  "artifact_id": "web_responsive",
  "gate_id": "web_responsive",
  "gate_version": "2.0.0",
  "rulebook_sha256": "<sha256>",
  "artifact_sha256": "<sha256>",
  "artifact_hashes": { "web_tree": "<sha256>" },
  "verdict": "PASS | FAIL | NOT_RUN | STALE | NOT_APPLICABLE",
  "passed": true,
  "checks": [],
  "evidence": [],
  "environment": { "node": "v22.x", "platform": "linux", "arch": "x64", "isolation": "...", "browser": "..." },
  "checked_at": "2026-11-30T00:00:00.000Z",
  "ledger_hmac": "<hmac-sha256>"
}
```

- **TOCTOU Protection:** Artifact hashes are snapshotted **before** and **after** gate execution. If any hash changes mid-run, the receipt is recorded as **`STALE`** (`passed: false`).
- **Post-Pass Invalidation:** Editing a scene, `DESIGN.md`, web file, or SQLite database automatically checks all `PASS`ed workflow steps and flips modified steps to **`STALE`**.

---

## 4. Remaining Limitations (Honest Scope)

1. **OS Sandbox Portability:** Native `unshare --user --net` + `prlimit` isolation is Linux-specific. On macOS/Windows hosts, operators must supply a container image via `GAMECRAFT_SANDBOX_DOCKER_IMAGE`; otherwise server-side playtest/step refuses unsandboxed execution and returns `NOT_RUN` / `503`.
2. **SQLite on Node 22 vs. Node 24+:** `node:sqlite`'s native C-level `setAuthorizer()` (Node 24.10+) and `defensive` mode (Node 24.12+) are wired automatically when present, while Node 22 relies on the strict positive SQL lexer/grammar allowlist + `allowExtension: false` + post-query `PRAGMA database_list` verification.
3. **Transport Encryption on LAN:** GameCraft serves plain HTTP on localhost/LAN. For remote or untrusted networks, bind to `127.0.0.1` and front with Tailscale, WireGuard, or an HTTPS reverse proxy so bearer tokens and `HttpOnly` cookies are encrypted in transit.
4. **Cross-Process Receipt Signatures:** Studio's live `ledger_hmac` uses a per-boot ephemeral HMAC key, while standalone **Gatule** (`gatule keygen` / `gatule/lib/engine.mjs`) provides persistent **Ed25519** cryptographic receipt signatures (`.gatule/signing.key` + `.pub`) verified against live disk hashes on every `gatule verify` and `pi-gatule` completion gate.
5. **External Verification Tools (`rust-anything`):** `rust-anything` is invoked strictly as an outside read-only verification tool (`analyze`, `gate`, `diff`, `report`, `bench`, `fuzz`, `profile`, `doctor`). Both `QaGateSuite` and `pi-gatule` hard-block `setup`, `enable`, `disable`, `install`, `uninstall`, `go`, and `mcp` (`403`) so it can never rewrite external agent configs.
6. **Strict WASM Policy:** Local WASM apps run on the isolated credential-free preview origin inside `<iframe sandbox="allow-scripts allow-downloads">`. Apps requiring `SharedArrayBuffer` (COOP/COEP) or Studio-origin credentials will not weaken this sandbox policy.

---

## 5. Reproducible Cold Audit Instructions

```bash
# 1. Extract the ZIP into a clean disposable directory (zero npm install!)
mkdir -p /tmp/gamecraft-audit && unzip -q gamecraft-studio.zip -d /tmp/gamecraft-audit
cd /tmp/gamecraft-audit

# 2. Run the full test suite (all 79 tests including Stage 5 negative controls, Paste Bridge, Lap 1–6, v0.1.0 live Chrome Play E2E & v0.2.0 Voxels/Gatule/Pi-Helmet/MiniCPM5)
npm test

# 3. Verify pristine platformer standalone HTML export SHA-256
node -e "import('./src/templates/index.mjs').then(async ({getTemplate}) => {
  const {buildStandaloneHtml} = await import('./src/export/html.mjs');
  const {createHash} = await import('node:crypto');
  console.log(createHash('sha256').update(buildStandaloneHtml(getTemplate('platformer'))).digest('hex'));
})"
# Expected: 387373732be65fca4ef5b7f5671b8bc9a15347360c4fdc10ec5281975f1c102b

# 4. Run only the Stage 5 adversarial negative-control suite
node --test test/security_and_gates.test.mjs
```
