import { FIXED_DT, INPUT_KEYS } from "../src/engine/index.mjs";
import { getTemplate, listTemplates } from "../src/templates/index.mjs";
import { buildStandaloneHtml } from "../src/export/html.mjs";
import {
  BUILTIN_ASSETS,
  getProject,
  importAssetFromPayload,
  isValidProjectId,
  listProjects,
  sanitizeProjectId,
  saveProject,
  scanAssetsDir
} from "./storage.mjs";

export const VALID_ROLES = Object.freeze(["viewer", "builder", "gatekeeper", "admin"]);

export const DEFAULT_ACTION_ROLES = Object.freeze({
  // Read-only inspection
  get_scene: ["viewer", "builder", "gatekeeper", "admin"],
  get_state: ["viewer", "builder", "gatekeeper", "admin"],
  get_console_logs: ["viewer", "builder", "gatekeeper", "admin"],
  list_templates: ["viewer", "builder", "gatekeeper", "admin"],
  list_projects: ["viewer", "builder", "gatekeeper", "admin"],
  list_assets: ["viewer", "builder", "gatekeeper", "admin"],
  get_design_md: ["viewer", "builder", "gatekeeper", "admin"],
  export_html: ["viewer", "builder", "gatekeeper", "admin"],
  workspace_list: ["viewer", "builder", "gatekeeper", "admin"],
  workspace_get: ["viewer", "builder", "gatekeeper", "admin"],
  viewport_set_mode: ["viewer", "builder", "gatekeeper", "admin"],
  webapp_list_files: ["viewer", "builder", "gatekeeper", "admin"],
  qa_status: ["viewer", "builder", "gatekeeper", "admin"],
  qa_ledger: ["viewer", "builder", "gatekeeper", "admin"],
  fleet_catalog: ["viewer", "builder", "gatekeeper", "admin"],
  fleet_status: ["viewer", "builder", "gatekeeper", "admin"],
  fleet_check_updates: ["viewer", "builder", "gatekeeper", "admin"],
  fleet_wasm_apps: ["viewer", "builder", "gatekeeper", "admin"],
  fleet_discover: ["viewer", "builder", "gatekeeper", "admin"],
  artcraft_apps: ["viewer", "builder", "gatekeeper", "admin"],
  artcraft_discover: ["viewer", "builder", "gatekeeper", "admin"],
  artcraft_help: ["viewer", "builder", "gatekeeper", "admin"],
  blender_status: ["viewer", "builder", "gatekeeper", "admin"],
  aseprite_status: ["viewer", "builder", "gatekeeper", "admin"],
  aseprite_list_scripts: ["viewer", "builder", "gatekeeper", "admin"],
  pixelcraft_status: ["viewer", "builder", "gatekeeper", "admin"],
  pixelcraft_commands: ["viewer", "builder", "gatekeeper", "admin"],
  cutscene_styles: ["viewer", "builder", "gatekeeper", "admin"],
  cutscene_list: ["viewer", "builder", "gatekeeper", "admin"],
  data_factory_status: ["viewer", "builder", "gatekeeper", "admin"],
  recorder_status: ["viewer", "builder", "gatekeeper", "admin"],
  shape_list: ["viewer", "builder", "gatekeeper", "admin"],
  stock_catalog: ["viewer", "builder", "gatekeeper", "admin"],
  photoshoot_status: ["viewer", "builder", "gatekeeper", "admin"],
  engine_status: ["viewer", "builder", "gatekeeper", "admin"],
  proc_catalog: ["viewer", "builder", "gatekeeper", "admin"],
  voxel_catalog: ["viewer", "builder", "gatekeeper", "admin"],
  addons_catalog: ["viewer", "builder", "gatekeeper", "admin"],
  spritebooth_status: ["viewer", "builder", "gatekeeper", "admin"],
  vst_list: ["viewer", "builder", "gatekeeper", "admin"],

  // Builder authoring (cannot assign QA verdicts, cannot install/exec host binaries)
  set_scene: ["builder", "admin"],
  load_template: ["builder", "admin"],
  save_project: ["builder", "admin"],
  load_project: ["builder", "admin"],
  spawn_entity: ["builder", "admin"],
  update_entity: ["builder", "admin"],
  delete_entity: ["builder", "admin"],
  set_entity_script: ["builder", "admin"],
  play: ["builder", "admin"],
  pause: ["builder", "admin"],
  step: ["builder", "admin"],
  reset: ["builder", "admin"],
  set_input: ["builder", "admin"],
  import_asset: ["builder", "admin"],
  update_scene: ["builder", "admin"],
  undo: ["builder", "admin"],
  set_design_md: ["builder", "admin"],
  workspace_set: ["builder", "admin"],
  workflow_set_steps: ["builder", "admin"],
  workflow_update_step: ["builder", "admin"],
  webapp_write_file: ["builder", "admin"],
  db_query: ["builder", "admin"],
  cutscene_build: ["builder", "admin"],
  data_factory_record: ["builder", "admin"],
  recorder_start: ["builder", "admin"],
  recorder_capture: ["builder", "admin"],
  recorder_stop: ["builder", "admin"],
  shape_generate: ["builder", "admin"],
  stock_file_asset: ["builder", "admin"],
  stock_import: ["builder", "admin"],
  photoshoot_render: ["builder", "admin"],
  engine_export_godot: ["builder", "admin"],
  engine_export_unity: ["builder", "admin"],
  proc_sprite: ["builder", "admin"],
  proc_sfx: ["builder", "admin"],
  proc_texture: ["builder", "admin"],
  proc_map: ["builder", "admin"],
  proc_voxel: ["builder", "admin"],
  proc_voxel_terrain: ["builder", "admin"],
  proc_voxel_sculpt: ["builder", "admin"],
  spritebooth_import: ["builder", "admin"],
  vst_render: ["admin"],

  // Independent Gatekeeper authority
  qa_run_gate: ["gatekeeper", "admin"],
  qa_run_lane_suite: ["gatekeeper", "admin"],
  qa_external_run: ["gatekeeper", "admin"],
  data_factory_export: ["gatekeeper", "admin"],

  // Administrator-only host binary execution, package installation & batch generation
  fleet_install: ["admin"],
  fleet_run: ["admin"],
  artcraft_run: ["admin"],
  artcraft_cli: ["admin"],
  blender_run_script: ["admin"],
  blender_bake_spritesheet: ["admin"],
  blender_verify_glb: ["admin"],
  aseprite_run_lua: ["admin"],
  aseprite_export_sheet: ["admin"],
  pixelcraft_run: ["admin"],
  pixelcraft_cli: ["admin"],
  data_factory_run_batch: ["admin"],
  stock_download: ["admin"],
  vst_scan: ["admin"]
});

