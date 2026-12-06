import { AudioSystem, INPUT_KEYS, InputManager, World } from "../src/engine/index.mjs";
import { getTemplate } from "../src/templates/index.mjs";
import { CommandError } from "./command-registry.mjs";
import { runSandboxedPlaytest } from "./sandbox-sim.mjs";

export class StudioSession {
  constructor({ initialScene = null, forceIsolationUnavailable = false } = {}) {
    const startScene = initialScene || getTemplate("platformer") || {};
    this.world = new World(startScene);
    this.input = new InputManager();
    this.audio = new AudioSystem();
    this.logs = [];
    this.version = 1;
    this.clients = new Set();
    this.undoStack = [];
    this.designMd = "";
    this.onMutate = null;
    this.forceIsolationUnavailable = Boolean(forceIsolationUnavailable);

    // Server-side play state NEVER compiles or runs entity scripts in the host Node process.
    // All server-side script execution runs strictly through runSandboxedPlaytest().
    this._mode = "edit";
    this._hasStartedPlay = false;

    const session = this;
    this.loop = {
      get mode() {
        return session._mode;
      },
      get _hasStartedPlay() {
        return session._hasStartedPlay;
      },
      play() {
        if (session._mode === "play") return;
        if (session._mode === "edit" || !session._hasStartedPlay) {
          session.world.snapshot();
          session.world.score = 0;
          session.world.won = false;
          session._hasStartedPlay = true;
        }
        session._mode = "play";
        session._broadcastTransport();
      },
      pause() {
        if (session._mode !== "play") return;
        session._mode = "paused";
        session._broadcastTransport();
      },
      reset() {
        session._mode = "edit";
        session.audio?.stopAll?.();
        if (session._hasStartedPlay) {
          session.world.restore();
          session._hasStartedPlay = false;
        }
        session.input.clear();
        session._broadcastTransport();
      }
    };
  }

  _broadcastTransport() {
    this.broadcast("transport", {
      mode: this._mode,
      score: this.world.score,
      won: this.world.won,
      version: this.version
    });
  }

  _collectVirtualInputs() {
    const out = {};
    for (const k of INPUT_KEYS) {
      if (this.input.isDown(k)) out[k] = true;
    }
    return out;
  }

  async startSandboxedPlay() {
    if (this._mode === "play") {
      return { mode: this._mode, score: this.world.score, won: this.world.won };
    }
    const isFresh = this._mode === "edit" || !this._hasStartedPlay;
    if (isFresh) {
      this.world.snapshot();
      this.world.score = 0;
      this.world.won = false;
      this._hasStartedPlay = true;
    }
    const sim = await runSandboxedPlaytest({
      scene: this.world.toJSON(),
      frames: 0,
      runStart: isFresh,
      inputs: this._collectVirtualInputs(),
      score: this.world.score,
      won: this.world.won,
      forceUnavailable: this.forceIsolationUnavailable
    });
    if (sim.unavailable) {
      if (isFresh) {
        this.world.restore();
        this._hasStartedPlay = false;
      }
      throw new CommandError(503, sim.error || "OS isolation unavailable; refusing unsandboxed server play");
    }
    if (!sim.ok) {
      this.pushLog("error", sim.error || "Isolated simulation failed");
      throw new CommandError(400, sim.error || "Isolated simulation failed");
    }
    if (sim.scene) {
      const savedSnapshot = this.world._snapshotData;
      this.world.loadScene(sim.scene);
      if (savedSnapshot) this.world._snapshotData = savedSnapshot;
    }
    this.world.score = Number(sim.score ?? this.world.score);
    this.world.won = Boolean(sim.won ?? this.world.won);
    for (const entry of sim.logs || []) {
      this.pushLog(entry.level || "info", entry.message || "", entry.entityId || null);
    }
    this._mode = "play";
    this._broadcastTransport();
    return { mode: this._mode, score: this.world.score, won: this.world.won };
  }

