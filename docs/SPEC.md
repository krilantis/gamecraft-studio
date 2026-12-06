# GameCraft Engine & WebUI — Technical Specification

## 1. Goals & Constraints
- **Zero-build stack**: Node.js v22+ native ESM (`"type": "module"`), vanilla HTML5, CSS, and browser-native `.mjs` modules. No bundler, transpiler, or third-party runtime dependencies.
- **Universal ESM runtime**: The core engine (`src/engine/*.mjs`) executes identically in:
  1. The browser `<canvas>` editor/player,
  2. Node.js v22 unit tests (`node --test`), and
  3. Exported standalone single-file `.html` builds.
- **Phone-to-PC responsive WebUI**: Usable from `360px` mobile viewports (zero horizontal overflow, `44px+` touch targets, virtual D-pad/buttons) up to `1280px+` multi-pane desktop workstations.

---

## 2. File Layout

```text
game-engine-/
├── package.json                 # "version": "0.2.2-preview.1", "type": "module", bin: gamecraft + gatule, scripts: start, install-suite, generate-data, test
├── LICENSE                      # MIT License
├── CHANGELOG.md                 # Release changelog (v0.1.0, v0.2.0, v0.2.1, v0.2.2-preview.1)
├── bin/
│   ├── gamecraft.mjs            # CLI entrypoint (--open, --help, --port, --host, --preview-host/port/public-origin, --projects-dir, --assets-dir, --tools-dir, --project, --token, --*-token, --brain-*, --artcraft-bridge, --craft-mcp-bin, --blender-bin, --aseprite-bin, --pixelcraft-bin, --craft-anything-bin, --rea-bin, --rust-anything-bin, --pixely-cmd, --chrome-bin)
│   ├── install-suite.mjs        # Fail-closed SHA-256 CLI fetcher (--pack core|...|all, --include-wasm, --include-source, --list-stock, --build-photoshoot, --dry-run, --allow-unverified, --status)
│   └── generate-data.mjs        # Headless Clean Synthetic Data Factory CLI (--list-seeds, --dry-run, --brain-url/model/key, --bundle-name)
├── gatule/                      # Standalone Gatule v1 Verification Helmet, CLI, stdio MCP server & Pi Coding Agent extension
│   ├── bin/gatule.mjs           # CLI (init, keygen, submit, run, verify, status, ledger, mcp) + zero-dep stdio JSON-RPC 2.0 MCP server
│   ├── lib/engine.mjs           # Ed25519 receipt signing, TOCTOU before/after hashing, 5-state verdicts, rust-anything sandbox guard, repair ledger
│   ├── pi-gatule/               # Pi (@earendil-works/pi-coding-agent) extension package (4 tools, 5 /gatule commands, STALE-on-edit, stop-blocker)
│   └── skill/SKILL.md           # Portable Agent Skill (Pi, Antigravity, Claude Code, Codex, OpenClaw, Gemini CLI)
├── server/
│   ├── app.mjs                  # Strict-auth HTTP router, 4-role RBAC, 429 rate limit, HttpOnly/CSRF sessions, & separate credential-free Preview HTTP server (play-stage, web, cutscene, wasm)
│   ├── session.mjs              # Live StudioSession (zero host ScriptRunner; routes play/step through OS sandbox, preserves reset snapshot, emits mutation stale hooks, SSE)
│   ├── sandbox-sim.mjs          # OS-isolated scene sandbox runner (Linux unshare --net + prlimit --cpu --fsize=0 + Node --permission / hardened Docker fallback, fail-closed NOT_RUN)
│   ├── sim-worker.mjs           # Short-lived sandboxed simulation worker with isolated vm timeouts
│   ├── cdp-browser.mjs          # Zero-dependency raw Chrome DevTools Protocol (CDP) headless responsive QA runner (360/720/1280px, hardened retries & process-group cleanup)
│   ├── command-registry.mjs     # Server-enforced 4-role RBAC CommandRegistry (83 plain-boot actions across viewer / builder / gatekeeper / admin)
│   ├── brain-proxy.mjs          # Server-side LLM proxy (builder role by default; OpenAI, Anthropic, and MiniCPM5-1B v3 XML tool-use formats, history, DESIGN.md, Undo)
│   ├── paste-bridge.mjs         # Zero-API-key Chat-Surface Paste Bridge (gamecraft-paste/v1 atomic builder execution)
│   ├── data-factory.mjs         # Clean Synthetic Data Factory (secret-scrubbed QA-linked SFT/DPO/skills bundles + SHA256SUMS.txt)
│   ├── studio-recorder.mjs      # Studio Recorder, headless CDP timelapse, beat timeline & SubRip captions.srt
│   ├── shape-library.mjs        # Parametric 3D (10 watertight STL/OBJ) + 2D (12 SVG) Shape Kit
│   ├── open-stock-catalog.mjs   # Post-download Open Stock directory links & SSRF/cap-hardened local pack filer (.gamecraft-tools/packs/)
│   ├── pbr-photoshoot.mjs       # Built-in zero-dep Node CPU 3D -> 2D rasterizer + optional craft-libs Rust PBR sidecar router
│   ├── engine-bridges.mjs       # External Game Engines bridge (Godot 4 MIT + Unity post-download links & 1-click project exporters)
│   ├── procgen-kit.mjs          # Pure-JS Procedural Forge (sprites + 4-frame sheets, 16-bit PCM WAV SFX, seamless textures + Sobel normals, BFS-verified playable 2D maps)
│   ├── voxel-forge.mjs          # Pure-JS 3D Voxel World, Terrain (9 tileable biomes + caves), 12 Archetypes & JSON Sculpt Forge (greedy GLB v2, watertight 2-manifold STL, .vox v150, iso & sprite-stack PNGs)
│   ├── procgen-addons.mjs       # Tier B MIT Specialist Addons Hub (Gaea 2.0, Dungeon Crawler 3D, Material Maker, Pixelorama, EZ-Tree, Cosmo Tree Gen) & local SpriteBooth bridge
│   ├── craft-catalog.mjs        # Verified 73-app official + community ArtCraft fleet catalog (incl. BurnCraft) & 8 install packs
│   ├── suite-installer.mjs      # Fail-closed SHA-256 fetcher with symlink/hardlink blocking, bomb limits, staging verification & read-only update check
│   ├── craft-fleet.mjs          # Universal Craft Fleet Router (craft-ai-mcp + artcraft-command-bridge + direct community CLIs + WASM registry)
│   ├── workspaces.mjs           # 6 Modular Workspace Lanes, worker-vs-gatekeeper verdict authority, stale hash invalidation, & strict-allowlist Node 22 SQLite engine
│   ├── qa-suite.mjs             # Gatule-compatible independent QA Gate Engine (schema_version: 1, 5-state verdicts, TOCTOU guard, GLB v2 geometry/manifold, CDP browser, OS sandbox, sandboxed rust-anything, protected .gatekeeper ledger)
│   ├── artcraft-bridge.mjs      # Fabricator 1: Optional MCP stdio artcraft-command-bridge adapter (5 tools)
│   ├── blender-runner.mjs       # Fabricator 2: Optional headless Blender runner (scripts, 2.5D bake, GLB verify)
│   ├── cutscene-kit.mjs         # Fabricator 3: Procedural HTML5 canvas cutscene & 7-style kit (MIT animate-inspired)
│   ├── aseprite-runner.mjs      # Fabricator 4: Optional headless Aseprite runner + built-in Lua library (4 actions)
│   ├── lua/                     # Built-in MIT Aseprite Lua library (starter_template, export_sheet, border_check, palette_lock, sprite_info)
│   ├── pixelcraft-runner.mjs    # Fabricator 5: Optional PixelCraft CLI adapter (asad-albadi/PixelCraft primary, AsQqqq compatible)
│   ├── http.mjs                 # Minimal HTTP helper
│   ├── storage.mjs              # Local JSON project persistence (blocks reserved _ / . IDs) & ArtCraft asset scanner
│   └── exporter.mjs             # Standalone HTML exporter bridge
├── sidecars/
│   └── craft-photoshoot/        # Optional Rust PBR turntable sidecar using storytold/craft-libs (post-installed via --build-photoshoot)
├── public/
│   ├── index.html               # Responsive Terminal/Classic WebUI shell (Quick Start, Export menu, Sign-In modal, Toast bar, Voxel Forge, sandboxed 6-mode Center Viewport, modular windows)
│   ├── styles.css               # Mobile-first Terminal & Classic CSS, 80-140% UI scale, 6-column mobile nav, 5-state QA receipt cards & badges, modals & viewports
│   ├── dock.mjs                 # WindowManager (drag, resize, dock/anchor, custom boxes, named presets, lane layouts)
│   ├── viewports.mjs            # Zero-dependency Multi-Mode Center Viewport (2D Game, 3D STL/OBJ/GLB, 2D Sheet, Web+SQLite, Media, WASM)
│   ├── paste-bridge.mjs         # Browser UI controller for Chat-Surface Paste Bridge
│   ├── recorder.mjs             # Browser MediaRecorder (tab/canvas .webm), 8-angle turntable & beat timelapse UI
│   └── app.mjs                  # WebUI controller (HttpOnly cookie + CSRF auth, sandboxed Play iframe, Voxel & Procedural Forge, Engine Exports, 5-state QA & Data Factory)
├── src/
│   ├── engine/                  # Universal ESM 2D/2.5D engine (index, loop, world, physics, input, audio, scripts, renderer, serialize)
│   ├── export/html.mjs          # Bundles src/engine/* + scene JSON into standalone single-file .html
│   └── templates/               # Starter templates (index, platformer, arena, blank)
├── test/                        # 16 zero-dep Node test suites (71 tests)
│   ├── engine.test.mjs
│   ├── server_and_export.test.mjs
│   ├── agent_api.test.mjs
│   ├── fabricators.test.mjs
│   ├── fleet.test.mjs
│   ├── workspaces.test.mjs
│   ├── qa_suite.test.mjs
│   ├── security_and_gates.test.mjs
│   ├── paste_bridge.test.mjs
│   ├── lap1_lap2_data_factory.test.mjs
│   ├── recorder.test.mjs
│   ├── lap4_shapes_stock_photoshoot.test.mjs
│   ├── lap5_security_engines.test.mjs
│   ├── lap6_procgen_addons.test.mjs
│   ├── v010_release_polish.test.mjs
│   └── v020_voxels_gatule_brain.test.mjs
├── docs/
│   ├── SPEC.md
│   ├── SECURITY.md
│   └── PASTE-BRIDGE.md
└── README.md
```