export class CommandError extends Error {
  constructor(status = 400, message = "Command failed") {
    super(message);
    this.status = status;
  }
}

export class CommandRegistry {
  constructor() {
    this.commands = new Map();
    this.observers = new Set();
  }

  addObserver(fn) {
    if (typeof fn === "function") this.observers.add(fn);
    return () => this.observers.delete(fn);
  }

  _notifyObservers(event) {
    for (const fn of this.observers) {
      try {
        fn(event);
      } catch {
        // Observers must never break command execution
      }
    }
  }

  register({ name, description, inputSchema = { type: "object", properties: {} }, roles = null, handler }) {
    if (!name || typeof handler !== "function") {
      throw new Error("Command requires name and handler");
    }
    const resolvedRoles = Array.isArray(roles) && roles.length > 0
      ? roles.filter((r) => VALID_ROLES.includes(r))
      : (DEFAULT_ACTION_ROLES[name] || ["admin"]); // Fail-closed default: admin only
    this.commands.set(name, {
      name,
      description: description || "",
      inputSchema,
      roles: [...resolvedRoles],
      handler
    });
  }

  has(name) {
    return this.commands.has(name);
  }

  list(role = null) {
    const all = [...this.commands.values()];
    const filtered = role && VALID_ROLES.includes(role)
      ? all.filter((c) => c.roles.includes(role))
      : all;
    return filtered.map(({ name, description, inputSchema, roles }) => ({
      name,
      description,
      inputSchema,
      roles
    }));
  }

