import { stepPhysics } from "./physics.mjs";

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;

export class GameLoop {
  constructor({ world, input, audio, scripts, renderer = null, onStateChange = null, onScoreChange = null, onWin = null } = {}) {
    this.world = world;
    this.input = input;
    this.audio = audio;
    this.scripts = scripts;
    this.renderer = renderer;
    this.onStateChange = onStateChange;
    this.onScoreChange = onScoreChange;
    this.onWin = onWin;

    this.mode = "edit";
    this._accumulator = 0;
    this._rafId = null;
    this._lastTime = 0;
    this._hasStartedPlay = false;
    this._pendingReset = false;
  }

  _notify() {
    if (this.onStateChange) {
      this.onStateChange({ mode: this.mode, score: this.world.score, won: this.world.won });
    }
  }

  _startSession() {
    this.world.snapshot();
    this.world.score = 0;
    this.world.won = false;
    this._accumulator = 0;
    this._hasStartedPlay = true;
    this.audio?.syncAssets?.(this.world.assets);
    this.scripts.compileAll(this.world);
    this.scripts.runStart(this.world, this.input, this.audio, this._control());
  }

  _control() {
    return {
      onScoreChange: (score) => this.onScoreChange?.(score),
      onWin: () => {
        this.onWin?.();
        this._notify();
      },
      requestReset: () => {
        this._pendingReset = true;
      }
    };
  }

  play() {
    if (this.mode === "play") return;
    if (this.mode === "edit" || !this._hasStartedPlay) {
      this._startSession();
    }
    this.mode = "play";
    this._notify();
  }

  pause() {
    if (this.mode !== "play") return;
    this.mode = "paused";
    this._notify();
  }

  step() {
    if (this.mode === "edit" || !this._hasStartedPlay) {
      this._startSession();
      this.mode = "paused";
    }
    this.stepFixed(FIXED_DT);
    this._notify();
  }

  reset() {
    this.mode = "edit";
    this._accumulator = 0;
    this._pendingReset = false;
    this.audio?.stopAll?.();
    if (this._hasStartedPlay) {
      this.world.restore();
      this._hasStartedPlay = false;
    }
    this.scripts.clear();
    this.input.clear();
    this._notify();
  }

  stepFixed(dt = FIXED_DT) {
    this.input.beginTick();
    this.scripts.runUpdate(dt, this.world, this.input, this.audio, this._control());
    const pairs = stepPhysics(this.world, dt);
    if (pairs.length > 0) {
      this.scripts.runCollide(pairs, this.world, this.input, this.audio, this._control());
    }
    if (this._pendingReset) {
      this._pendingReset = false;
      this.reset();
    }
  }

  advance(frameDt) {
    if (this.mode !== "play") return 0;
    const clamped = Math.min(MAX_FRAME_DT, Math.max(0, Number(frameDt) || 0));
    this._accumulator += clamped;
    let steps = 0;
    while (this._accumulator >= FIXED_DT) {
      this.stepFixed(FIXED_DT);
      this._accumulator -= FIXED_DT;
      steps++;
      if (this.mode !== "play") break;
    }
    return steps;
  }

  startRenderLoop(getRenderArgs) {
    if (this._rafId !== null || typeof requestAnimationFrame !== "function") return;
    this._lastTime = performance.now();
    const frame = (now) => {
      const dt = (now - this._lastTime) / 1000;
      this._lastTime = now;
      if (this.mode === "play") {
        this.advance(dt);
      }
      if (this.renderer && typeof getRenderArgs === "function") {
        const args = getRenderArgs();
        if (args?.ctx) {
          this.renderer.render(args.ctx, this.world, {
            width: args.width,
            height: args.height,
            selectedId: args.selectedId,
            mode: this.mode
          });
        }
      }
      this._rafId = requestAnimationFrame(frame);
    };
    this._rafId = requestAnimationFrame(frame);
  }

  stopRenderLoop() {
    if (this._rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }
}