---

## 3. Module Boundaries & Engine Runtime (`src/engine/`)

### 3.1 Fixed-Timestep Loop (`loop.mjs`)
- **Tick rate**: Fixed `60 Hz` (`FIXED_DT = 1 / 60` s). Frame delta is clamped to `<= 0.1` s to prevent spiral-of-death after tab backgrounding.
- **Modes**:
  - `edit`: Rendering and pointer selection/drag are active; physics and scripts do not advance.
  - `play`: On transition `edit -> play`, `world.snapshot()` captures a deep clone of the pre-Play scene JSON. Physics, input, and scripts step at `60 Hz`.
  - `paused`: Halts simulation steps while preserving current Play state.
  - `reset()`: Restores the exact pre-Play snapshot and returns to `edit` mode.

### 3.2 Entity-Component World (`world.mjs`)
Entities are plain serializable objects with a unique `id`, `name`, `active` flag, and optional component maps:
- **`transform`**: `{ x, y, w, h, rotation, scaleX, scaleY, z }` (`z` or `y` used for 2.5D draw sorting).
- **`sprite`**: `{ kind: "rect" | "circle" | "emoji" | "svg" | "image", color, text, src, frame, frameW, frameH, flipX, shadow }`.
- **`physics`**: `{ vx, vy, gravityScale, bounce, friction, isStatic, grounded }`.
- **`collider`**: `{ type: "aabb", solid: boolean, trigger: boolean, tag: string }`.
- **`script`**: `{ code: string }` defining optional `onStart(api)`, `onUpdate(dt, api)`, `onCollide(other, api)`.
- **`camera`** (scene-level + optional target entity id): `{ targetId, x, y, zoom, bounds: { minX, minY, maxX, maxY } | null }`.