  async execute(name, params = {}, ctx = {}) {
    const cmd = this.commands.get(name);
    if (!cmd) {
      throw new CommandError(404, `Unknown action "${name}"`);
    }
    const callerRole = ctx.role || "admin";
    if (!cmd.roles.includes(callerRole)) {
      throw new CommandError(
        403,
        `Forbidden: role "${callerRole}" is not authorized to execute "${name}" (allowed roles: ${cmd.roles.join(", ")})`
      );
    }
    const cleanParams = params && typeof params === "object" ? params : {};
    const startedAt = Date.now();
    try {
      const result = await cmd.handler(cleanParams, ctx);
      const out = {
        ok: true,
        action: name,
        role: callerRole,
        version: ctx.session ? ctx.session.version : 0,
        result
      };
      this._notifyObservers({
        ok: true,
        action: name,
        role: callerRole,
        params: cleanParams,
        result,
        version: out.version,
        durationMs: Date.now() - startedAt,
        ts: new Date().toISOString()
      });
      return out;
    } catch (err) {
      this._notifyObservers({
        ok: false,
        action: name,
        role: callerRole,
        params: cleanParams,
        error: err?.message || "Command failed",
        status: err instanceof CommandError ? err.status : 500,
        durationMs: Date.now() - startedAt,
        ts: new Date().toISOString()
      });
      throw err;
    }
  }
}

