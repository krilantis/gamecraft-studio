# GameCraft Studio — AI Conglomerate All-in-One Fabrication & Game Studio

> **Pre-alpha:** GameCraft Studio is about a 3-week build. Expect rough edges.
>
> **AI-led, human-reviewed.** Built by Kimi K3.1 Pro and the AI Conglomerate team for Krilantis.

A zero-build, Phone-to-PC modular studio powered by **Node.js v22 ESM** and **vanilla HTML5/CSS/ESM (`.mjs`)** — zero `npm install`, zero build step.

Build playable **2D/2.5D HTML5 games**, **3D procedural voxel worlds & biomes**, **live web pages + real SQLite databases**, **3D CAD / STL / CNC printable parts**, **sticker / print / POD sheets**, and **procedural cutscenes**, guided step-by-step by an AI Brain (cloud or local `MiniCPM5-1B v3`) with deterministic **Gatule QA Gates** after every step and a **73-app official + community ArtCraft Fleet** post-installer.

---

## Quickstart

Requires **Node.js v22+**. Zero `npm install` or build step needed.

```bash
node bin/gamecraft.mjs --open
```

`--open` launches your default browser directly to the **one-time Studio sign-in link** printed in your terminal (setting an `HttpOnly` session cookie automatically). Without `--open`, copy and open the printed `One-time sign-in link` (`http://127.0.0.1:4173/auth/bootstrap?code=...`), or click **Start** inside Studio to pick a 1-click workflow.

- **Phone-to-PC on the same LAN:** Pass `--host 0.0.0.0` (preview iframes automatically bind to `0.0.0.0` as well; optionally pass `--preview-public-origin http://<lan-ip>:<port>`).
- **Platform note:** Browser Play, Voxel World & Terrain Forge, Procedural Forge, 3D/2D Shape Kit, Studio Recorder, Web + SQLite, Export HTML/Godot/Unity, Gatule CLI/MCP/Pi extension, and Paste Bridge work on **Linux, macOS, and Windows**. Server-side OS-isolated `step` and `game_playtest` QA gates use native Linux `unshare`/`prlimit` out of the box; on macOS/Windows, set `GAMECRAFT_SANDBOX_DOCKER_IMAGE` with Docker installed to enable OS-isolated server playtests.

### Post-Install the Full ArtCraft Official + Community Fleet

Download SHA-256 verified CLI binaries, local WASM browser builds, and optional upstream source snapshots for any pack (or all 73 verified apps, including `BurnCraft`):

```bash
# Inspect packs
npm run install-suite -- --list-packs

# Dry-run plan (no downloads)
npm run install-suite -- --pack core --include-wasm --include-source --dry-run

# Install Core Suite (18 official + SolidCraft, PixelCraft, SwapCraft, Ferrite, Kensaku, Launcher/MCP)
npm run install-suite -- --pack core --include-wasm

# Full All-in-One in-house archive (all 73 apps + WASM + upstream source tarballs)
npm run install-suite -- --pack all --include-wasm --include-source
```

### CLI Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--open` | `false` | Automatically open your default browser to the one-time Studio sign-in URL |
| `-h`, `--help` | — | Print CLI usage summary and exit `0` |
| `--port <n>` | `4173` | Studio HTTP server port (`0` for ephemeral port) |
| `--host <addr>` | `127.0.0.1` | Bind address (`0.0.0.0` for LAN; front remote hosts with TLS or WireGuard) |
| `--preview-host` / `--preview-port` / `--preview-public-origin` | `127.0.0.2` (or `0.0.0.0` on LAN) / `0` / auto | Dedicated credential-free preview origin for sandboxed Play/web/cutscene/WASM iframes |
| `--projects-dir <path>` | `.gamecraft-projects` | Project, workspace, web preview, SQLite DB, `.gatekeeper/` QA ledger & `.data-factory/` folder |
| `--assets-dir <path>` | — | Optional folder of PNG/SVG/WebP/WAV/MP3/OGG/STL/OBJ/GLB assets |
| `--tools-dir <path>` | `.gamecraft-tools` | Local post-installed Craft Fleet binaries, WASM apps, open stock packs & source archive |
| `--project <file>` | — | Optional `.json` scene file to open on startup |
| `--token <secret>` | random | `admin` API token (also supports `--builder-token`, `--gatekeeper-token`, `--viewer-token`) |
| `--brain-url` / `--brain-key` / `--brain-model` / `--brain-format` | env | Server-side AI Brain proxy (`openai`, `anthropic`, or `minicpm5` local XML tool-use; runs as `builder` role unless `--brain-allow-exec`) |
| `--artcraft-bridge` / `--craft-mcp-bin` | auto | ArtCraft Command Bridge or Storytold `craft-ai-mcp` gateway |
| `--blender-bin` / `--aseprite-bin` / `--pixelcraft-bin` | auto | Headless Blender, Aseprite (+ 5 MIT Lua scripts), PixelCraft CLI |
| `--craft-anything-bin` / `--rea-bin` / `--rust-anything-bin` / `--pixely-cmd` / `--chrome-bin` | auto | External QA engines (Craft Anything, REA, sandboxed `rust-anything` with `setup` blocked `403`, optional `pixely` CNN, headless Chromium CDP) |

