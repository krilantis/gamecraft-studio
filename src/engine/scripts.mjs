export class ScriptRunner {
  constructor({ onLog } = {}) {
    this._compiled = new Map();
    this.onLog = typeof onLog === "function" ? onLog : null;
  }

  _log(level, entityId, message) {
    if (this.onLog) {
      this.onLog({ level, entityId, message: String(message), time: Date.now() });
    }
  }

  clear() {
    this._compiled.clear();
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
      const exportsObj = {};
      const fn = new Function("exports", code);
      fn(exportsObj);
      const hooks = {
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
      try {
        hooks.onStart(this._makeApi(entity, world, input, audio, control));
      } catch (err) {
        this._log("error", entity.id, `onStart error in ${entity.name}: ${err.message}`);
      }
    }
  }

  runUpdate(dt, world, input, audio, control) {
    for (const entity of [...world.entities]) {
      if (!entity.active) continue;
      if (!world.getEntity(entity.id)) continue;
      const hooks = this._compiled.get(entity.id);
      if (!hooks?.onUpdate) continue;
      try {
        hooks.onUpdate(dt, this._makeApi(entity, world, input, audio, control));
      } catch (err) {
        this._log("error", entity.id, `onUpdate error in ${entity.name}: ${err.message}`);
      }
    }
  }

  runCollide(pairs, world, input, audio, control) {
    for (const { a, b } of pairs) {
      if (a.active && world.getEntity(a.id)) {
        const hooksA = this._compiled.get(a.id);
        if (hooksA?.onCollide) {
          try {
            hooksA.onCollide(b, this._makeApi(a, world, input, audio, control));
          } catch (err) {
            this._log("error", a.id, `onCollide error in ${a.name}: ${err.message}`);
          }
        }
      }
      if (b.active && world.getEntity(b.id)) {
        const hooksB = this._compiled.get(b.id);
        if (hooksB?.onCollide) {
          try {
            hooksB.onCollide(a, this._makeApi(b, world, input, audio, control));
          } catch (err) {
            this._log("error", b.id, `onCollide error in ${b.name}: ${err.message}`);
          }
        }
      }
    }
  }
}