### 3.3 Physics & AABB Collision (`physics.mjs`)
- Applies scene gravity (`gravityY`, default `980` px/s² for platformer, `0` for top-down) scaled by `physics.gravityScale`.
- Integrates `vx`, `vy` with `friction` damping; skips integration when `isStatic === true`.
- **AABB Solver**:
  - Sweeps/resolves X then Y axes against all `collider.solid === true` entities.
  - Sets `physics.grounded = true` on downward solid contact; applies `bounce` restitution when `bounce > 0`.
  - Emits collision pairs for both `solid` and `trigger` overlaps, invoking `script.onCollide(other, api)` on participating entities.

### 3.4 Input Manager (`input.mjs`)
- Tracks digital buttons (`left`, `right`, `up`, `down`, `jump`, `action`) and normalized axes (`axes.x`, `axes.y` in `[-1, 1]`).
- **Keyboard bindings**: `WASD` + `Arrow*` for movement, `Space` for `jump`, `E` / `Enter` for `action`.
- **Touch / Pointer virtual controls**: Exposes `setVirtualInput(key, pressed)` bound to the WebUI D-pad and `A` (`jump`) / `B` (`action`) buttons, plus edge-triggered `justPressed(key)` per tick.

### 3.5 Procedural WebAudio (`audio.mjs`)
- Lazily initializes `window.AudioContext || window.webkitAudioContext` on first user gesture.
- Built-in synth presets using oscillators + gain envelopes (no external audio files required):
  - `jump`: upward frequency sweep (`220 Hz -> 520 Hz`, `120 ms`).
  - `coin`: two-tone chime (`880 Hz -> 1320 Hz`, `140 ms`).
  - `hit`: short square/noise burst (`140 Hz -> 60 Hz`, `100 ms`).
  - `win`: 3-note ascending arpeggio (`523 / 659 / 784 Hz`).