---

## Security & Trust Boundaries (Stage 5 + Lap 1 + v0.2.0 Hardening)

- **Strict Auth, Rate Limiting & 4-Role RBAC (`viewer` / `builder` / `gatekeeper` / `admin`)**: Every `/api/*` read and write requires authentication (`Authorization: Bearer` or `HttpOnly; SameSite=Strict` session cookie + `X-GameCraft-Csrf: 1` + `Content-Type: application/json`), with sliding-window brute-force throttling (`429`) on auth endpoints. Zero tokens in `localStorage` or URL query strings (`?token=` is rejected).
- **Separate Credential-Free Preview Origin**: Web previews, cutscenes, and local WASM apps run on a separate host/port (`127.0.0.2:<port>` or `--preview-public-origin`) behind read-only capability URLs, strict CSP `sandbox`, and sandboxed iframes (no `allow-same-origin`).
- **OS-Isolated Scene Sandbox**: Server-side playtests and `step` execute inside Linux `unshare --user --net` + `prlimit --cpu --fsize=0` + Node `--permission` + stripped `env` — or hardened Docker fallback (`--pull=never`, minimal Docker client env, automatic `docker rm -f` cleanup on timeout) — failing closed to `NOT_RUN` if isolation is unavailable.
- **Gatule-Compatible Independent Gate Authority**: Workers can submit `ready_for_qa` only (`403` on self-passing); only `QaGateSuite` (or standalone `gatule`) can issue hash-bound 5-state verdicts (`PASS`, `FAIL`, `NOT_RUN`, `STALE`, `NOT_APPLICABLE`) with distinct UI receipt badges, TOCTOU guards, post-edit `STALE` invalidation, and sandboxed `rust-anything` execution (`setup`/`enable`/`disable`/`go`/`mcp` hard-blocked `403`).
- **Fail-Closed Fleet Installer & Human-Tap Updates**: Both CLI and `fleet_install` API require `SHA256SUMS.txt` by default (`--allow-unverified` opt-in), reject tar/zip symlinks & hardlinks, and enforce archive extraction limits. `fleet_check_updates` detects upstream tag updates read-only without auto-applying — leaving the update tap to the human (and supporting pinned local forks).

See [docs/SECURITY.md](docs/SECURITY.md) for the full threat model, role matrix, Gatule v1 receipt schema, remaining limitations, and reproducible cold-audit steps.

---

## Modular Workspaces, Terminal UI, Viewports & Step-by-Step QA

- **Terminal Theme + UI Size Menu (`Aa ▾`)**: Defaults to a high-contrast Terminal aesthetic (toggleable to Classic) with a persisted `80%–140%` UI Scale menu (`85% / 100% / 115% / 130%` + slider) maintaining zero horizontal overflow at `360px`.
- **6 Modular Workspace Lanes** (top-bar selector): **Game**, **Web + DB**, **3D / CAD**, **Print / POD**, **Media**, and **All-in-One**.
- **6 Center Viewport Modes**:
  1. **2D/2.5D Game** — live canvas editor, playtest, and touch D-pad/A/B controls.
  2. **3D Model / STL / OBJ / GLB** — zero-dependency interactive 3D orbit viewer (renders `.stl`, `.obj`, and greedy-meshed voxel `.glb` v2 meshes directly in the browser) + watertight manifold/volume QA.
  3. **2D CAD / Sheet** — SVG/PNG print & sticker sheet viewer with millimeter grid and bleed/cut guides.
  4. **Web + SQLite** — isolated preview iframe (`Desktop` / `Fold 720` / `Phone 360` toggles) + restricted Node 22 SQLite query bar (`projects/_webapp/app.db`).
  5. **Cutscene / Media** — plays built procedural canvas cutscenes on the isolated preview origin.
  6. **WASM Craft App** — stands up locally installed Rust/WASM Craft apps right in the browser (52 of 73 catalog apps are WASM-capable, including `Ferrite`, `CrabCraft`, `PixelCraft`, `AniCraft`, `SolidCraft`, `BurnCraft`).