  async runSandboxedStep(frames = 1) {
    const count = Math.max(1, Math.min(600, Math.floor(Number(frames) || 1)));
    const isFresh = this._mode === "edit" || !this._hasStartedPlay;
    if (isFresh) {
      this.world.snapshot();
      this.world.score = 0;
      this.world.won = false;
      this._hasStartedPlay = true;
      this._mode = "paused";
    }
    const sim = await runSandboxedPlaytest({
      scene: this.world.toJSON(),
      frames: count,
      runStart: isFresh,
      inputs: this._collectVirtualInputs(),
      score: this.world.score,
      won: this.world.won,
      forceUnavailable: this.forceIsolationUnavailable
    });
    if (sim.unavailable) {
      if (isFresh) {
        this.world.restore();
        this._hasStartedPlay = false;
        this._mode = "edit";
      }
      throw new CommandError(503, sim.error || "OS isolation unavailable; refusing unsandboxed server step");
    }
    if (!sim.ok) {
      this.pushLog("error", sim.error || "Isolated simulation terminated");
      throw new CommandError(400, sim.error || "Isolated simulation terminated");
    }
    if (sim.scene) {
      const savedSnapshot = this.world._snapshotData;
      this.world.loadScene(sim.scene);
      if (savedSnapshot) this.world._snapshotData = savedSnapshot;
    }
    this.world.score = Number(sim.score ?? this.world.score);
    this.world.won = Boolean(sim.won ?? this.world.won);
    for (const entry of sim.logs || []) {
      this.pushLog(entry.level || "info", entry.message || "", entry.entityId || null);
    }
    if (sim.resetRequested) {
      this.loop.reset();
    }
    return {
      frames: sim.simulatedFrames ?? count,
      mode: this._mode,
      score: this.world.score,
      won: this.world.won,
      errors: sim.errors || []
    };
  }

  notifyMutated(reason = "scene_changed") {
    try {
      this.onMutate?.(reason);
    } catch {
      // ignore
    }
  }

  pushUndo(label = "snapshot") {
    this.undoStack.push({
      label: String(label || "snapshot"),
      ts: Date.now(),
      scene: this.world.toJSON()
    });
    if (this.undoStack.length > 30) {
      this.undoStack.shift();
    }
    return this.undoStack.length;
  }

  popUndo() {
    if (this.undoStack.length === 0) return null;
    const snap = this.undoStack.pop();
    if (this.loop.mode !== "edit") {
      this.loop.reset();
    }
    const scene = this.world.loadScene(snap.scene);
    const version = this.bumpVersion();
    this.notifyMutated("undo");
    this.broadcast("scene_changed", { version, source: "agent", scene });
    return { label: snap.label, scene, version, remaining: this.undoStack.length };
  }

  setDesignMd(text) {
    this.designMd = String(text || "").slice(0, 32000);
    this.notifyMutated("design_md_changed");
    this.broadcast("design_changed", { length: this.designMd.length });
    return this.designMd;
  }

  pushLog(level = "info", message = "", entityId = null) {
    const entry = {
      ts: Date.now(),
      level: String(level || "info"),
      entityId: entityId || null,
      message: String(message || "")
    };
    this.logs.push(entry);
    if (this.logs.length > 200) {
      this.logs.splice(0, this.logs.length - 200);
    }
    this.broadcast("log", entry);
    return entry;
  }

  bumpVersion(reason = "scene_mutated") {
    this.version += 1;
    if (this._mode === "edit") {
      this.notifyMutated(reason);
    }
    return this.version;
  }

  addSseClient(res) {
    this.clients.add(res);
    const hello = JSON.stringify({
      version: this.version,
      mode: this.loop.mode,
      score: this.world.score,
      won: this.world.won
    });
    res.write(`event: connected\ndata: ${hello}\n\n`);
  }

  removeSseClient(res) {
    this.clients.delete(res);
  }

  broadcast(event, data = {}) {
    if (this.clients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...this.clients]) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }
}