- **Silent degradation**: When `AudioContext` is missing (Node tests, headless browsers, or blocked autoplay), all `play(name)` calls are safe no-ops.

### 3.6 Script Runner (`scripts.mjs`)
- Compiles per-entity `script.code` once on `play` start using `new Function("exports", code)` returning `{ onStart, onUpdate, onCollide }`.
- Exposes a clean `api` object to scripts:
  - `api.entity` (current entity), `api.world` (`findByName`, `findByTag`, `spawn`, `destroy`),
  - `api.input` (`isDown`, `justPressed`, `axes`),
  - `api.audio` (`play("jump" | "coin" | "hit" | "win")`),
  - `api.scene` (`score`, `setScore`, `win`, `reset`).
- Runtime exceptions in user scripts are caught per entity, logged to the WebUI console drawer, and never crash the main loop.

### 3.7 Renderer (`renderer.mjs`)
- Draws to `CanvasRenderingContext2D` with `camera` transform (pan, zoom, clamped to `bounds`).
- Supports `2d` (draw by `z` order) and `2.5d` (draw by `z` then `y + h`, with optional ground drop-shadow ellipses).
- Caches decoded `Image` objects for `dataURL` / SVG / ArtCraft sprite assets so frame rendering stays allocation-free.

---

## 4. State Model (Scene JSON v1)

```json
{
  "version": 1,
  "name": "Platformer Demo",
  "mode25d": false,
  "gravityY": 980,
  "bgColor": "#161922",
  "camera": {
    "targetId": "player",
    "x": 0,
    "y": 0,
    "zoom": 1,
    "bounds": { "minX": 0, "minY": 0, "maxX": 1600, "maxY": 900 }
  },
  "assets": [
    { "id": "hero_idle", "name": "hero_idle.svg", "kind": "svg", "src": "data:image/svg+xml;..." }
  ],
  "entities": [
    {
      "id": "player",
      "name": "Player",
      "active": true,
      "transform": { "x": 80, "y": 240, "w": 32, "h": 40, "rotation": 0, "scaleX": 1, "scaleY": 1, "z": 10 },
      "sprite": { "kind": "rect", "color": "#4ade80", "shadow": true },
      "physics": { "vx": 0, "vy": 0, "gravityScale": 1, "bounce": 0, "friction": 0.82, "isStatic": false, "grounded": false },
      "collider": { "type": "aabb", "solid": true, "trigger": false, "tag": "player" },
      "script": { "code": "exports.onUpdate = (dt, api) => { /* ... */ };" }
    }
  ]
}
```

---

## 5. Responsive WebUI, Modular Windows & Presets (`public/`)

