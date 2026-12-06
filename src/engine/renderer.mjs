export class Renderer {
  constructor() {
    this._imageCache = new Map();
  }

  _getImage(src) {
    if (!src) return null;
    if (this._imageCache.has(src)) {
      return this._imageCache.get(src);
    }
    if (typeof Image === "undefined") return null;
    const img = new Image();
    const entry = { img, loaded: false, error: false };
    img.onload = () => {
      entry.loaded = true;
    };
    img.onerror = () => {
      entry.error = true;
    };
    img.src = src;
    this._imageCache.set(src, entry);
    return entry;
  }

  computeCamera(world, viewW, viewH, followTarget = true) {
    const cam = world.camera;
    const zoom = cam.zoom > 0 ? cam.zoom : 1;
    let cx = cam.x || 0;
    let cy = cam.y || 0;

    if (followTarget && cam.targetId) {
      const target = world.getEntity(cam.targetId);
      if (target && target.transform) {
        const tw = (target.transform.w || 32) * (target.transform.scaleX ?? 1);
        const th = (target.transform.h || 32) * (target.transform.scaleY ?? 1);
        cx = target.transform.x + tw / 2 - viewW / (2 * zoom);
        cy = target.transform.y + th / 2 - viewH / (2 * zoom);
      }
    }

    if (cam.bounds) {
      const minX = Number(cam.bounds.minX ?? 0);
      const minY = Number(cam.bounds.minY ?? 0);
      const maxX = Number(cam.bounds.maxX ?? 1600);
      const maxY = Number(cam.bounds.maxY ?? 900);
      const maxCamX = Math.max(minX, maxX - viewW / zoom);
      const maxCamY = Math.max(minY, maxY - viewH / zoom);
      cx = Math.max(minX, Math.min(maxCamX, cx));
      cy = Math.max(minY, Math.min(maxCamY, cy));
    }

    return { x: cx, y: cy, zoom };
  }

  screenToWorld(world, sx, sy, viewW, viewH, followTarget = false) {
    const cam = this.computeCamera(world, viewW, viewH, followTarget);
    return {
      x: sx / cam.zoom + cam.x,
      y: sy / cam.zoom + cam.y
    };
  }

  render(ctx, world, { width, height, selectedId = null, mode = "edit" } = {}) {
    if (!ctx) return;
    const w = width || ctx.canvas?.width || 800;
    const h = height || ctx.canvas?.height || 450;

    ctx.save();
    ctx.fillStyle = world.scene.bgColor || "#161922";
    ctx.fillRect(0, 0, w, h);

    const cam = this.computeCamera(world, w, h, mode !== "edit" || Boolean(world.camera.targetId));
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    if (mode === "edit") {
      this._drawGrid(ctx, cam, w, h);
    }

    const is25d = Boolean(world.scene.mode25d);
    const drawList = world.entities
      .filter((e) => e.active)
      .slice()
      .sort((a, b) => {
        const az = a.transform.z ?? 0;
        const bz = b.transform.z ?? 0;
        if (az !== bz) return az - bz;
        if (is25d) {
          const ay = a.transform.y + (a.transform.h || 0);
          const by = b.transform.y + (b.transform.h || 0);
          return ay - by;
        }
        return 0;
      });

    for (const ent of drawList) {
      this._drawEntity(ctx, ent, is25d);
      if (ent.light) {
        this._drawLight(ctx, ent);
      }
      if (mode === "edit" && selectedId && ent.id === selectedId) {
        this._drawSelection(ctx, ent);
      }
    }

    ctx.restore();
  }

  _drawGrid(ctx, cam, viewW, viewH) {
    const step = 32;
    const startX = Math.floor(cam.x / step) * step;
    const startY = Math.floor(cam.y / step) * step;
    const endX = cam.x + viewW / cam.zoom + step;
    const endY = cam.y + viewH / cam.zoom + step;

    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1 / cam.zoom;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += step) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawEntity(ctx, ent, is25d) {
    const t = ent.transform;
    const sp = ent.sprite || { kind: "rect", color: "#64748b" };
    const w = (t.w || 32) * (t.scaleX ?? 1);
    const h = (t.h || 32) * (t.scaleY ?? 1);

    if (sp.shadow || is25d) {
      ctx.save();
      ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
      ctx.beginPath();
      ctx.ellipse(t.x + w / 2, t.y + h - 2, Math.max(6, w * 0.42), Math.max(3, h * 0.14), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(t.x + w / 2, t.y + h / 2);
    if (t.rotation) {
      ctx.rotate((t.rotation * Math.PI) / 180);
    }
    if (sp.flipX) {
      ctx.scale(-1, 1);
    }

    const hw = w / 2;
    const hh = h / 2;

    if (sp.kind === "circle") {
      ctx.fillStyle = sp.color || "#4ade80";
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.abs(hw), Math.abs(hh), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (sp.kind === "emoji") {
      const size = Math.max(12, Math.min(Math.abs(w), Math.abs(h)) * 0.85);
      ctx.font = `${size}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(sp.text || "⭐", 0, 1);
    } else if ((sp.kind === "svg" || sp.kind === "image") && sp.src) {
      const cached = this._getImage(sp.src);
      if (cached && cached.loaded && !cached.error) {
        if (sp.frameW > 0 && sp.frameH > 0) {
          const cols = Math.max(1, Math.floor(cached.img.width / sp.frameW));
          const frame = Math.max(0, Number(sp.frame) || 0);
          const sx = (frame % cols) * sp.frameW;
          const sy = Math.floor(frame / cols) * sp.frameH;
          ctx.drawImage(cached.img, sx, sy, sp.frameW, sp.frameH, -hw, -hh, w, h);
        } else {
          ctx.drawImage(cached.img, -hw, -hh, w, h);
        }
      } else {
        ctx.fillStyle = sp.color || "#38bdf8";
        ctx.fillRect(-hw, -hh, w, h);
      }
    } else {
      ctx.fillStyle = sp.color || "#4ade80";
      ctx.fillRect(-hw, -hh, w, h);
    }

    ctx.restore();
  }

  _drawLight(ctx, ent) {
    const t = ent.transform;
    const w = (t.w || 32) * (t.scaleX ?? 1);
    const h = (t.h || 32) * (t.scaleY ?? 1);
    const cx = t.x + w / 2;
    const cy = t.y + h / 2;
    const radius = Math.max(10, ent.light.radius || 120);
    const intensity = Math.max(0, Math.min(1, ent.light.intensity ?? 0.4));

    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
    grad.addColorStop(0, ent.light.color || "#fde047");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = intensity;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawSelection(ctx, ent) {
    const t = ent.transform;
    const w = (t.w || 32) * (t.scaleX ?? 1);
    const h = (t.h || 32) * (t.scaleY ?? 1);
    ctx.save();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(t.x - 2, t.y - 2, w + 4, h + 4);
    ctx.restore();
  }
}
