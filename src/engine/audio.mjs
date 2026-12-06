export class AudioSystem {
  constructor() {
    this._ctx = null;
    this.muted = false;
    this._clips = new Map();
    this._activeElements = new Map();
  }

  registerClip(key, src) {
    if (!key || typeof src !== "string" || !src.trim()) return false;
    this._clips.set(String(key), src.trim());
    return true;
  }

  hasClip(name) {
    return this._clips.has(String(name || ""));
  }

  syncAssets(assets = []) {
    if (!Array.isArray(assets)) return 0;
    let count = 0;
    for (const asset of assets) {
      if (!asset || asset.kind !== "audio" || typeof asset.src !== "string" || !asset.src.trim()) continue;
      if (asset.id) this.registerClip(asset.id, asset.src);
      if (asset.name) {
        this.registerClip(asset.name, asset.src);
        const base = String(asset.name).replace(/\.[^.]+$/, "");
        if (base) this.registerClip(base, asset.src);
      }
      count++;
    }
    return count;
  }

  _ensureContext() {
    if (this._ctx) return this._ctx;
    const g = typeof globalThis !== "undefined" ? globalThis : null;
    const AudioCtx = g?.AudioContext || g?.webkitAudioContext || null;
    if (!AudioCtx) return null;
    try {
      this._ctx = new AudioCtx();
    } catch {
      this._ctx = null;
    }
    return this._ctx;
  }

  unlock() {
    const ctx = this._ensureContext();
    if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx.resume().catch(() => {});
    }
    return Boolean(ctx);
  }

  stop(name) {
    const key = String(name || "");
    const active = this._activeElements.get(key);
    if (!active) return false;
    for (const el of active) {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // ignore
      }
    }
    this._activeElements.delete(key);
    return true;
  }

  stopAll() {
    for (const key of [...this._activeElements.keys()]) {
      this.stop(key);
    }
  }

  play(name, options = {}) {
    if (this.muted) return false;
    const key = String(name || "");

    // Custom audio clip (WAV/MP3/OGG data URL or URL)
    const clipSrc = this._clips.get(key);
    if (clipSrc) {
      const g = typeof globalThis !== "undefined" ? globalThis : null;
      const AudioCtor = g?.Audio;
      if (typeof AudioCtor !== "function") return false;
      try {
        const el = new AudioCtor(clipSrc);
        const vol = Number(options?.volume);
        el.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1;
        el.loop = Boolean(options?.loop);
        let list = this._activeElements.get(key);
        if (!list) {
          list = new Set();
          this._activeElements.set(key, list);
        }
        list.add(el);
        const cleanup = () => { list.delete(el); };
        if (typeof el.addEventListener === "function") {
          el.addEventListener("ended", cleanup, { once: true });
          el.addEventListener("error", cleanup, { once: true });
        }
        const p = el.play?.();
        if (p && typeof p.catch === "function") {
          p.catch(cleanup);
        }
        return true;
      } catch {
        return false;
      }
    }

    const ctx = this._ensureContext();
    if (!ctx) return false;

    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    try {
      if (key === "jump") {
        this._tone(ctx, "sine", 220, 520, now, 0.12, 0.14);
      } else if (key === "coin") {
        this._tone(ctx, "triangle", 880, 1320, now, 0.14, 0.14);
      } else if (key === "hit") {
        this._tone(ctx, "square", 140, 60, now, 0.1, 0.12);
      } else if (key === "win") {
        this._tone(ctx, "triangle", 523.25, 523.25, now, 0.09, 0.14);
        this._tone(ctx, "triangle", 659.25, 659.25, now + 0.09, 0.09, 0.14);
        this._tone(ctx, "triangle", 783.99, 1046.5, now + 0.18, 0.18, 0.16);
      } else {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  _tone(ctx, type, startFreq, endFreq, startTime, duration, volume) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }
    gain.gain.setValueAtTime(volume, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }
}