| Breakpoint | Layout | Navigation & Controls |
| :--- | :--- | :--- |
| **Phone (`360px–767px`)** | Full-viewport `100dvh` vertical stack, `overflow-x: hidden`. | Compact top bar (`Play/Pause/Reset`, `Template`, `Windows ▾`, `Sync`, `Save/Load/Export`). Center `<canvas>` stage with translucent touch D-pad (bottom-left) + `A`/`B` buttons (bottom-right) in Play mode. `44px+` bottom tab bar toggling **Scene**, **Inspector**, **Assets**, and **Code** windows. |
| **Fold / Tablet (`768px–1279px`)** | Flexible dockable slots (`top`, `left`, `right`, `bottom`) + floating window layer. | Touch controls auto-shown on coarse pointers (`pointer: coarse`); windows can float or dock cleanly without zoom-out. |
| **Desktop (`>=1280px`)** | Multi-pane dockable workstation (`Scene` + `Assets` left, `<canvas>` center, `Inspector` + `Code` right) + floating windows. | Full keyboard shortcuts (`Space`, `WASD`, `Arrows`, `E`), mouse entity selection & drag-to-move in Edit mode. |

### Window Manager (`dock.mjs`)
- **Movable & Resizable**: Drag any window header to reposition; drag `.gc-win-resize` on floating windows or edge splitters on docked slots to resize.
- **Dock / Anchor Anywhere**: Drop onto **Top / Left / Right / Bottom** drop zones or use the window header `<select>` (`Float`, `Dock Left`, `Dock Right`, `Dock Bottom`, `Dock Top`).
- **Custom Boxes**: Create custom **Notes / Pad**, **Quick Actions**, or **Live Stats** windows from the **Windows ▾** menu.
- **Named Configurations**: Save, load, switch, and delete named workspace layouts (`gamecraft_workspace_presets_v1` in `localStorage`), alongside active workspace persistence (`gamecraft_workspace_v2`).

---

## 6. Server API, Agent Control API & ArtCraft Integration (`server/`)

All endpoints return JSON (`application/json`) unless noted:
- `GET /healthz` / `GET /api/health` — Returns `{ ok: true, node: process.version, agentApi: true }`.
- `GET /api/templates` — Lists built-in starter templates (`platformer`, `arena`, `blank`) and their Scene JSON.
- `GET /api/projects` / `POST /api/projects` / `GET|PUT /api/projects/:id` — Lists, creates, reads, or updates saved `.json` projects in local workspace storage.
- `GET /api/assets` — Lists built-in procedural SVG/shape presets plus any imported user or ArtCraft assets.
- `POST /api/assets/import` — Imports a validated SVG/PNG asset into the Asset Library.
- `POST /api/export/html` — Accepts `{ scene }`, bundles `src/engine/*.mjs` + `scene` JSON, and returns a self-contained `text/html` document ready for offline/mobile play.

