# `pi-gatule` — Put Pi Inside the Gatule Verification Helmet

**Gatule** (*"AI can't grade its own homework"*) wraps the minimal [Pi coding agent](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`) in an independent verification helmet with **zero npm dependencies**.

## What the Helmet Enforces (v0.2.1, tested on Pi 1.7.0)

1. **Worker/Checker Separation:** Pi (the maker) only gets `gatule_status`, `gatule_submit_ready` and `gatule_verify`. It can't run gates or issue verdicts. Gates are run by the checker (`gatule run` on the checker seat, or `gatule mcp --checker`).
2. **Checker-side custody:** signing keys, ledger, repairs log and the pinned rulebook hash live in the checker dir (`~/.gatule-checker/<project>-<hash>/`, or `GATULE_CHECKER_DIR` / `--checker-dir`), never in the maker's workdir. Verify only trusts the pinned public key: unsigned or foreign-signed receipts are FAIL, and an edited `gatule.json` is FAIL until the checker re-pins.
3. **`tool_call` blocker (before execution):** blocks `rust-anything setup|enable|disable|install|uninstall|go|mcp`, `gatule run|keygen|pin`, any tool input that touches the checker dir, and edits to `gatule.json`.
4. **Instant `STALE` pill** after `write`, `edit` or `bash` (`tool_result`).
5. **Completion gate (`agent_before_settle`):** while any required gate is not PASS, Pi gets the findings and a continuation (bounded by `maxContinuations`, default 2, env `GATULE_MAX_CONTINUATIONS`). When the bound is hit the session ends **BLOCKED** and `pi -p` exits with code 3.
6. **N-run gates:** every command gate runs N times (default 3, `runs` per gate or `defaults.runs`); any failing run = FAIL. Repairs are logged only when the artifact hash changed.
7. **Receipts (Gatule v1.1):** exactly 5 verdicts, `passed == (verdict == PASS)`, plus `notes`, `environment`, `checker` (id + pubkey fingerprint) and `run_count`/`runs`.

Honest limit: the helmet filters the maker's tool calls, but a determined, obfuscated bash payload could still reach files the OS lets it read. For real custody, own the checker dir by a different OS user or run the checker on another seat.

## 1-Minute Setup

### Option A — Install as a Pi Extension Package

```bash
# Inside your repo with GameCraft Studio / gatule:
pi install ./gatule/pi-gatule

# Maker side: create gatule.json
npx gatule init
# Checker side (separate seat / OS user): keys + rulebook pin go to the checker dir
npx gatule keygen
npx gatule pin
# Checker runs the gates after the maker submits ready_for_qa
npx gatule run --checker-id <who>
```

Or run Pi directly with the extension flag:

```bash
pi -e ./gatule/pi-gatule/index.mjs
```

### Option B — Connect via Native MCP (Pi v0.99+, Claude Code, Codex, Cursor, Windsurf)

Add the standalone stdio MCP server to your agent's MCP config:

```json
{
  "mcpServers": {
    "gatule": {
      "command": "node",
      "args": ["./gatule/bin/gatule.mjs", "mcp"]
    }
  }
}
```

### Option C — Pair with Local `MiniCPM5-1B-Agentic-Tooluse-v3-GGUF` (1 GB Offline Brain)

Run [`ewin-reg/MiniCPM5-1B-Agentic-Tooluse-v3-GGUF`](https://huggingface.co/ewin-reg/MiniCPM5-1B-Agentic-Tooluse-v3-GGUF) via `llama-server`:

```bash
llama-server -m MiniCPM5-1B-Agentic-Tooluse-v3-Q8_0.gguf --port 8080 --ctx-size 32768
```

Then point GameCraft Studio's built-in Brain Proxy directly at it (XML `<function>` parser + `stop: ["</function>"]` + `enable_thinking: false` are built in):

```bash
gamecraft --brain-url http://127.0.0.1:8080/v1 --brain-model minicpm5-1b-v3 --brain-format minicpm5
```

## Slash Commands Inside Pi

| Command | Action |
|---|---|
| `/gatule` | Show live 5-state verification status & refresh footer pill |
| `/gatule-init` | Create starter `gatule.json` in the current project |
| `/gatule-where` | Show the checker dir (keys/ledger/pin live there, not in the workdir) |
| `/gatule-verify` | Re-hash watched files on disk and check receipt integrity |