- **One-Click Fleet + Human-Tap Updates**: Install individual packs or **All 73 (Incl. Opt-In)**, launch installed WASM apps in 1 click, check upstream updates read-only, and apply only on human tap.

---

## Clean Synthetic Data Factory (Lap 2)

Capture secret-scrubbed, QA-verified tool trajectories from live Studio sessions or headless teacher-model rollouts (e.g., NVIDIA Nemotron over OpenAI-compatible NIM API) and package them into ready-to-train bundles (`sft_pass.jsonl`, `dpo_repairs.jsonl` from real `FAIL → repair → PASS` loops, distilled `skills/`, `manifest.json` with license/model provenance, and `SHA256SUMS.txt`):

```bash
# Inspect built-in task seeds
npm run generate-data -- --list-seeds

# Dry-run plan (no API calls)
npm run generate-data -- --dry-run

# Run headless teacher batch + package clean SHA-256 dataset bundle
npm run generate-data -- \
  --brain-url https://integrate.api.nvidia.com/v1/chat/completions \
  --brain-model nvidia/nemotron-3-nano \
  --teacher-license NVIDIA-Nemotron-Open-Model-License \
  --bundle-name nemotron_v1
```

---

## Studio Recorder, Headless CDP Timelapse & 3D → 2D Photoshoot (Lap 3)

Click **`● Rec ▾`** in the topbar (or drive `recorder_start`, `recorder_capture`, `recorder_stop`, and `recorder_status` via the Agent API / Paste Bridge as `builder`):

- **Record Studio Tab (`.webm`)**: Captures the full Studio tab — including embedded WASM ArtCraft apps, Terminal UI, and QA gates — with zero extra dependencies (`getDisplayMedia` + `MediaRecorder`).
- **Record Active Stage (`.webm`)**: Captures the 2D Game or 3D Model canvas directly (`canvas.captureStream(30)`).
- **3D → 2D Turntable Photoshoot (8 Angles)**: Rotates the 3D viewport across `0°..315°`, saves crisp PNGs + `captions.srt` into protected `<projectsDir>/.recordings/<sessionId>/`, and imports the hero angle into the Studio 2D Asset Library for immediate sprite/sheet reuse.
- **Server Beat Timelapse + SubRip SRT**: Hooks `CommandRegistry` and `QaGateSuite` observers to log timestamped command + `FAIL → repair → PASS` verdict beats into `timeline.json` and `captions.srt` (ready for `FilmCraft` / `EffectCraft` / YouTube), with headless Chrome CDP `web_cdp` screenshots and optional host `ffmpeg` muxing (emitting the exact `ffmpeg` command if `ffmpeg` is not installed).

---

## Parametric Shape Kit, Open Stock Packs & Optional `craft-libs` PBR Sidecar (Lap 4)

