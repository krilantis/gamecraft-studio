/**
 * Isolated simulation worker executed inside an OS-level sandbox
 * (Linux unshare --user --net + prlimit --cpu --fsize=0 + Node --permission + stripped env).
 * Never run this with host write privileges or credentials.
 */
import vm from "node:vm";
import { AudioSystem, FIXED_DT, InputManager, World, stepPhysics } from "../src/engine/index.mjs";

// Defense-in-depth: strip network globals inside worker runtime as well
try {
  delete globalThis.fetch;
  delete globalThis.WebSocket;
  delete globalThis.XMLHttpRequest;
} catch {
  // ignore
}

class IsolatedScriptRunner {
  constructor({ onLog, callTimeoutMs = 400 } = {}) {
    this._compiled = new Map();
    this.onLog = typeof onLog === "function" ? onLog : null;
    this.callTimeoutMs = Math.max(50, Math.min(2000, Number(callTimeoutMs) || 400));
  }

  _log(level, entityId, message) {
    if (this.onLog) {
      this.onLog({ level, entityId, message: String(message), time: Date.now() });
    }
  }

  compileAll(world) {
    this._compiled.clear();
    for (const entity of world.entities) {
      if (!entity.active || !entity.script?.code?.trim()) continue;
      this.compileEntity(entity);
    }
  }

  compileEntity(entity) {
    const code = entity.script?.code;
    if (!code || !code.trim()) {
      this._compiled.delete(entity.id);
      return null;
    }
    try {
      const exportsObj = Object.create(null);
      const sandbox = Object.assign(Object.create(null), {
        exports: exportsObj,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        Date,
        isNaN,
        isFinite,
        parseInt,
        parseFloat
      });
      const ctx = vm.createContext(sandbox, {
        name: `entity:${entity.id}`,
        codeGeneration: { strings: false, wasm: false }
      });
      const script = new vm.Script(`(function(exports){\n"use strict";\n${code}\n})(exports);`, {
        filename: `entity_${entity.id}.js`
      });
      script.runInContext(ctx, { timeout: this.callTimeoutMs });
      const hooks = {
        ctx,
        onStart: typeof exportsObj.onStart === "function" ? exportsObj.onStart : null,
        onUpdate: typeof exportsObj.onUpdate === "function" ? exportsObj.onUpdate : null,
        onCollide: typeof exportsObj.onCollide === "function" ? exportsObj.onCollide : null
      };
      this._compiled.set(entity.id, hooks);
      return hooks;
    } catch (err) {
      this._log("error", entity.id, `Compile error in ${entity.name}: ${err.message}`);
      this._compiled.delete(entity.id);
      return null;
    }
  }

  _invokeHook(hooks, hookName, args, entity, label) {
    if (!hooks?.[hookName]) return;
    try {
      hooks.ctx.__gc_args = args;
      const callScript = new vm.Script(`exports.${hookName}.apply(null, __gc_args);`);
      callScript.runInContext(hooks.ctx, { timeout: this.callTimeoutMs });
    } catch (err) {
      this._log("error", entity.id, `${label} error in ${entity.name}: ${err.message}`);
    } finally {
      try {
        delete hooks.ctx.__gc_args;
      } catch {
        // ignore
      }
    }
  }

  _makeApi(entity, world, input, audio, control) {
    const runner = this;
    return {
      entity,
      world: {
        findByName: (name) => world.findByName(name),
        findByTag: (tag) => world.findByTag(tag),
        spawn: (def) => {
          const spawned = world.spawn(def);
          if (spawned.script?.code) runner.compileEntity(spawned);
          return spawned;
        },
        destroy: (id) => world.destroy(id)
      },
      input: {
        isDown: (key) => input.isDown(key),
        justPressed: (key) => input.justPressed(key),
        get axes() {
          return input.axes;
        }
      },
      audio: {
        play: (name, opts) => audio.play(name, opts),
        stop: (name) => audio.stop?.(name),
        stopAll: () => audio.stopAll?.(),
        hasClip: (name) => Boolean(audio.hasClip?.(name))
      },
      scene: {
        get score() {
          return world.score;
        },
        setScore: (n) => {
          world.score = Number(n) || 0;
          control?.onScoreChange?.(world.score);
        },
        win: () => {
          if (!world.won) {
            world.won = true;
            audio.play("win");
            control?.onWin?.();
          }
        },
        reset: () => {
          control?.requestReset?.();
        }
      },
      log: (msg) => this._log("info", entity.id, msg)
    };
  }

