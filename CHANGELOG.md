# Changelog

All notable changes to **GameCraft Studio** are documented in this file.

## [0.2.2-preview.1] (first public preview)

**Kimi K3.1 Pro-made, awaiting independent cold check.**

### Added
- Headless VST3 host with a licensed plugin catalog, opt-in installer, mono/stereo rendering, clip guards, and project audio integration.
- Hash-pinned Python requirements for the Pedalboard sidecar on CPython 3.12 and 3.13, Linux x86_64.
- AI development disclosure for Kimi K3.1 Pro and the AI Conglomerate team.

### Changed
- `vst_render` is admin-only; existing `vst_list` and `vst_scan` roles remain unchanged.
- Shared Chrome/CDP handling uses real page readiness, bounded target attaches and command timeouts, and reliable browser/port cleanup across QA, recording, and browser tests.

## [Unreleased] — branch `vst-plugins` (on top of `vst-host` 84ed5a6)

**Grok-made — awaiting independent cold check (Antigravity).**

### Added
- `sidecars/vst-host/plugin-catalog.json`: 16 plugins with version, official URL, archive sha256 + source, licence, kind, stereo/mono, `ship_ok`, `status` (enabled / lab / user_install / held). OB-Xd is **held** (licence conflict); TAL-NoiseMaker and TAL-Reverb-4 are **user installs only**, not redistributable. No plugin binaries in the repo.
- `sidecars/vst-host/install_plugins.py`: download + sha256-verify + extract per plugin or `all`; refuses held plugins, unaccepted vendor terms and in-repo destinations; never runs sudo/apt.
- `vst_render`: `pluginName` for multi-plugin bundles (LSP), `channelMode` (mono plugins on the stereo path), `clipGuard` (normalize / warn / fail; default normalize to -1 dBFS). Held catalog entries return 403 `HELD:`. `vst_list` returns catalog info.
- UI: VST instrument picker (installed, non-held synths from `vst_list`) next to the voice picker; warnings shown in the status line.
- Tests: `test/vst_plugins.test.mjs` (catalog, installer guards, held refusal, clip-guard + mono unit tests, LSP `pluginName`, ZamComp/ZamEQ2, ChowKick, one render per enabled plugin). Plain-boot action count unchanged (83).

## [Unreleased] — branch `vst-host`

**Grok-made — awaiting independent cold check.** Built on top of the 0.2.1 candidate (b459d74).

### Added
- **Headless VST3 host** (`server/vst-host.mjs`, `sidecars/vst-host/vst_host.py`): 3 new actions -> 83 plain-boot actions.
  - `vst_list` (all roles): plugin bundles in the VST plugins folder, voice presets, sidecar readiness.
  - `vst_scan` (admin): loads each bundle headless; reports instrument/effect and parameter names.
  - `vst_render` (builder, admin): notes (seconds, or beats with `bpm`) or a project `.mid` through an instrument, or a project `.wav` through an effect; 16-bit WAV into artifacts + Audio Assets (like `proc_sfx`). Returns peak/RMS/duration/sample rate/SHA-256.
  - Python sidecar uses Pedalboard in a local venv; first plugin Surge XT 1.3.4 (local folder, md5-verified). Plugin ids only (no paths), realpath containment for plugins and inputs, one render at a time, hard timeout, minimal env (local HOME, no DISPLAY). Missing pieces -> 503 `NOT_RUN: ...`.
  - UI: one "VST voice + VST WAV" row in the Procedural Forge box.
  - Tests: `test/vst_host.test.mjs`.

## [0.2.1] — 2026-11-30

**Grok-made fixes — awaiting independent cold check (Muse or Antigravity).** Not cold-checked yet; do not treat as release-approved until an independent checker re-runs the brief.