### Agent Control API (`/api/agent/*`), Strict Auth, 4-Role RBAC & Live Studio Sync
- **Strict Auth & 4-Role RBAC**: Every `/api/*` read and write route requires authentication via `Authorization: Bearer <token>`, `x-api-token: <token>`, or `HttpOnly; SameSite=Strict` session cookie (`POST /api/auth/session` or single-use `GET /auth/bootstrap?code=...`). Query-string `?token=` is **rejected (`401`)**. All JSON mutations require `Content-Type: application/json` (`415` on `text/plain`), same-origin `Origin`, and `X-GameCraft-Csrf: 1` for cookie sessions. Four server-enforced roles (`viewer`, `builder`, `gatekeeper`, `admin`) govern both HTTP routes and every `CommandRegistry` action.
- **Dedicated Credential-Free Preview Server**: A second HTTP server listens on a separate loopback host/port (`127.0.0.2:<port>`) serving read-only capability-scoped `/preview-box/<key>/{web,cutscene,wasm,artifacts}/*` with strict CSP `sandbox` headers and zero Studio cookies/tokens.
- **Two-Way Live Sync**: `GET /api/agent/events` streams SSE updates (`connected`, `scene_changed`, `transport`, `score`, `win`, `asset_imported`, `log`, `design_changed`, `brain_*`, `workspace_changed`, `workflow_updated`, `qa_result`) using the `HttpOnly` cookie or `Authorization` header (zero URL token).
- `GET /api/fabricators` — Authenticated availability status for ArtCraft, Blender, Aseprite (+ Lua library list), PixelCraft, Craft Fleet, and Procedural Cutscenes.
- `GET /api/agent/actions` — Lists registered commands filtered to the caller's authorized RBAC role with descriptions, `roles`, and JSON `inputSchema`.
- `POST /api/agent/actions/:name` & `POST /api/agent/action` — Executes any role-authorized core, workspace, QA, or fabricator action:
  - **Core Studio (25 actions)**: `get_scene`, `set_scene`, `update_scene`, `load_template`, `list_templates`, `save_project`, `load_project`, `list_projects`, `spawn_entity`, `update_entity`, `delete_entity`, `set_entity_script`, `play` & `step` (OS-isolated sandbox), `pause`, `reset`, `set_input`, `get_state`, `get_console_logs`, `import_asset`, `list_assets`, `undo`, `get_design_md`, `set_design_md`, `export_html`.
  - **Fabricator 1 — ArtCraft MCP Bridge (5 actions, optional)**: `artcraft_apps`, `artcraft_discover`, `artcraft_run`, `artcraft_cli`, `artcraft_help`.
  - **Fabricator 2 — Headless Blender Runner (4 actions, optional)**: `blender_status`, `blender_run_script`, `blender_bake_spritesheet`, `blender_verify_glb`.
  - **Fabricator 3 — Procedural Cutscene & Style Kit (3 actions, built-in)**: `cutscene_styles`, `cutscene_build`, `cutscene_list`.
  - **Fabricator 4 — Headless Aseprite + Lua Library (4 actions, optional)**: `aseprite_status`, `aseprite_list_scripts`, `aseprite_run_lua`, `aseprite_export_sheet`. Never bundles the Aseprite binary.
  - **Fabricator 5 — PixelCraft CLI Adapter (4 actions, optional)**: `pixelcraft_status` (`asad-albadi/PixelCraft` primary), `pixelcraft_commands`, `pixelcraft_run`, `pixelcraft_cli`.
  - **Universal Craft Fleet & Fail-Closed Post-Installer (7 actions, always registered)**: `fleet_catalog`, `fleet_status`, `fleet_install` (`admin`, fail-closed `SHA256SUMS.txt` + symlink/hardlink rejection + archive bomb limits), `fleet_check_updates` (read-only upstream check for human-tap updates), `fleet_discover`, `fleet_run` (`admin`), `fleet_wasm_apps`.
  - **Modular Workspaces, Guided Workflows & Restricted SQLite (9 actions, always registered)**: `workspace_list`, `workspace_get`, `workspace_set`, `viewport_set_mode`, `workflow_set_steps` & `workflow_update_step` (worker submissions only — `403` on self-passing verdicts), `webapp_write_file`, `webapp_list_files`, `db_query` (positive SQL grammar allowlist blocking `ATTACH`/`VACUUM`/`load_extension`/write `PRAGMA`s + Node 24 native authorizer hook).
  - **Independent Gatule-Compatible QA Gate Engine (5 actions, always registered)**: `qa_status`, `qa_run_gate` (`gatekeeper`/`admin`; `game_playtest` in OS sandbox, `stl_manifold` with full GLB v2 geometry parser, `web_responsive` via zero-dep raw CDP headless Chromium, `web_bundle`, `db_schema`, `design_tokens`, `sprite_hygiene`, `artifact_exists`, `cutscene_ready`, `audio_assets`, `full_pass`), `qa_run_lane_suite`, `qa_ledger` (protected `.gatekeeper/qa_ledger.json`, `schema_version: 1` Gatule receipts with `PASS`/`FAIL`/`NOT_RUN`/`STALE`/`NOT_APPLICABLE` + TOCTOU & post-edit stale invalidation), `qa_external_run`.
  - **Clean Synthetic Data Factory (3 actions, always registered)**: `data_factory_status`, `data_factory_record`, `data_factory_export`.
  - **Studio Recorder, CDP Timelapse & SRT (4 actions, always registered)**: `recorder_status`, `recorder_start`, `recorder_capture`, `recorder_stop`.
  - **Parametric Shape Kit, Open Stock & Headless Photoshoot (8 actions, always registered)**: `shape_list`, `shape_generate`, `stock_catalog`, `stock_file_asset`, `stock_download` (SSRF redirect + streaming 50 MiB cap), `stock_import`, `photoshoot_status`, `photoshoot_render`.
  - **External Game Engine Bridges (3 actions, always registered)**: `engine_status`, `engine_export_godot`, `engine_export_unity`.
  - **Pure-JS Procedural Forge, 3D Voxel Forge & MIT Addons / SpriteBooth Bridge (12 actions, always registered)**: `proc_catalog`, `proc_sprite`, `proc_sfx`, `proc_texture`, `proc_map`, `voxel_catalog`, `proc_voxel_terrain`, `proc_voxel`, `proc_voxel_sculpt`, `addons_catalog`, `spritebooth_status`, `spritebooth_import`.
  - *(Total plain-boot registry surface: **83 actions** across core, cutscenes, fleet, workspaces, QA, data factory, recorder, shapes/stock/photoshoot, engine bridges, procedural 2D forge, procedural 3D voxel forge, headless VST3 host, and addons — plus up to 17 optional native fabricator actions when local binaries are detected.)*