- **Zero-Bloat Parametric 3D + 2D Shape Library (`shape_list`, `shape_generate`)**: Generates 10 watertight manifold 3D primitives (`box`, `cylinder`, `cone`, `pyramid`, `sphere`, `torus`, `gear`, `column`, `pedestal`, `wall_panel` as binary STL or OBJ — verified 0 open / 0 non-manifold edges) and 12 vector 2D SVG shapes (`shield`, `star`, `hex_tile`, `badge`, `arrow`, `speech_bubble`, `card_frame`, `button_pill`, `crosshair`, `gear_2d`, `diamond`, `banner`) directly from JSON parameters so any LLM or agent can kitbash cleanly.
- **Post-Download Open-License Stock & Filing (`stock_catalog`, `stock_file_asset`, `stock_download`, `stock_import`)**: Zero third-party stock is bundled in Studio's core ZIP. Browse direct section links for **Open Designer Cloud Stock** (`https://opendesignercloud.com/stock/`), **Kenney CC0**, **Poly Haven CC0**, **ambientCG CC0**, **Quaternius CC0**, and **OpenGameArt**, and download or file packs on your own machine into `.gamecraft-tools/packs/<section>/<pack>/` with automatic `LICENSE-RECEIPT.json` provenance cards (Studio updates never touch user packs or projects).
- **Headless 3D → 2D Photoshoot (`photoshoot_status`, `photoshoot_render`)**: Works out of the box with a built-in zero-dependency Node 22 CPU software rasterizer (STL/OBJ → transparent RGBA turntable PNGs + stitched sprite sheet + `captions.srt` + hero sprite auto-import), and upgrades automatically when you post-install the optional `storytold/craft-libs` Rust PBR sidecar (`sidecars/craft-photoshoot/`) into `.gamecraft-tools/bin/gamecraft-photoshoot`:

```bash
# List verified open-license stock directories & sections
npm run install-suite -- --list-stock

# Optional: build & install the craft-libs CPU PBR photoshoot sidecar (adds FBX/GLB/3MF/DAE/PLY; requires Rust 1.95+)
npm run install-suite -- --build-photoshoot
```

---

## External Game Engines Bridge — Godot 4 (MIT) & Unity (Lap 5)