### Fixed
1. **Flaky browser tests**: CDP code picked `targets[0]`, which could be a built-in extension background page. New `waitForPageTarget()` (`server/cdp-browser.mjs`) only accepts `type === "page"` at the expected URL, falls back to `PUT /json/new`, and Chrome starts with `--disable-component-extensions-with-background-pages`. Used by the browser, recorder and release test.
2. **PhotoCraft WASM "CORS" error**: really a 404 — `app/photocraft-web.js` imports `./snippets/...` but the snippets ship at the release root. New `resolveWasmSubPath()` falls back (containment checked) for both `/wasm-apps/*` and the preview-origin WASM route; WASM responses and 404s now carry `Access-Control-Allow-Origin: *` / `Cross-Origin-Resource-Policy: cross-origin`.
3. **pi-gatule on real Pi 1.7.0 events**: uses `tool_call` (blocks `rust-anything setup/enable/...`, checker commands, checker-dir and `gatule.json` writes) and `agent_before_settle` (re-prompts up to `GATULE_MAX_CONTINUATIONS`, default 2, then records a block; `agent_settled` sets exit code 3). The maker no longer gets `gatule_run`/keygen by default.
4. **Gatule custody**: ledger, repairs, signing key and `pin.json` live in a checker-side dir outside the workdir (`--checker-dir`, `GATULE_CHECKER_DIR`, default `~/.gatule-checker/<name>-<hash>`). Rulebook hash is pinned; an edited rulebook fails every gate. When a pubkey is pinned, unsigned or wrong-key receipts verify as FAIL.
5. **Flaky gates and fake repairs**: each command gate runs N times (default 3, `--runs`, `gate.runs`, `defaults.runs`); any failing run = FAIL. A repair is only logged if the artifact hash changed.
6. **Receipts** carry `notes`, `environment`, `checker` (id + key fingerprint) and `run_count`/`runs[]`. Still exactly 5 verdicts.
3b. pi-gatule: harmless redirections (`2>/dev/null`) no longer count as rulebook writes, so the maker can read `gatule.json`; shell commands naming the checker root folder (globs) are blocked. Found in the real-Pi run.
4b. Rulebook pin is checked before the gate loop, so marking gates `required:false` or swapping them for decoys still verifies FAIL. Found by the CLI adversarial battery.
7. **Installer**: in-folder relative tar symlinks/hardlinks allowed (escaping or absolute still refused; zip links still refused); extract cap configurable (`--max-extract-mb`, `GAMECRAFT_MAX_EXTRACT_MB`, `fleet_install` `maxExtractMb`; default unchanged 512 MiB); fleet status counts desktop- and WASM-only installs; a release with no installable asset for the platform is now an error instead of a fake "installed" record. SHA-256 checks stay fail-closed.

### Known limits
- pi-gatule filters tool calls, but an obfuscated shell command running as the same OS user could still reach the checker dir. Real custody needs a separate OS user or seat.
- PhotoCraft's optional `fonts/manifest.txt` fetch (mode `same-origin`) is still refused from the null-origin sandbox; the fonts folder is not shipped. The app draws without it.

## [0.2.0] — 2026-12-01

Procedural 3D Voxel World & Biome Forge, Standalone Gatule Verification Harness + `pi-gatule` Pi Coding Agent Helmet, `MiniCPM5-1B v3` Local Brain Adapter, Fleet `BurnCraft`, Sandboxed `rust-anything`, 5-State QA Receipt UI, and Flake-Free Browser QA Hardening.

### Highlights
- **Pure-JS Procedural 3D Voxel World, Biome & Sculpt Forge (`server/voxel-forge.mjs`, 4 new actions → 80 plain-boot actions)**:
  - 9 tileable world biomes (`world_mosaic`, `temperate_forest`, `alpine_peaks`, `desert_canyon`, `volcanic_caldera`, `swamp_marsh`, `floating_islands`, `frozen_tundra`, `alien_crystal`) with deterministic `chunkX`/`chunkZ` tiling and optional 3D caves (`proc_voxel_terrain`).
  - 12 procedural 3D archetypes (`castle_tower`, `house`, `dungeon_room`, `bridge`, `tree`, `rock_cluster`, `chest`, `campfire`, `sword`, `spaceship`, `car`, `mech`) (`proc_voxel`) + compact JSON voxel sculpt recipe interpreter (`proc_voxel_sculpt`).
  - Exports greedy-meshed colored binary **`.glb` v2** (with ambient occlusion & 60–90% polygon reduction), mathematically guaranteed 2-manifold watertight **`.stl`** (pinch-resolved, 0 open / 0 non-manifold edges, verified by `stl_manifold` QA), **MagicaVoxel `.vox` v150**, isometric **`.png`**, and sprite-stack strip **`.png`**.
  - Added **Voxel World, Biomes & 3D Prop Forge** UI inside Assets (`public/index.html`, `public/app.mjs`) and exposed voxel actions in Paste Bridge (`game` & `fab-3d` lanes).
