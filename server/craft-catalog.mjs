/**
 * Verified catalog of official ArtCraft Crafting Apps, Storytold platform tools,
 * and community Craft apps for GameCraft Studio's Universal Craft Fleet.
 */

export const CRAFT_CATALOG = Object.freeze([
  // --- Official Storytold Crafting Apps (18) ---
  {
    id: "photocraft",
    name: "PhotoCraft",
    tagline: "Pixel editing, layers, masks, PSD",
    tier: "official",
    lane: "2d-art",
    repo: "storytold/photocraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["photocraft-cli", "photocraft"],
    runStyle: "cmd-params",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "game-2d", "print-pod", "web-db", "all"]
  },
  {
    id: "vectorcraft",
    name: "VectorCraft",
    tagline: "Vector illustration, icons, paths, print SVG",
    tier: "official",
    lane: "2d-art",
    repo: "storytold/vectorcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["vectorcraft-cli", "vectorcraft"],
    runStyle: "cmd-params",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "game-2d", "print-pod", "web-db", "all"]
  },
  {
    id: "lightcraft",
    name: "LightCraft",
    tagline: "RAW photo development, culling, variants",
    tier: "official",
    lane: "2d-art",
    repo: "storytold/lightcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["lightcraft-cli", "lightcraft"],
    runStyle: "positional",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "media", "all"]
  },
  {
    id: "anicraft",
    name: "AniCraft",
    tagline: "2D vector animation, tweens, timelines, GIF",
    tier: "official",
    lane: "2d-art",
    repo: "storytold/anicraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["anicraft-cli", "anicraft"],
    runStyle: "script-json-cmd",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "game-2d", "media", "all"]
  },
  {
    id: "figcraft",
    name: "FigCraft",
    tagline: "Interface design, components, interactive prototypes",
    tier: "official",
    lane: "web-dev-data",
    repo: "storytold/figcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["figcraft-cli", "figcraft"],
    runStyle: "script-json",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "web-db", "game-2d", "all"]
  },
  {
    id: "designcraft",
    name: "DesignCraft",
    tagline: "Multi-page print layout, master pages, PDF/X, KDP books",
    tier: "official",
    lane: "docs-ops",
    repo: "storytold/designcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["designcraft-cli", "designcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "print-pod", "all"]
  },
  {
    id: "pdfcraft",
    name: "PdfCraft",
    tagline: "PDF merge/split, forms, OCR, redaction, inspection",
    tier: "official",
    lane: "docs-ops",
    repo: "storytold/pdfcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["pdfcraft-cli", "pdfcraft"],
    runStyle: "tool-script",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "print-pod", "web-db", "all"]
  },
  {
    id: "wordcraft",
    name: "WordCraft",
    tagline: "Long-form documents, manuscripts, DOCX",
    tier: "official",
    lane: "docs-ops",
    repo: "storytold/wordcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["wordcraft-cli", "wordcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "print-pod", "all"]
  },
  {
    id: "gridcraft",
    name: "GridCraft",
    tagline: "Spreadsheets, 500+ formulas, pivot tables, XLSX",
    tier: "official",
    lane: "web-dev-data",
    repo: "storytold/gridcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["gridcraft-cli", "gridcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "web-db", "all"]
  },
  {
    id: "deckcraft",
    name: "DeckCraft",
    tagline: "Presentations, pitch decks, PPTX",
    tier: "official",
    lane: "docs-ops",
    repo: "storytold/deckcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["deckcraft-cli", "deckcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "media", "all"]
  },
  {
    id: "soundcraft",
    name: "SoundCraft",
    tagline: "Multitrack audio editing, podcast, SFX, mix/master",
    tier: "official",
    lane: "audio-video",
    repo: "storytold/soundcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["soundcraft-cli", "soundcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "game-2d", "media", "all"]
  },
  {
    id: "filmcraft",
    name: "FilmCraft",
    tagline: "Nonlinear video editor, cuts, color, captions, MP4",
    tier: "official",
    lane: "audio-video",
    repo: "storytold/filmcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["filmcraft-cli", "filmcraft"],
    runStyle: "script-jsonl",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "media", "all"]
  },
  {
    id: "effectcraft",
    name: "EffectCraft",
    tagline: "Motion graphics, VFX compositing, keyframes",
    tier: "official",
    lane: "audio-video",
    repo: "storytold/effectcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["effectcraft-cli", "effectcraft"],
    runStyle: "positional",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "media", "game-2d", "all"]
  },
  {
    id: "cadcraft",
    name: "CADCraft",
    tagline: "2D/3D CAD drafting, dimensions, DXF/DWG",
    tier: "official",
    lane: "3d-cad",
    repo: "storytold/cadcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["cadcraft-cli", "cadcraft"],
    runStyle: "cmd-inline-sp",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "3d-cad", "print-pod", "all"]
  },
  {
    id: "texturecraft",
    name: "TextureCraft",
    tagline: "3D texture sets, model painting, baking",
    tier: "official",
    lane: "3d-game",
    repo: "storytold/texturecraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["texturecraft-cli", "texturecraft"],
    runStyle: "batch-json",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "3d-cad", "game-2d", "all"]
  },
  {
    id: "materialcraft",
    name: "MaterialCraft",
    tagline: "Node-based procedural PBR material designer",
    tier: "official",
    lane: "3d-game",
    repo: "storytold/materialcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["materialcraft-cli", "materialcraft"],
    runStyle: "batch-json",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "3d-cad", "game-2d", "all"]
  },
  {
    id: "craft-anything",
    name: "Craft Anything",
    tagline: "Inspect, understand, and reverse-verify any software/site/binary",
    tier: "official",
    lane: "glue-qa",
    repo: "storytold/craft-anything",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["craft-anything-cli", "craft-anything"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["core", "web-db", "all"]
  },
  {
    id: "stencilcraft",
    name: "StencilCraft",
    tagline: "Laser, vinyl & blade cutter prep with dry-run transcripts",
    tier: "official",
    lane: "3d-cad",
    repo: "storytold/stencilcraft",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["stencilcraft-cli", "stencilcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "print-pod", "3d-cad", "all"]
  },

  // --- Official Storytold Platform & AI Gateways (4) ---
  {
    id: "craft-launcher",
    name: "ArtCraft Launcher + craft-ai-mcp",
    tagline: "Official Craft suite updater & 4-tool Rust MCP gateway",
    tier: "official-extra",
    lane: "glue-qa",
    repo: "storytold/craft-launcher",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["craft-ai-mcp", "artcraft-launcher"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "all"]
  },
  {
    id: "artcraft-studio",
    name: "ArtCraft Studio",
    tagline: "3D scene kitbashing + 62-model AI image/video/audio/mesh studio",
    tier: "official-extra",
    lane: "3d-game",
    repo: "storytold/artcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["artcraft-cli", "artcraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["media", "all"]
  },
  {
    id: "craft-ai-integrations",
    name: "Craft AI Integrations",
    tagline: "Shared Rust AI layer: SAM 2.1/3, BEN2/ViTMatte bg removal, ComfyUI",
    tier: "official-extra",
    lane: "glue-qa",
    repo: "storytold/craft-ai-integrations",
    license: "MIT OR Apache-2.0",
    copyleft: false,
    cliNames: ["craft-ai-mcp"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["all"]
  },
  {
    id: "tokencraft",
    name: "TokenCraft",
    tagline: "Self-hosted AI provider gateway for image/video/audio/LLM/3D routing",
    tier: "official-extra",
    lane: "glue-qa",
    repo: "storytold/tokencraft",
    license: "AGPL-3.0",
    copyleft: true,
    cliNames: ["tokencraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["all"]
  },

  // --- Launcher-Accepted Community Apps (2) ---
  {
    id: "solidcraft",
    name: "SolidCraft",
    tagline: "Parametric 3D solid CAD (STEP/STL/OBJ/3MF) on pure-Rust solidcore",
    tier: "community-launcher",
    lane: "3d-cad",
    repo: "tangency-labs/solidcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["solidcraft-cli", "solidcraft"],
    runStyle: "script-json",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "3d-cad", "all"]
  },
  {
    id: "mailcraft",
    name: "MailCraft",
    tagline: "Mail, calendar, contacts & mailbox processing (.eml/.mbox/.ics/.pst)",
    tier: "community-launcher",
    lane: "docs-ops",
    repo: "UCSLabs/mailcraft",
    altRepos: ["UCS-Care-Group/mailcraft"],
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["mailcraft-cli", "mailcraft"],
    runStyle: "cmd-inline-eq",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["all"]
  },

  // --- Community: Physical Fab, 3D CAD, CNC, Electronics, Physics (11) ---
  {
    id: "fieldcraft",
    name: "FieldCraft",
    tagline: "Nonlinear FEA structural, thermal & lattice-Boltzmann CFD simulation",
    tier: "community",
    lane: "3d-cad",
    repo: "tangency-labs/fieldcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["fieldcraft-cli", "fieldcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "pcbcraft",
    name: "PCBCraft",
    tagline: "KiCad-compatible PCB & electronics design for humans and AI agents",
    tier: "community",
    lane: "3d-cad",
    repo: "tangency-labs/pcbcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["pcbcraft-cli", "pcbcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "bimcraft",
    name: "BIMCraft",
    tagline: "Revit-style Building Information Modeling & 3D architectural design",
    tier: "community",
    lane: "3d-cad",
    repo: "IPedrax/BIMCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["bimcraft-cli", "bimcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "shapecraft",
    name: "ShapeCraft",
    tagline: "Direct-modeling 3D CAD for STEP, IGES, STL, OBJ & .shapr",
    tier: "community",
    lane: "3d-cad",
    repo: "jackharvest/shapecraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["shapecraft-cli", "shapecraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["3d-cad", "all"]
  },
  {
    id: "camcraft",
    name: "CamCraft",
    tagline: "CAM & G-code toolpaths for CNC mills and lathes",
    tier: "community",
    lane: "3d-cad",
    repo: "NeoTech/Camcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["camcraft-cli", "camcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "surfacecraft",
    name: "SurfaceCraft",
    tagline: "3D scan-to-CAD: mesh to primitives, NURBS & STEP/IGES feature tree",
    tier: "community",
    lane: "3d-cad",
    repo: "d0pawlus/SurfaceCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["surfacecraft-cli", "surfacecraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "openecraft",
    name: "OpenECraft",
    tagline: "Electrical CAE: schematics, wiring reports & 3D panel layouts",
    tier: "community",
    lane: "3d-cad",
    repo: "nilres/OpenECraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["openecraft-cli", "openecraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "fashioncraft",
    name: "FashionCraft",
    tagline: "2D garment sewing patterns & 3D GPU cloth draping simulation",
    tier: "community",
    lane: "3d-cad",
    repo: "opopina/fashioncraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["fashioncraft-cli", "fashioncraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "print-pod", "all"]
  },
  {
    id: "clothcraft",
    name: "ClothCraft",
    tagline: "Cloth & garment modeling workbench",
    tier: "community",
    lane: "3d-cad",
    repo: "erythrofr/ClothCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["clothcraft-cli", "clothcraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "scancraft",
    name: "ScanCraft",
    tagline: "Native Linux/Rust 3D scanning workbench (Creality Raptor)",
    tier: "community",
    lane: "3d-cad",
    repo: "chevydan6/ScanCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["scancraft"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "hew",
    name: "Hew",
    tagline: "Solids-first cross-platform 3D modeler",
    tier: "community",
    lane: "3d-cad",
    repo: "hew3d/hew",
    license: "AGPL-3.0",
    copyleft: true,
    cliNames: ["hew"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: true },
    packs: ["3d-cad", "all"]
  },

  // --- Community: 3D Game Art, Worlds, Rigging, GIS (6) ---
  {
    id: "subcraft",
    name: "SubCraft",
    tagline: "Substance-style 3D model texture painting",
    tier: "community",
    lane: "3d-game",
    repo: "Aalzard/subcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["subcraft-cli", "subcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["3d-cad", "game-2d", "all"]
  },
  {
    id: "humanmotioncraft",
    name: "HumanMotionCraft",
    tagline: "Humanoid rig posing, IK, physics, AI in-between & text-to-motion",
    tier: "community",
    lane: "3d-game",
    repo: "YalKouassi/HumanMotionCraft",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["humanmotioncraft-cli", "humanmotioncraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["game-2d", "media", "all"]
  },
  {
    id: "mapcraft",
    name: "MapCraft",
    tagline: "Brush-based 3D level editor and geometric world builder",
    tier: "community",
    lane: "3d-game",
    repo: "bearlikelion/MapCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["mapcraft"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: true },
    packs: ["game-2d", "all"]
  },
  {
    id: "rustgis",
    name: "RustGIS",
    tagline: "Pure-Rust GIS, geospatial mapping & terrain analysis",
    tier: "community",
    lane: "3d-game",
    repo: "opengeos/RustGIS",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["rustgis-cli", "rustgis"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "all"]
  },
  {
    id: "earthcraft",
    name: "EarthCraft",
    tagline: "3D interactive globe explorer with satellite & telemetry overlays",
    tier: "community",
    lane: "3d-game",
    repo: "therichronicles/EarthCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["earthcraft"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "splatcraft",
    name: "SplatCraft",
    tagline: "3D Gaussian-splat studio implementing Storytold CLI+MCP harness",
    tier: "community",
    lane: "3d-game",
    repo: "sandraschi/splatcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["splatcraft-cli", "splatcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["all"]
  },

  // --- Community: 2D Art, Pixel Art, Photo, Vector, Diagrams (10) ---
  {
    id: "pixelcraft",
    name: "PixelCraft",
    tagline: "Standalone pure-Rust pixel art, sprites & animation editor",
    tier: "community",
    lane: "2d-art",
    repo: "asad-albadi/PixelCraft",
    altRepos: ["AsQqqq/PixelCraft"],
    license: "MIT",
    copyleft: false,
    cliNames: ["pixelcraft-cli", "pixelcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "game-2d", "print-pod", "all"]
  },
  {
    id: "procraft",
    name: "ProCraft",
    tagline: "Procreate-style pressure-sensitive painting, layers & animation",
    tier: "community",
    lane: "2d-art",
    repo: "artcraft-android/procraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["procraft-cli", "procraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["game-2d", "print-pod", "all"]
  },
  {
    id: "tracedraw",
    name: "TraceDraw",
    tagline: "Vector illustration, bezier tracing & print design",
    tier: "community",
    lane: "2d-art",
    repo: "tracedraw/tracedraw",
    license: "Custom/Verify",
    copyleft: false,
    cliNames: ["tracedraw-cli", "tracedraw"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["print-pod", "all"]
  },
  {
    id: "chromaforge",
    name: "Chromaforge",
    tagline: "Lightroom Classic-style RAW photo catalog & darkroom",
    tier: "community",
    lane: "2d-art",
    repo: "emmertex/chromaforge",
    license: "MIT",
    copyleft: false,
    cliNames: ["chromaforge-cli", "chromaforge"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["media", "all"]
  },
  {
    id: "firecraft",
    name: "FireCraft",
    tagline: "Hybrid bitmap+vector web/UI graphics editor (Fireworks-style)",
    tier: "community",
    lane: "2d-art",
    repo: "aliasfoxkde/FireCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["firecraft-cli", "firecraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["web-db", "game-2d", "all"]
  },
  {
    id: "paintcraft",
    name: "PaintCraft",
    tagline: "Fast MS Paint / Paint.NET style raster editor",
    tier: "community",
    lane: "2d-art",
    repo: "replicraft/PaintCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["paintcraft-cli", "paintcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["game-2d", "all"]
  },
  {
    id: "libretoon",
    name: "LibreToon",
    tagline: "Clean-room 2D animation software in pure Rust",
    tier: "community",
    lane: "2d-art",
    repo: "alvillafm/LibreToon",
    license: "MIT",
    copyleft: false,
    cliNames: ["libretoon-cli", "libretoon"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["media", "all"]
  },
  {
    id: "papercraft",
    name: "PaperCraft",
    tagline: "Lightweight local design canvas built in Rust & egui",
    tier: "community",
    lane: "2d-art",
    repo: "slyim/papercraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["papercraft"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "tarahi",
    name: "Tarahi (DiagramCraft)",
    tagline: "Visio-style technical diagrams, stencils & .vsdx export",
    tier: "community",
    lane: "web-dev-data",
    repo: "baradhili/Tarahi",
    altRepos: ["baradhili/DiagramCraft"],
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["tarahi-cli", "tarahi", "diagramcraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["web-db", "all"]
  },
  {
    id: "diacraft",
    name: "DiaCraft",
    tagline: "Flowcharts, process flows & architecture diagrams",
    tier: "community",
    lane: "web-dev-data",
    repo: "intergrado/diacraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["diacraft-cli", "diacraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["web-db", "all"]
  },

  // --- Community: Audio, Music, DAW & Video (10) ---
  {
    id: "transit",
    name: "Transit",
    tagline: "Permissive-license pure-Rust DAW (recording, sequencing, mix)",
    tier: "community",
    lane: "audio-video",
    repo: "transit-audio/transit",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["transit-cli", "transit"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["game-2d", "media", "all"]
  },
  {
    id: "beatcraft",
    name: "BeatCraft",
    tagline: "Pattern-based beat maker: step sequencer, piano roll, mixer",
    tier: "community",
    lane: "audio-video",
    repo: "MustafaYusufYalcin/beatcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["beatcraft-cli", "beatcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["game-2d", "media", "all"]
  },
  {
    id: "encodercraft",
    name: "encoderCraft",
    tagline: "Media encoder & batch render queue",
    tier: "community",
    lane: "audio-video",
    repo: "el-j/encoderCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["encodercraft-cli", "encodercraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["media", "all"]
  },
  {
    id: "concat",
    name: "Concat",
    tagline: "Scriptable CapCut-style video editor (JSON-RPC + MCP)",
    tier: "community",
    lane: "audio-video",
    repo: "jub0t/Concat",
    license: "AGPL-3.0",
    copyleft: true,
    cliNames: ["concat-cli", "concat"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["media", "all"]
  },
  {
    id: "prowave",
    name: "ProWave",
    tagline: "Logic Pro-style DAW, MIDI & synthesizers in pure Rust",
    tier: "community",
    lane: "audio-video",
    repo: "fabox-os/Pro-Wave",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["prowave-cli", "prowave"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["media", "all"]
  },
  {
    id: "picassosuite",
    name: "PicassoSuite",
    tagline: "DaVinci Resolve-style Cut/Edit/Deliver nonlinear video suite",
    tier: "community",
    lane: "audio-video",
    repo: "fabox-os/Picasso-Suite",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["picassosuite-cli", "picassosuite"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["media", "all"]
  },
  {
    id: "honeydew",
    name: "Honeydew",
    tagline: "FL Studio Mobile-style DAW in pure Rust",
    tier: "community",
    lane: "audio-video",
    repo: "daijro/honeydew",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["honeydew-cli", "honeydew"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["media", "all"]
  },
  {
    id: "suhina",
    name: "Suhina",
    tagline: "Clip-launching DAW in pure Rust",
    tier: "community",
    lane: "audio-video",
    repo: "suhina-daw/suhina-daw",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["suhina-cli", "suhina"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["all"]
  },
  {
    id: "altered-audio",
    name: "Altered Audio Editor",
    tagline: "Multitrack podcast & voiceover editor",
    tier: "community",
    lane: "audio-video",
    repo: "geekcastradio/altered-audio-editor",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["altered-audio-editor"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["media", "all"]
  },
  {
    id: "align-av",
    name: "Align",
    tagline: "Audio/video waveform & timecode synchronization",
    tier: "community",
    lane: "audio-video",
    repo: "FedyaLight/align",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["align"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: false },
    packs: ["media", "all"]
  },

  // --- Community: Web, Databases, Code, Docs, Search & Converters (11) ---
  {
    id: "datacraft",
    name: "DataCraft",
    tagline: "DataGrip-style native SQL database client & schema inspector",
    tier: "community",
    lane: "web-dev-data",
    repo: "javy-fernandez/datacraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["datacraft-cli", "datacraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["web-db", "all"]
  },
  {
    id: "ferrite",
    name: "Ferrite",
    tagline: "Ultra-fast Markdown, JSON, YAML & TOML editor",
    tier: "community",
    lane: "web-dev-data",
    repo: "OlaProeis/Ferrite",
    license: "MIT",
    copyleft: false,
    cliNames: ["ferrite-cli", "ferrite"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["web-db", "core", "all"]
  },
  {
    id: "kensaku",
    name: "Kensaku",
    tagline: "Instant local search across documents, code & screenshots",
    tier: "community",
    lane: "glue-qa",
    repo: "yjid/kensaku",
    license: "MIT",
    copyleft: false,
    cliNames: ["kensaku-cli", "kensaku"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["web-db", "core", "all"]
  },
  {
    id: "swapcraft",
    name: "SwapCraft",
    tagline: "Offline universal file format converter built on ArtCraft suite",
    tier: "community",
    lane: "glue-qa",
    repo: "Flaeren/swapcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["swapcraft-cli", "swapcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["core", "print-pod", "3d-cad", "media", "all"]
  },
  {
    id: "notecraft",
    name: "NoteCraft",
    tagline: "OneNote-style local notebooks, pages & ink",
    tier: "community",
    lane: "docs-ops",
    repo: "AlienTechSoftware/notecraft",
    altRepos: ["Ideademic/NoteCraft"],
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["notecraft-cli", "notecraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["docs-ops", "all"]
  },
  {
    id: "statcraft",
    name: "StatCraft",
    tagline: "Pure-Rust statistical analysis & datasets package",
    tier: "community",
    lane: "web-dev-data",
    repo: "kobaltgit/StatCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["statcraft-cli", "statcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: false },
    packs: ["web-db", "all"]
  },
  {
    id: "matcraft",
    name: "MatCraft",
    tagline: "M-code compatible numerical computing workbench",
    tier: "community",
    lane: "web-dev-data",
    repo: "NibrasAz7/matcraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["matcraft-cli", "matcraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "web-db", "all"]
  },
  {
    id: "coiman-ide",
    name: "Coiman IDE",
    tagline: "Lightweight native code editor with LSP & Git",
    tier: "community",
    lane: "web-dev-data",
    repo: "ManuelCoimbra/coiman-ide",
    license: "MIT",
    copyleft: false,
    cliNames: ["coiman-ide", "coiman"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["web-db", "all"]
  },
  {
    id: "crabcraft",
    name: "CrabCraft",
    tagline: "Lightweight native Rust IDE in egui",
    tier: "community",
    lane: "web-dev-data",
    repo: "RafaelMendes1407/CrabCraft",
    license: "Apache-2.0",
    copyleft: false,
    cliNames: ["crabcraft"],
    runStyle: "cli-only",
    surfaces: { cli: true, mcp: false, wasm: true },
    packs: ["web-db", "all"]
  },
  {
    id: "capsulecraft",
    name: "CapsuleCraft",
    tagline: "Zero-DB pure-MIME (.eml) multimodal knowledge workspace",
    tier: "community",
    lane: "docs-ops",
    repo: "kostyk348/CapsuleCraft",
    license: "MIT",
    copyleft: false,
    cliNames: ["capsulecraft"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "bramble-office",
    name: "Bramble Office (Keydeck/Values/Letters)",
    tagline: "Apple Keynote, Numbers & Pages + Office suite in pure Rust",
    tier: "community",
    lane: "docs-ops",
    repo: "bramble-apps/bramble-office",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["keydeck", "values", "letters"],
    runStyle: "gui-only",
    surfaces: { cli: false, mcp: false, wasm: false },
    packs: ["all"]
  },
  {
    id: "burncraft",
    name: "BurnCraft",
    tagline: "Rust laser & engraver CAD (LightBurn .lbrn2, SVG/DXF/PDF/G-code, VTracer, MCP & WASM; always Preview & Frame safely)",
    tier: "community",
    lane: "3d-cad",
    repo: "amruthwo/BurnCraft",
    license: "GPL-3.0",
    copyleft: true,
    cliNames: ["burncraft"],
    runStyle: "mcp-auto",
    surfaces: { cli: true, mcp: true, wasm: true },
    packs: ["3d-cad", "print-pod", "all"]
  }
]);

export const SUITE_PACKS = Object.freeze({
  core: {
    id: "core",
    name: "Core Suite (Official 18 + Flagship Community)",
    description: "All 18 official Storytold Crafting Apps + SolidCraft, PixelCraft, SwapCraft, Ferrite, Kensaku, and ArtCraft Launcher/MCP."
  },
  "game-2d": {
    id: "game-2d",
    name: "Game & Pixel Pack",
    description: "PhotoCraft, VectorCraft, AniCraft, PixelCraft, ProCraft, TextureCraft, MaterialCraft, SubCraft, SoundCraft, Transit, BeatCraft, MapCraft."
  },
  "3d-cad": {
    id: "3d-cad",
    name: "3D, CAD, CNC & Physical Fab Pack",
    description: "CADCraft, SolidCraft, FieldCraft (FEA), PCBCraft, CamCraft (CNC), SurfaceCraft, BIMCraft, ShapeCraft, OpenECraft, StencilCraft, FashionCraft, RustGIS."
  },
  "web-db": {
    id: "web-db",
    name: "Web, App & Database Pack",
    description: "FigCraft, FireCraft, VectorCraft, GridCraft, DataCraft (SQL), DiaCraft, Tarahi, Ferrite, Kensaku, Craft Anything, Coiman IDE, CrabCraft."
  },
  "print-pod": {
    id: "print-pod",
    name: "Print, KDP, Stickers & POD Pack",
    description: "DesignCraft, PdfCraft, WordCraft, VectorCraft, PhotoCraft, StencilCraft, FashionCraft, PixelCraft, SwapCraft, TraceDraw."
  },
  media: {
    id: "media",
    name: "Video, Audio & Motion Pack",
    description: "FilmCraft, EffectCraft, AniCraft, SoundCraft, Transit, BeatCraft, Concat, ProWave, PicassoSuite, Chromaforge, LibreToon, encoderCraft."
  },
  permissive: {
    id: "permissive",
    name: "All Permissive Apps (MIT / Apache-2.0)",
    description: "Every non-copyleft official and community app in the catalog."
  },
  all: {
    id: "all",
    name: "All-in-One Complete Fleet (Everything)",
    description: "Every official Storytold app + every verified community app for complete in-house archiving."
  }
});

const BY_ID = new Map(CRAFT_CATALOG.map((app) => [app.id, app]));

export function getCatalogApp(id) {
  if (!id || typeof id !== "string") return null;
  return BY_ID.get(id.trim().toLowerCase()) || null;
}

export function listCatalogApps(filters = {}) {
  const lane = filters.lane ? String(filters.lane).trim().toLowerCase() : "";
  const tier = filters.tier ? String(filters.tier).trim().toLowerCase() : "";
  const pack = filters.pack ? String(filters.pack).trim().toLowerCase() : "";
  const search = filters.search ? String(filters.search).trim().toLowerCase() : "";
  const copyleft = typeof filters.copyleft === "boolean" ? filters.copyleft : null;

  return CRAFT_CATALOG.filter((app) => {
    if (lane && app.lane !== lane) return false;
    if (tier && app.tier !== tier) return false;
    if (pack) {
      if (pack === "permissive") {
        if (app.copyleft) return false;
      } else if (pack !== "all" && !app.packs.includes(pack)) {
        return false;
      }
    }
    if (copyleft !== null && app.copyleft !== copyleft) return false;
    if (search) {
      const hay = `${app.id} ${app.name} ${app.tagline} ${app.repo} ${app.lane}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

export function getCatalogSummary() {
  const byTier = {};
  const byLane = {};
  let wasmCapable = 0;
  let mcpCapable = 0;
  let cliCapable = 0;
  let permissiveCount = 0;
  for (const app of CRAFT_CATALOG) {
    byTier[app.tier] = (byTier[app.tier] || 0) + 1;
    byLane[app.lane] = (byLane[app.lane] || 0) + 1;
    if (app.surfaces?.wasm) wasmCapable += 1;
    if (app.surfaces?.mcp) mcpCapable += 1;
    if (app.surfaces?.cli) cliCapable += 1;
    if (!app.copyleft) permissiveCount += 1;
  }
  return {
    total: CRAFT_CATALOG.length,
    permissiveCount,
    copyleftCount: CRAFT_CATALOG.length - permissiveCount,
    cliCapable,
    mcpCapable,
    wasmCapable,
    byTier,
    byLane,
    packs: Object.values(SUITE_PACKS)
  };
}