- **Brain Proxy (`/api/agent/brain/*`) & Chat-Surface Paste Bridge (`/api/paste-bridge/*`)**:
  - `BrainProxy` authenticates loopback calls using the server-enforced **`builder`** role token by default (`--brain-allow-exec` required to grant `admin` host-exec actions). Supports `openai`, `anthropic`, and local `minicpm5` (XML `<function>` parser + `stop: ["</function>"]` + `enable_thinking: false`). Provider keys never leave the server.
  - `PasteBridge` (`docs/PASTE-BRIDGE.md`) lets any browser chat AI (ChatGPT, Claude, Gemini, Grok) drive Studio with zero API key via atomic `builder`-scoped `gamecraft-paste/v1` blocks.

### ArtCraft CLI / Asset Workflow
- Passing `--assets-dir <path>` to `bin/gamecraft.mjs` mounts a local ArtCraft output folder so assets appear in `GET /api/assets` and the Assets drawer.
- Audio assets (`kind: "audio"`) sync into [`AudioSystem`](../src/engine/audio.mjs) on Play start, preview on click, play via `api.audio.play(name, { loop, volume })`, stop cleanly on `reset()`, and bundle into standalone HTML exports.
- Post-install full fleet download via CLI: `npm run install-suite -- --pack core|all|3d-cad|web-db|game-2d|print-pod|media [--include-wasm] [--include-source] [--list-stock] [--build-photoshoot] [--dry-run] [--allow-unverified]`.

---