- **Standalone Gatule v1 Helmet & `pi-gatule` Extension (`gatule/`)**:
  - Zero-dependency standalone engine (`gatule/lib/engine.mjs`) + CLI & stdio JSON-RPC 2.0 MCP server (`gatule/bin/gatule.mjs`, exposed via `package.json` `"bin": { "gatule": ... }`): `init`, `keygen` (Node built-in Ed25519 receipt signing), `submit` (`ready_for_qa` only; `403` on self-pass), `run` (before/after TOCTOU hashing + automatic `FAIL → repair → PASS` logging into `.gatule/repairs.jsonl`), `verify` (live disk hash + Ed25519 signature check -> `STALE` on post-pass edits), `status`, `ledger`, and `mcp`.
  - **`pi-gatule` (`gatule/pi-gatule/`)**: Native Pi (`@earendil-works/pi-coding-agent`) extension & portable Agent Skill (`gatule/skill/SKILL.md`) registering 4 Gatule tools, 5 `/gatule*` commands, instant `STALE` footer pill on `write`/`edit`/`bash`, `before_tool_call` sandbox blocker against `rust-anything setup`, and `before_agent_stop`/`agent_end` completion blocker until live gates pass.
- **Fleet `BurnCraft` (73 Apps) & Sandboxed External `rust-anything`**:
  - Added [`amruthwo/BurnCraft`](https://github.com/amruthwo/BurnCraft) (GPL-3.0, WASM + MCP laser/engraver CAD, post-download only) to `server/craft-catalog.mjs` (**72 → 73 apps**).
  - Added [`erkamyaman/rust-anything`](https://github.com/erkamyaman/rust-anything) strictly as an outside sandboxed QA tool (`--rust-anything-bin` / `qa_external_run` with `engine: "rust_anything"`), with a hard `403` block on `setup`, `enable`, `disable`, `install`, `uninstall`, `go`, and `mcp` so external agent configs are never modified.
- **`MiniCPM5-1B v3` Local Brain Adapter (`server/brain-proxy.mjs`)**:
  - Built-in support for `ewin-reg/MiniCPM5-1B-Agentic-Tooluse-v3-GGUF` (`--brain-format minicpm5` or auto-detected by model name): XML `<function name="..."><param ...>` parser (including stop-token truncation and `<think>` stripping), automatic `stop: ["</function>"]`, `temperature: 0`, `chat_template_kwargs: { enable_thinking: false }`, and `<tool_response>` loop.
- **5-State QA Receipt Cards & Flake-Free Browser Tests**:
  - Fixed `public/app.mjs` + `public/styles.css` so all 5 Gatule verdicts (`PASS` green, `FAIL` red, `STALE` amber, `NOT_RUN` cyan/slate, `NOT_APPLICABLE` muted gray) render with distinct cards and verdict pills (no longer collapsing `NOT_RUN` and `STALE` into red `FAIL`) plus added the `rust-anything` engine pill.
  - Hardened headless Chrome CDP launches (`server/cdp-browser.mjs`, `server/studio-recorder.mjs`, `test/v010_release_polish.test.mjs`) with cross-platform `detectBrowserBin()`, detached process-group cleanup, 20s startup timeout, 20-attempt `/json/list` retries, `about:blank`-first `/auth/bootstrap` cookie ordering, and `--test-concurrency=4` in `package.json`.

## [0.1.0] — 2026-11-30

First public pre-release of **GameCraft Studio**: a zero-dependency Node.js v22 ESM + vanilla browser `.mjs` modular creative, game, web, 3D, print/POD, and procedural studio.

### Highlights
- **Zero-Build Core & Phone-to-PC Terminal UI**: Runs directly with `node bin/gamecraft.mjs --open` (no `npm install`, no bundler), featuring Terminal & Classic themes, `80%–140%` persisted UI scale (`Aa ▾`), single-row 6-tab mobile navigation, 1-click **Quick Start** modal, unified topbar **`Export ▾`** menu (`HTML / Godot 4 / Unity / JSON`), clean in-app Sign-In modal, and Copy Path toast notifications.
- **Hardened Trust Boundaries & Independent QA Gate Suite (Gatule v1)**:
  - 4-role RBAC (`viewer`, `builder`, `gatekeeper`, `admin`), `HttpOnly; SameSite=Strict` cookies + `X-GameCraft-Csrf`, `429` auth rate limiting, zero URL/localStorage tokens.
  - Dedicated credential-free `previewServer` hosting sandboxed browser Play (`/preview-box/<key>/play-stage.html`), Web previews, Cutscenes, and WASM Craft apps (`sandbox` CSP on both `previewServer` and `/wasm-apps/*`), with LAN wildcard binding and `--preview-public-origin`.
  - OS-isolated scene simulation (`unshare --user --net` + `prlimit` + Node `--permission`, or Docker fallback on macOS/Windows).
  - Independent `QaGateSuite` issuing hash-bound 5-state receipts (`PASS`/`FAIL`/`NOT_RUN`/`STALE`/`NOT_APPLICABLE`) into protected `.gatekeeper/qa_ledger.json`, with TOCTOU and post-edit `STALE` invalidation.
- **Built-In Pure-JS Procedural Forge & Shape Kit**:
  - Seeded pixel sprites + 4-frame sprite sheets (`proc_sprite`), 16-bit PCM WAV SFX (`proc_sfx`), seamless textures + Sobel normal maps (`proc_texture`), and BFS-verified solvable playable 2D dungeons/caves/overworlds (`proc_map`).
  - 10 watertight manifold 3D STL/OBJ primitives + 12 vector 2D SVG shapes (`shape_generate`) and headless 3D → 2D turntable photoshoot (`photoshoot_render`, plus optional `storytold/craft-libs` Rust PBR sidecar).
- **Studio Recorder & Clean Synthetic Data Factory**:
  - Browser Studio Tab / Stage `.webm` capture, 8-angle 3D → 2D photoshoot, headless Chrome CDP timelapse + `captions.srt` (`recorder_*`).
  - Secret-scrubbed, QA-linked trajectory recording (`data_factory_*`) exporting `sft_pass.jsonl`, `dpo_repairs.jsonl`, distilled `skills/`, and `SHA256SUMS.txt`.
- **Post-Download Ecosystem (Zero Third-Party Bloat in Core ZIP)**:
  - 72-app ArtCraft Fleet fail-closed `SHA256SUMS.txt` installer with read-only `fleet_check_updates` and human-tap updates.
  - Open-license stock links & local filing into `.gamecraft-tools/packs/` with SSRF redirect validation and 50 MiB streaming byte cap (`stock_*`).
  - External game engine bridges (`engine_export_godot` for Godot 4 MIT, `engine_export_unity` for Unity) preserving entity scripts & gravity, plus Tier B MIT procedural addons hub (Gaea 2.0, Dungeon Crawler 3D, Material Maker, Pixelorama, EZ-Tree, Cosmo Tree Gen) and local `SpriteBooth` bridge.
  - Zero-API-key **Chat-Surface Paste Bridge** (`gamecraft-paste/v1`) for driving Studio from ChatGPT, Claude, Gemini, or Grok strictly as `builder`.

### v0.1.0 Pre-Release Polish Fixes
- Fixed `play-stage.html` CSP (`'unsafe-eval'` inside credential-free `sandbox allow-scripts; connect-src 'none';`) so scripted games execute cleanly inside the sandboxed browser Play iframe.
- Fixed `proc_map` (`applyToScene: true`) to emit canonical `gravityY`, `bgColor`, `camera`, and `{ script: { code } }` using `ScriptRunner` `(dt, api)` / `(other, api)` hooks so spawned maps play cleanly out of the box.
- Fixed Godot 4 and Unity exporters to unwrap `ent.script.code` (never `[object Object]`) and respect `scene.gravityY` (including 4-way top-down player controls when `gravityY === 0`).
- Hardened `stock_download` with manual redirect validation (`assertSafeHttpsUrl` on every hop) and streaming byte-cap enforcement.
- Added `sandbox allow-scripts allow-downloads;` to `WASM_PREVIEW_CSP` on `/wasm-apps/*`.
- Wired `--preview-public-origin`, `--open`, and `--help` in `bin/gamecraft.mjs`, fixed LAN wildcard `previewServer` binding, fixed `applyRemoteScene` `updateHud()` `ReferenceError`, fixed Save Layout log formatting, and fixed mobile `.bottom-nav` to 6 columns.