GameCraft Studio includes its own zero-dependency 2D/2.5D HTML5 engine for rapid prototyping and single-file HTML builds — and when you want to take a project into a heavier engine, **Fabricators → External Game Engines** (or `engine_status`, `engine_export_godot`, `engine_export_unity` via Agent API / Paste Bridge) gives you:
- **Post-download links** to **Godot 4 (MIT open source)** and **Unity Hub** (zero engine binaries bundled inside Studio's core ZIP).
- **1-Click Export → Godot 4**: writes a ready-to-open `project.godot`, `scenes/Main.tscn` (mapped `CharacterBody2D`/`StaticBody2D`/`Area2D` nodes & colliders), starter GDScript files, and copies all 2D sprites, audio, and 3D STL/OBJ/GLB models into `assets/`.
- **1-Click Export → Unity**: writes a drop-in `Assets/GameCraftImport/` folder (`SceneManifest.json`, `Editor/GameCraftSceneImporter.cs` with `GameCraft → Import Scene` menu item, `Sprites/`, `Audio/`, `Models/`).
- **Sandboxed Browser Play Stage (P0 Hardening)**: Browser **Play** now executes inside a credential-free `previewServer` iframe (`sandbox="allow-scripts"`, CSP `connect-src 'none'`, zero `allow-same-origin`), so untrusted entity scripts never execute on the authenticated Studio origin.

---

## Pure-JS Procedural Forge & MIT Specialist Addons Hub (Lap 6)

Deterministic, seeded, zero-dependency procedural generation built directly into Studio (**Assets → Procedural Forge**, Agent API, and Paste Bridge):
- **`proc_sprite`**: Generates crisp `16×16`–`128×128` transparent PNG pixel sprites (`hero`, `monster`, `slime`, `ship`, `sword`, `potion`, `chest`) + 4-frame animated sprite sheets with mirror-symmetry masks, 1px silhouette outlines, and 7 curated palettes.
- **`proc_sfx`**: Pure-JS ZzFX-style 16-bit PCM `.wav` synthesizer (`jump`, `coin`, `laser`, `explosion`, `hit`, `powerup`, `footstep`, `magic`, `door`, `ui_click`) — passes `audio_assets` QA and auto-imports into Studio Audio.
- **`proc_texture`**: Generates seamless tileable PNG textures (`stone`, `brick`, `wood`, `grass`, `water`, `metal`, `checker`, `dungeon_floor`, `circuit`, `lava`) + Sobel tangent-space normal maps.
- **`proc_map`**: Generates BFS-verified solvable 2D dungeons, cellular caves, and FBM biome overworlds (PNG preview + JSON grid + optional 1-click spawn as a playable Studio scene).
- **Tier B MIT Addons Hub + Local `SpriteBooth` Bridge (`addons_catalog`, `spritebooth_status`, `spritebooth_import`)**: Direct post-download links inside Studio for **Gaea 2.0 (Godot 4.6+, MIT)**, **Dungeon Crawler 3D (MIT)**, **Material Maker (MIT)**, **Pixelorama (MIT)**, **EZ-Tree (MIT)**, **Cosmo Tree Gen (MIT)**, plus automatic local detection & PNG sheet import for your house **SpriteBooth** cutout rig workbench.

---

## Pure-JS 3D Voxel World, Terrain, Biomes & Prop Forge (v0.2.0)

Zero-dependency procedural 3D voxel generation built into **Assets → Voxel World, Biomes & 3D Prop Forge**, the Agent API, and Paste Bridge (`voxel_catalog`, `proc_voxel_terrain`, `proc_voxel`, `proc_voxel_sculpt`):
- **9 Tileable World Biomes (`proc_voxel_terrain`)**: `world_mosaic`, `temperate_forest`, `alpine_peaks`, `desert_canyon`, `volcanic_caldera`, `swamp_marsh`, `floating_islands`, `frozen_tundra`, `alien_crystal` — with deterministic `chunkX`/`chunkZ` tiling and optional 3D caves.
- **12 Procedural 3D Archetypes (`proc_voxel`)**: `castle_tower`, `house`, `dungeon_room`, `bridge`, `tree`, `rock_cluster`, `chest`, `campfire`, `sword`, `spaceship`, `car`, `mech` — plus `proc_voxel_sculpt` for AI-authored JSON voxel sculpt recipes.
- **Multi-Format Owned-Art Exports**: Greedy-meshed colored binary **`.glb` v2** (with ambient occlusion & 60–90% polygon reduction), pinch-resolved watertight 2-manifold **`.stl`** (passes `stl_manifold` QA with 0 open / 0 non-manifold edges), **MagicaVoxel `.vox` v150**, isometric **`.png`**, and sprite-stack strip **`.png`**.

---

## Standalone Gatule Helmet & `pi-gatule` Extension (v0.2.0)

Wrap **Pi** (`@earendil-works/pi-coding-agent`) or any MCP-compatible agent inside the standalone **Gatule** verification harness (*"AI can't grade its own homework"*):

```bash
# CLI + Ed25519 receipt signing + live disk verification
npx gatule init
npx gatule keygen
npx gatule submit --gate tests --notes "Ready for QA"
npx gatule run
npx gatule verify

# Put Pi inside the Gatule helmet (tools, /gatule commands, STALE-on-edit pill, stop-blocker & rust-anything sandbox guard)
pi install ./gatule/pi-gatule
```

See [gatule/pi-gatule/README.md](gatule/pi-gatule/README.md) and the portable skill [gatule/skill/SKILL.md](gatule/skill/SKILL.md) for Pi, MCP, and local `MiniCPM5-1B-Agentic-Tooluse-v3-GGUF` setup.

---

## Chat-Surface Paste Bridge (Zero API Key)

Drive the Studio from any browser chat AI (ChatGPT, Claude, Gemini, Grok) with no API key: open **Brain → Chat-AI Paste Bridge**, copy the compact lane-scoped **REQUEST** block, paste the AI's single fenced ```` ```json ```` reply back, and the server validates every call atomically against the live registry and executes strictly as `builder` (with session handle + replay-proof sequence numbers, never `gatekeeper` or `admin`).

See [docs/PASTE-BRIDGE.md](docs/PASTE-BRIDGE.md) for the complete `gamecraft-paste/v1` block grammar, limits, and error codes.

---

## Exporting & Testing

- **Export HTML**: Generates a single self-contained `.html` playable game build (embedded engine + scene + custom audio/sprites).
- **Run full unit, integration, Stage 5 adversarial, Paste Bridge, Lap 1–6, v0.1.0 live Chrome Play E2E, and v0.2.0 Voxel/Gatule/Pi-Helmet/MiniCPM5 test suite (79 tests across 18 files)**:

```bash
npm test
```

See [docs/SPEC.md](docs/SPEC.md) for architecture and Agent Control API details, [docs/PASTE-BRIDGE.md](docs/PASTE-BRIDGE.md) for the Paste Bridge grammar, and [docs/SECURITY.md](docs/SECURITY.md) for threat model and cold-audit instructions.
