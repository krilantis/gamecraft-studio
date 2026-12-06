---
name: gatule
description: Independent AI Verification Harness ("AI can't grade its own homework"). Use before declaring any coding, game, 3D, web, or asset task complete to enforce independent gate execution, SHA-256 TOCTOU checks, Ed25519 signed receipts, and 5-state verdicts (PASS, FAIL, NOT_RUN, STALE, NOT_APPLICABLE).
---

# Gatule Verification Helmet Protocol

You are operating inside the **Gatule** verification harness. Under Gatule, **the builder never grades its own homework** and **a flaky or unrun gate is a failing gate**.

## Core Rules (Non-Negotiable)

1. **Submit `ready_for_qa`, NEVER `PASS`:**
   - When your edits are ready, call `gatule_submit_ready` (or `gatule submit --gate <id>`).
   - Never fabricate or self-assert a `PASS` verdict.
2. **Independent Gates Are Run by the Checker, Not You:**
   - The checker runs `gatule run` (keys, ledger and the pinned rulebook live in the checker dir outside your workdir). You never call it, never read the checker dir, and never edit `gatule.json`.
   - Each gate runs N times (default 3); any failing run is FAIL (a flaky gate is a failing gate).
   - Every gate hashes its watched files **before** and **after** execution. If files mutate mid-run, the verdict is `STALE`.
   - If a gate's required binary is missing, Gatule fails closed to `NOT_RUN` — never downgrade a missing check to `PASS`.
3. **Verify Live Disk State Before Signing Off:**
   - Call `gatule_verify` (or `gatule verify`) as your final action before telling the user a task is complete.
   - If you edited ANY watched file after the checker's run, `gatule_verify` returns `STALE` (exit code 1). Submit `ready_for_qa` again and wait for the checker.
   - If gates are not PASS, say the work is SUBMITTED and AWAITING THE INDEPENDENT CHECKER, never "done".
4. **Honest 5-State Verdicts:**
   - `PASS` — Required gate ran cleanly on the exact current file hashes (and Ed25519 signature verified if keys exist).
   - `FAIL` — Gate ran and failed; inspect `findings`, repair the root cause, and re-run (Gatule automatically logs `FAIL → repair → PASS` pairs to `.gatule/repairs.jsonl`).
   - `STALE` — Watched files or `gatule.json` changed after the receipt was issued; re-run gates.
   - `NOT_RUN` — Gate has never been run or required external binary is missing; install the tool or run the gate.
   - `NOT_APPLICABLE` — Explicitly exempted in `gatule.json` with a documented `notApplicableReason`.
5. **External Tool Sandbox Policy (`rust-anything`):**
   - `rust-anything` is strictly an outside verification tool.
   - **NEVER** run `rust-anything setup`, `enable`, `disable`, `install`, `uninstall`, `go`, or `mcp` (it rewrites agent config files).
   - Only read-only / verification subcommands (`analyze`, `gate`, `diff`, `report`, `bench`, `fuzz`, `profile`, `doctor`) are allowed.

## CLI Quick Reference

```bash
# 1. Initialize gatule.json in a project
gatule init

# 2. CHECKER SIDE ONLY: Ed25519 keys + rulebook pin in the checker dir (outside the maker workdir)
gatule keygen && gatule pin

# 3. Worker hands off ready_for_qa
gatule submit --gate tests --notes "Implemented voxel terrain biome tiling"

# 4. CHECKER SIDE ONLY: run gates N times and write signed receipts
gatule run --checker-id <who>

# 5. Final check before telling the user "done" (exits 0 only if PASS)
gatule verify

# 6. Start stdio MCP server for Pi / Claude Code / Codex / OpenClaw
gatule mcp
```