  runStart(world, input, audio, control) {
    for (const entity of [...world.entities]) {
      if (!entity.active) continue;
      const hooks = this._compiled.get(entity.id);
      if (!hooks?.onStart) continue;
      this._invokeHook(hooks, "onStart", [this._makeApi(entity, world, input, audio, control)], entity, "onStart");
    }
  }

  runUpdate(dt, world, input, audio, control) {
    for (const entity of [...world.entities]) {
      if (!entity.active) continue;
      if (!world.getEntity(entity.id)) continue;
      const hooks = this._compiled.get(entity.id);
      if (!hooks?.onUpdate) continue;
      this._invokeHook(hooks, "onUpdate", [dt, this._makeApi(entity, world, input, audio, control)], entity, "onUpdate");
    }
  }

  runCollide(pairs, world, input, audio, control) {
    for (const { a, b } of pairs) {
      if (a.active && world.getEntity(a.id)) {
        const hooksA = this._compiled.get(a.id);
        if (hooksA?.onCollide) {
          this._invokeHook(hooksA, "onCollide", [b, this._makeApi(a, world, input, audio, control)], a, "onCollide");
        }
      }
      if (b.active && world.getEntity(b.id)) {
        const hooksB = this._compiled.get(b.id);
        if (hooksB?.onCollide) {
          this._invokeHook(hooksB, "onCollide", [a, this._makeApi(b, world, input, audio, control)], b, "onCollide");
        }
      }
    }
  }
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  const payload = raw ? JSON.parse(raw) : {};
  const frames = Math.max(0, Math.min(600, Math.floor(Number(payload.frames ?? 60))));
  const runStart = payload.runStart !== false;
  const inputs = payload.inputs && typeof payload.inputs === "object" ? payload.inputs : {};

  const world = new World(payload.scene || {});
  if (typeof payload.score === "number") world.score = payload.score;
  if (typeof payload.won === "boolean") world.won = payload.won;

  const input = new InputManager();
  for (const [key, pressed] of Object.entries(inputs)) {
    input.setVirtualInput(key, Boolean(pressed));
  }
  const audio = new AudioSystem();
  const logs = [];
  const errors = [];
  const scripts = new IsolatedScriptRunner({
    callTimeoutMs: payload.callTimeoutMs || 400,
    onLog: (entry) => {
      logs.push(entry);
      if (entry.level === "error") errors.push(entry.message);
    }
  });

  let resetRequested = false;
  const control = {
    onScoreChange: () => {},
    onWin: () => {},
    requestReset: () => {
      resetRequested = true;
    }
  };

  scripts.compileAll(world);
  if (runStart) {
    scripts.runStart(world, input, audio, control);
  }
  let executedFrames = 0;
  for (let f = 0; f < frames; f++) {
    if (resetRequested) break;
    input.beginTick();
    scripts.runUpdate(FIXED_DT, world, input, audio, control);
    const pairs = stepPhysics(world, FIXED_DT);
    if (pairs.length > 0) {
      scripts.runCollide(pairs, world, input, audio, control);
    }
    executedFrames += 1;
  }

  process.stdout.write(JSON.stringify({
    ok: true,
    simulatedFrames: executedFrames,
    score: world.score,
    won: world.won,
    resetRequested,
    scene: world.toJSON(),
    logs: logs.slice(-200),
    errors: errors.slice(0, 100)
  }));
}

main().catch((err) => {
  process.stderr.write(String(err?.stack || err?.message || err));
  process.exit(1);
});