export function createDefaultRegistry() {
  const registry = new CommandRegistry();

  registry.register({
    name: "get_scene",
    description: "Get the current live scene JSON, mode, score, and win state.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => ({
      scene: session.world.toJSON(),
      mode: session.loop.mode,
      score: session.world.score,
      won: session.world.won,
      version: session.version
    })
  });

  registry.register({
    name: "set_scene",
    description: "Replace the live scene JSON and broadcast the update to connected studio clients.",
    inputSchema: {
      type: "object",
      required: ["scene"],
      properties: {
        scene: { type: "object" },
        source: { type: "string" }
      }
    },
    handler: (params, { session }) => {
      if (!params.scene || typeof params.scene !== "object") {
        throw new CommandError(400, "Provide a valid scene object");
      }
      if (session.loop.mode !== "edit") {
        session.loop.reset();
      }
      const scene = session.world.loadScene(params.scene);
      const version = session.bumpVersion();
      session.broadcast("scene_changed", {
        version,
        source: params.source || "agent",
        scene
      });
      return { scene, version };
    }
  });

  registry.register({
    name: "load_template",
    description: "Load a starter template ('platformer', 'arena', or 'blank') into the live session.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", enum: ["platformer", "arena", "blank"] }
      }
    },
    handler: (params, { session }) => {
      const tpl = getTemplate(params.id);
      if (!tpl) {
        const valid = listTemplates().map((t) => t.id).join(", ");
        throw new CommandError(404, `Unknown template "${params.id}". Available: ${valid}`);
      }
      session.loop.reset();
      const scene = session.world.loadScene(tpl);
      const version = session.bumpVersion();
      session.broadcast("scene_changed", { version, source: "agent", scene });
      return { templateId: params.id, scene, version };
    }
  });

  registry.register({
    name: "save_project",
    description: "Save the current live scene as a named project on disk.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" }
      }
    },
    handler: (params, { session, projectsDir }) => {
      const scene = session.world.toJSON();
      const id = isValidProjectId(params.id)
        ? params.id
        : sanitizeProjectId(params.name || scene.name || "project");
      return saveProject(projectsDir, id, scene);
    }
  });

  registry.register({
    name: "load_project",
    description: "Load a saved project from disk by id into the live session.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" }
      }
    },
    handler: (params, { session, projectsDir }) => {
      if (!isValidProjectId(params.id)) {
        throw new CommandError(400, "Invalid project id");
      }
      const proj = getProject(projectsDir, params.id);
      if (!proj) {
        throw new CommandError(404, `Project "${params.id}" not found`);
      }
      session.loop.reset();
      const scene = session.world.loadScene(proj.scene);
      const version = session.bumpVersion();
      session.broadcast("scene_changed", { version, source: "agent", scene });
      return { id: proj.id, scene, version };
    }
  });

  registry.register({
    name: "spawn_entity",
    description: "Spawn a new entity in the live scene.",
    inputSchema: {
      type: "object",
      required: ["entity"],
      properties: {
        entity: { type: "object" }
      }
    },
    handler: (params, { session }) => {
      const def = params.entity && typeof params.entity === "object" ? params.entity : params;
      if (!def || typeof def !== "object" || Object.keys(def).length === 0) {
        throw new CommandError(400, "Provide entity definition");
      }
      const entity = session.world.spawn(def);
      const version = session.bumpVersion();
      session.broadcast("scene_changed", {
        version,
        source: "agent",
        scene: session.world.toJSON()
      });
      return { entity, version };
    }
  });

  registry.register({
    name: "update_entity",
    description: "Patch an existing entity by id (supports transform, sprite, physics, collider, script, name, active, layer).",
    inputSchema: {
      type: "object",
      required: ["id", "patch"],
      properties: {
        id: { type: "string" },
        patch: { type: "object" }
      }
    },
    handler: (params, { session }) => {
      const entity = session.world.getEntity(params.id);
      if (!entity) {
        throw new CommandError(404, `Entity "${params.id}" not found`);
      }
      const patch = params.patch;
      if (!patch || typeof patch !== "object") {
        throw new CommandError(400, "Provide patch object");
      }
      for (const key of ["name", "active", "layer", "script"]) {
        if (key in patch) entity[key] = patch[key];
      }
      for (const nested of ["transform", "sprite", "physics", "collider"]) {
        if (patch[nested] && typeof patch[nested] === "object") {
          entity[nested] = { ...(entity[nested] || {}), ...patch[nested] };
        }
      }
      const version = session.bumpVersion();
      session.broadcast("scene_changed", {
        version,
        source: "agent",
        scene: session.world.toJSON()
      });
      return { entity, version };
    }
  });

  registry.register({
    name: "delete_entity",
    description: "Delete an entity from the live scene by id.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" }
      }
    },
    handler: (params, { session }) => {
      const ok = session.world.destroy(params.id);
      if (!ok) {
        throw new CommandError(404, `Entity "${params.id}" not found`);
      }
      const version = session.bumpVersion();
      session.broadcast("scene_changed", {
        version,
        source: "agent",
        scene: session.world.toJSON()
      });
      return { deleted: true, id: params.id, version };
    }
  });

  registry.register({
    name: "set_entity_script",
    description: "Set or replace the JavaScript lifecycle script on an entity by id.",
    inputSchema: {
      type: "object",
      required: ["id", "script"],
      properties: {
        id: { type: "string" },
        script: { type: "string" }
      }
    },
    handler: (params, { session }) => {
      const entity = session.world.getEntity(params.id);
      if (!entity) {
        throw new CommandError(404, `Entity "${params.id}" not found`);
      }
      if (typeof params.script === "string") {
        entity.script = { enabled: true, code: params.script };
      } else if (params.script && typeof params.script === "object" && typeof params.script.code === "string") {
        entity.script = { enabled: params.script.enabled !== false, code: params.script.code };
      } else {
        throw new CommandError(400, "script must be a code string or { code, enabled } object");
      }
      const version = session.bumpVersion();
      session.broadcast("scene_changed", {
        version,
        source: "agent",
        scene: session.world.toJSON()
      });
      return { entity, version };
    }
  });

  registry.register({
    name: "play",
    description: "Start/resume Play mode in the isolated server sandbox.",
    inputSchema: { type: "object", properties: {} },
    handler: async (_params, { session }) => session.startSandboxedPlay()
  });

  registry.register({
    name: "pause",
    description: "Pause Play mode in the session.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => {
      session.loop.pause();
      return { mode: session.loop.mode, score: session.world.score, won: session.world.won };
    }
  });

  registry.register({
    name: "step",
    description: "Step the isolated headless simulation forward by N fixed 60 Hz frames (1..600).",
    inputSchema: {
      type: "object",
      properties: {
        frames: { type: "number", minimum: 1, maximum: 600, default: 1 }
      }
    },
    handler: async (params, { session }) => {
      const sim = await session.runSandboxedStep(params.frames ?? 1);
      const version = session.bumpVersion();
      const scene = session.world.toJSON();
      session.broadcast("scene_changed", { version, source: "agent", scene });
      return {
        frames: sim.frames,
        mode: sim.mode,
        score: sim.score,
        won: sim.won,
        entitiesCount: scene.entities.length,
        version
      };
    }
  });

  registry.register({
    name: "reset",
    description: "Reset simulation back to Edit mode and restore the pre-Play scene snapshot.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => {
      session.loop.reset();
      const version = session.bumpVersion();
      const scene = session.world.toJSON();
      session.broadcast("scene_changed", { version, source: "agent", scene });
      return { mode: session.loop.mode, score: session.world.score, won: session.world.won, version };
    }
  });

  registry.register({
    name: "set_input",
    description: "Set or release a virtual input key ('left', 'right', 'up', 'down', 'jump', 'action') for headless playtesting.",
    inputSchema: {
      type: "object",
      required: ["key", "pressed"],
      properties: {
        key: { type: "string", enum: INPUT_KEYS },
        pressed: { type: "boolean" }
      }
    },
    handler: (params, { session }) => {
      if (!INPUT_KEYS.includes(params.key)) {
        throw new CommandError(400, `Invalid input key "${params.key}". Valid: ${INPUT_KEYS.join(", ")}`);
      }
      session.input.setVirtualInput(params.key, Boolean(params.pressed));
      return { key: params.key, pressed: Boolean(params.pressed) };
    }
  });

  registry.register({
    name: "get_state",
    description: "Inspect live simulation state: mode, score, win flag, and compact entity positions/velocities.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => ({
      mode: session.loop.mode,
      score: session.world.score,
      won: session.world.won,
      version: session.version,
      entities: session.world.entities.map((e) => ({
        id: e.id,
        name: e.name,
        active: Boolean(e.active),
        x: e.transform?.x ?? 0,
        y: e.transform?.y ?? 0,
        w: e.transform?.w ?? 0,
        h: e.transform?.h ?? 0,
        vx: e.physics?.vx ?? 0,
        vy: e.physics?.vy ?? 0,
        grounded: Boolean(e.physics?.grounded),
        tag: e.collider?.tag ?? ""
      }))
    })
  });

  registry.register({
    name: "get_console_logs",
    description: "Read script/runtime console logs from the live session.",
    inputSchema: {
      type: "object",
      properties: {
        clear: { type: "boolean" }
      }
    },
    handler: (params, { session }) => {
      const logs = [...session.logs];
      if (params.clear) {
        session.logs.length = 0;
      }
      return { logs, count: logs.length };
    }
  });

  registry.register({
    name: "import_asset",
    description: "Import a validated SVG/PNG/WebP/WAV/MP3/OGG asset into the project and attach it to the live scene. Provide { name, kind, src } (data:image/ or data:audio/ URL or raw <svg>), { name, content, mimeType }, or { path } relative to assetsDir.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        kind: { type: "string", enum: ["svg", "image", "audio"] },
        src: { type: "string" },
        content: { type: "string" },
        mimeType: { type: "string" },
        path: { type: "string" }
      }
    },
    handler: (params, { session, assetsDir, importedAssets }) => {
      const normalized = { ...params };
      if (!normalized.src && typeof normalized.content === "string" && normalized.content.trim()) {
        const raw = normalized.content.trim();
        if (raw.startsWith("<svg") || raw.startsWith("data:image/") || raw.startsWith("data:audio/")) {
          normalized.src = raw;
        } else {
          const mime = normalized.mimeType
            || (normalized.kind === "audio" ? "audio/wav" : normalized.kind === "svg" ? "image/svg+xml" : "image/png");
          normalized.src = `data:${mime};base64,${raw}`;
        }
        if (!normalized.kind) {
          normalized.kind = normalized.src.startsWith("data:audio/")
            ? "audio"
            : (normalized.src.startsWith("<svg") || normalized.src.startsWith("data:image/svg") ? "svg" : "image");
        }
      }
      const asset = importAssetFromPayload(normalized, { assetsDir, importedAssets });
      session.world.addAsset(asset);
      session.audio?.syncAssets?.(session.world.assets);
      const version = session.bumpVersion();
      session.broadcast("asset_imported", { asset, version });
      session.broadcast("scene_changed", { version, source: "agent", scene: session.world.toJSON() });
      return { asset, version };
    }
  });

  registry.register({
    name: "list_templates",
    description: "List available starter templates (id, name, description).",
    inputSchema: { type: "object", properties: {} },
    handler: () => ({
      templates: listTemplates().map(({ id, name, description }) => ({ id, name, description }))
    })
  });

  registry.register({
    name: "list_projects",
    description: "List saved projects on disk.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { projectsDir }) => ({
      projects: listProjects(projectsDir)
    })
  });

  registry.register({
    name: "list_assets",
    description: "List available built-in, disk, imported, and scene-attached assets.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session, assetsDir, importedAssets }) => {
      const disk = scanAssetsDir(assetsDir);
      const sceneAssets = session.world.assets || [];
      const seen = new Set();
      const assets = [];
      for (const a of [...BUILTIN_ASSETS, ...disk, ...importedAssets, ...sceneAssets]) {
        if (!a || seen.has(a.id)) continue;
        seen.add(a.id);
        assets.push({ id: a.id, name: a.name, kind: a.kind, hasSrc: Boolean(a.src) });
      }
      return { assets, count: assets.length };
    }
  });

  registry.register({
    name: "update_scene",
    description: "Patch top-level scene settings (name, bgColor, gravityY, mode25d, camera).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        bgColor: { type: "string" },
        gravityY: { type: "number" },
        mode25d: { type: "boolean" },
        camera: { type: "object" }
      }
    },
    handler: (params, { session }) => {
      const s = session.world.scene;
      if (typeof params.name === "string") s.name = params.name;
      if (typeof params.bgColor === "string") s.bgColor = params.bgColor;
      if (typeof params.gravityY === "number" && Number.isFinite(params.gravityY)) s.gravityY = params.gravityY;
      if (typeof params.mode25d === "boolean") s.mode25d = params.mode25d;
      if (params.camera && typeof params.camera === "object") {
        s.camera = { ...s.camera, ...params.camera };
      }
      const version = session.bumpVersion();
      const scene = session.world.toJSON();
      session.broadcast("scene_changed", { version, source: "agent", scene });
      return { scene, version };
    }
  });

  registry.register({
    name: "undo",
    description: "Restore the previous scene snapshot from the session undo stack (e.g., revert the last Brain run).",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => {
      const restored = session.popUndo();
      if (!restored) {
        return { undone: false, remaining: 0 };
      }
      return { undone: true, ...restored };
    }
  });

  registry.register({
    name: "get_design_md",
    description: "Read the project's attached DESIGN.md visual design guide (if any).",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => ({
      designMd: session.designMd,
      length: session.designMd.length
    })
  });

  registry.register({
    name: "set_design_md",
    description: "Attach or update a DESIGN.md visual style guide for the session; Brain automatically follows it.",
    inputSchema: {
      type: "object",
      required: ["content"],
      properties: {
        content: { type: "string" }
      }
    },
    handler: (params, { session }) => {
      if (typeof params.content !== "string") {
        throw new CommandError(400, "Provide content string for DESIGN.md");
      }
      const saved = session.setDesignMd(params.content);
      return { length: saved.length };
    }
  });

  registry.register({
    name: "export_html",
    description: "Build a standalone playable HTML5 file from the current live scene.",
    inputSchema: { type: "object", properties: {} },
    handler: (_params, { session }) => {
      const html = buildStandaloneHtml(session.world.toJSON());
      return { html, bytes: Buffer.byteLength(html, "utf8") };
    }
  });

  return registry;
}