## 7. Test Plan (`node --test --test-concurrency=4` — 16 suites, 71 tests)
1. `engine.test.mjs`: 60 Hz fixed-timestep accumulation, dt clamping, `play`/`reset` snapshots, gravity & AABB solid/trigger physics, world CRUD, script hooks & error isolation, headless `AudioSystem` fallback, and all 3 starter templates.
2. `server_and_export.test.mjs`: Static serving, `healthz`, authenticated `templates`, `projects` CRUD & path-traversal rejection, `assets` import validation, and standalone HTML export.
3. `agent_api.test.mjs`: `/api/agent/*` auth, RBAC `CommandRegistry` introspection, end-to-end named action execution, `get_state` + pristine `platformer` `export_html` SHA-256 (`38737373…`), custom WAV audio import, `set_input`, `import_asset`, `undo`, `DESIGN.md`, builder-scoped OpenAI + Anthropic `BrainProxy` round-trips, history/clear, mid-task stop, and header-authenticated SSE sync.
4. `fabricators.test.mjs`: Fabricators 1–5 (ArtCraft MCP, Headless Blender, Procedural Cutscenes + CSP sandbox, Headless Aseprite + 5-script Lua library, PixelCraft CLI adapter).
5. `fleet.test.mjs`: 73-app Catalog + packs (including `BurnCraft`), `asad-albadi/PixelCraft` primary, SHA-256 mismatch rejection, zip-slip protection, binary + WASM + source archive install, authenticated `/wasm-apps/` & isolated preview origin hosting, direct community CLI discovery/run + auto-import, and `craft-ai-mcp` gateway fallback.
6. `workspaces.test.mjs`: All 6 workspace lanes, viewport switching, worker self-pass `403` refusal + `ready_for_qa` submission, isolated live Web preview, path escape rejection, and real Node 22 SQLite `db_query` table CRUD.
7. `qa_suite.test.mjs`: Watertight vs open-edge STL manifold analysis, OS-isolated 60-frame game playtest, `DESIGN.md` token audit, web broken-link & CDP audit, SQLite integrity check, PNG/SVG (+ mock `pixely`) sprite hygiene, sandboxed `craft_anything` & `rea` runners, Guided Workflow verdict updates, and persisted `.gatekeeper/qa_ledger.json`.
8. `security_and_gates.test.mjs`: Stage 5 adversarial negative controls (strict read/write auth, `text/plain` CSRF `415`, zero `?token=`, `HttpOnly; SameSite=Strict` cookies + `X-GameCraft-Csrf`, single-use bootstrap, 4-role RBAC denials, worker self-pass denial, `.gatekeeper` ledger tamper protection, SQLite escape denials, 5,000px web overflow `FAIL`, Chromium-unavailable `NOT_RUN`, 0-artifact `FAIL`, GLB v2 geometry validation, OS-isolated RCE/deletion/CPU-loop denials, TOCTOU & post-pass `STALE` invalidation, isolated preview origin checks, and fail-closed installer checksum/symlink/bomb-limit rejections).
9. `paste_bridge.test.mjs`: Chat-Surface Paste Bridge (`gamecraft-paste/v1`) session handle/seq replay protection, atomic dry-run validation, strict `builder` role scoping, and RBAC refusal of `admin`/`gatekeeper` actions.
10. `lap1_lap2_data_factory.test.mjs`: Auth `429` rate limit, fail-closed `fleet_install`, read-only `fleet_check_updates`, distinct `web_bundle` vs `web_responsive` / `audio_assets` / `export_html` QA gates, and Clean Synthetic Data Factory SFT/DPO/skills/SHA256SUMS export.
11. `recorder.test.mjs`: Studio Recorder beat timeline, SubRip `captions.srt` generation, CDP `web_cdp` screenshots, and `.recordings/` path isolation.
12. `lap4_shapes_stock_photoshoot.test.mjs`: Watertight 3D STL/OBJ & 2D SVG shape generation, Open Stock catalog/filing/receipts, and headless CPU 3D → 2D turntable photoshoot + sprite sheet + SRT.
13. `lap5_security_engines.test.mjs`: Sandboxed `play-stage.html` preview route, `session.mjs` reset snapshot preservation, Paste Bridge Lap 3–5 exposure, and Godot 4 / Unity project exports.
14. `lap6_procgen_addons.test.mjs`: Deterministic `proc_sprite` (+ 4-frame sheet), `proc_sfx` (passing `audio_assets` QA), `proc_texture` (+ Sobel normal map), BFS-verified `proc_map`, Tier B MIT Addons Hub, and local `SpriteBooth` detection/import.
15. `v010_release_polish.test.mjs`: Release hygiene (`package.json` `0.2.2-preview.1`, `LICENSE`, `CHANGELOG.md`, executable `bin/*.mjs` + `gatule/bin/gatule.mjs`, `--help`, pristine platformer SHA), playable `proc_map` ScriptRunner movement/coin/win, Godot/Unity real `ent.script.code` & `gravityY` export, `stock_download` SSRF 302 redirect & streaming 50 MiB cap rejection, `/wasm-apps/*` `sandbox` CSP, and live headless Chrome Play E2E of both Platformer and `proc_map` Dungeon with zero CSP/JS errors.
16. `v020_voxels_gatule_brain.test.mjs`: All 9 voxel world biomes + deterministic `chunkX`/`chunkZ` tiling, all 12 voxel archetypes, JSON sculpt ops, greedy-meshed GLB v2 polygon reduction, MagicaVoxel `.vox` v150, isometric & sprite-stack PNGs, pinch-resolved watertight STL passing `stl_manifold` QA (`0` open / `0` non-manifold edges), 80 plain-boot actions with zero RBAC drift, `BurnCraft` (73 fleet apps), sandboxed `rust-anything` (`analyze` pass + `setup`/`enable`/`disable`/`go`/`mcp` `403` refusal), `MiniCPM5-1B v3` XML `<function>` BrainProxy adapter, standalone `gatule` CLI + Ed25519 signing + repair ledger + stdio MCP + `pi-gatule` Pi Helmet extension, and 5-state QA receipt card UI styling.

See [docs/SECURITY.md](docs/SECURITY.md) for full threat model, remaining limitations, and reproducible cold-audit instructions.
