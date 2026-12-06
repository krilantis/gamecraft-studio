/**
 * Zero-dependency Multi-Mode Center Viewport Controller for GameCraft Studio:
 *  - game:    2D/2.5D interactive game engine canvas (native)
 *  - model3d: Interactive software-projected 3D STL / OBJ / GLB inspector with orbit, zoom, bounds (mm) & manifold edge check
 *  - sheet2d: 2D CAD / SVG / PNG / DXF / Print Sheet viewer with zoom, mm grid, and bleed guide
 *  - web:     Live sandboxed Web App preview (/workspace-preview/) with 360/720/100% responsive frames + live SQLite query bar
 *  - media:   Cutscene iframe & audio player
 *  - wasm:    Local WASM Craft App host iframe (/wasm-apps/<id>/)
 */

function parseAsciiStl(text) {
  const triangles = [];
  const lines = text.split(/\r?\n/);
  let verts = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("vertex ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        verts.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
        if (verts.length === 3) {
          triangles.push(verts);
          verts = [];
        }
      }
    }
  }
  return triangles;
}

function parseBinaryStl(buf) {
  if (buf.byteLength < 84) return [];
  const dv = new DataView(buf);
  const count = dv.getUint32(80, true);
  if (84 + count * 50 > buf.byteLength) return [];
  const triangles = [];
  let offset = 84;
  for (let i = 0; i < count; i++) {
    offset += 12; // skip normal
    const v0 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
    offset += 12;
    const v1 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
    offset += 12;
    const v2 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
    offset += 14; // 12 + 2 attr bytes
    triangles.push([v0, v1, v2]);
  }
  return triangles;
}

function parseObj(text) {
  const verts = [];
  const triangles = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      verts.push([Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0]);
    } else if (line.startsWith("f ")) {
      const idx = line
        .slice(2)
        .trim()
        .split(/\s+/)
        .map((tok) => {
          const rawIdx = parseInt(tok.split("/")[0], 10);
          return rawIdx < 0 ? verts.length + rawIdx : rawIdx - 1;
        })
        .filter((n) => Number.isInteger(n) && n >= 0 && n < verts.length);
      for (let i = 1; i + 1 < idx.length; i++) {
        triangles.push([verts[idx[0]], verts[idx[i]], verts[idx[i + 1]]]);
      }
    }
  }
  return triangles;
}

function parseGlbV2(buf) {
  if (!buf || buf.byteLength < 20) return [];
  const dv = new DataView(buf);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== 0x46546c67 || version !== 2) return [];
  let offset = 12;
  let gltf = null;
  let binSlice = null;
  while (offset + 8 <= buf.byteLength) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLen > buf.byteLength) break;
    if (chunkType === 0x4e4f534a && !gltf) {
      try {
        gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, offset, chunkLen)));
      } catch {
        return [];
      }
    } else if (chunkType === 0x004e4942 && !binSlice) {
      binSlice = new DataView(buf, offset, chunkLen);
    }
    offset += chunkLen;
  }
  if (!gltf || !Array.isArray(gltf.meshes) || !binSlice) return [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];

  const readPositions = (idx) => {
    const acc = accessors[idx];
    if (!acc || acc.type !== "VEC3" || acc.componentType !== 5126) return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const stride = bv.byteStride || 12;
    const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const count = Number(acc.count) || 0;
    if (count <= 0 || base + (count - 1) * stride + 12 > binSlice.byteLength) return null;
    const verts = [];
    for (let i = 0; i < count; i++) {
      const o = base + i * stride;
      verts.push([binSlice.getFloat32(o, true), binSlice.getFloat32(o + 4, true), binSlice.getFloat32(o + 8, true)]);
    }
    return verts;
  };

  const readIndices = (idx) => {
    const acc = accessors[idx];
    if (!acc || acc.type !== "SCALAR") return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const elemSize = acc.componentType === 5121 ? 1 : acc.componentType === 5123 ? 2 : acc.componentType === 5125 ? 4 : 0;
    if (!elemSize) return null;
    const stride = bv.byteStride || elemSize;
    const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const count = Number(acc.count) || 0;
    if (count <= 0 || base + (count - 1) * stride + elemSize > binSlice.byteLength) return null;
    const out = [];
    for (let i = 0; i < count; i++) {
      const o = base + i * stride;
      if (elemSize === 1) out.push(binSlice.getUint8(o));
      else if (elemSize === 2) out.push(binSlice.getUint16(o, true));
      else out.push(binSlice.getUint32(o, true));
    }
    return out;
  };

  const triangles = [];
  for (const mesh of gltf.meshes) {
    for (const prim of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
      if ((prim.mode ?? 4) !== 4 || prim.attributes?.POSITION === undefined) continue;
      const verts = readPositions(prim.attributes.POSITION);
      if (!verts) continue;
      if (prim.indices !== undefined) {
        const idx = readIndices(prim.indices);
        if (!idx) continue;
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const a = verts[idx[i]], b = verts[idx[i + 1]], c = verts[idx[i + 2]];
          if (a && b && c) triangles.push([a, b, c]);
        }
      } else {
        for (let i = 0; i + 2 < verts.length; i += 3) {
          triangles.push([verts[i], verts[i + 1], verts[i + 2]]);
        }
      }
    }
  }
  return triangles;
}

function makeDemoBracketMesh() {
  // True single-shell watertight 40x24x16 mm extruded L-bracket (every edge shared by exactly 2 triangles)
  // 2D L-profile in XZ plane (CCW), extruded along Y from -12 to +12
  const profile = [
    [-20, -8], // 0
    [20, -8],  // 1
    [20, -2],  // 2
    [-12, -2], // 3
    [-12, 8],  // 4
    [-20, 8]   // 5
  ];
  const y0 = -12;
  const y1 = 12;
  const front = profile.map(([x, z]) => [x, y0, z]);
  const back = profile.map(([x, z]) => [x, y1, z]);
  const tris = [];

  // Ear-clipped triangulation of the 6-vertex L-polygon (4 triangles per cap)
  const capTris = [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 5]
  ];
  for (const [a, b, c] of capTris) {
    tris.push([front[a], front[b], front[c]]);
    tris.push([back[a], back[c], back[b]]);
  }
  // Side walls connecting front and back profiles
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tris.push([front[i], front[j], back[j]]);
    tris.push([front[i], back[j], back[i]]);
  }
  return tris;
}

function analyzeMesh(triangles) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const edgeCounts = new Map();
  const keyOf = (v) => `${Math.round(v[0] * 1000)},${Math.round(v[1] * 1000)},${Math.round(v[2] * 1000)}`;

  for (const [a, b, c] of triangles) {
    for (const v of [a, b, c]) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] > maxZ) maxZ = v[2];
    }
    const ks = [keyOf(a), keyOf(b), keyOf(c)];
    for (const [u, w] of [[ks[0], ks[1]], [ks[1], ks[2]], [ks[2], ks[0]]]) {
      const ek = u < w ? `${u}|${w}` : `${w}|${u}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
    }
  }
  if (!Number.isFinite(minX)) {
    return { triangles: 0, size: [0, 0, 0], center: [0, 0, 0], radius: 1, openEdges: 0, nonManifoldEdges: 0, watertight: false };
  }
  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdges += 1;
    else if (count > 2) nonManifoldEdges += 1;
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;
  return {
    triangles: triangles.length,
    size: [Math.round(sx * 100) / 100, Math.round(sy * 100) / 100, Math.round(sz * 100) / 100],
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    radius: Math.max(0.001, Math.hypot(sx, sy, sz) * 0.5),
    openEdges,
    nonManifoldEdges,
    watertight: triangles.length > 0 && openEdges === 0 && nonManifoldEdges === 0
  };
}

export class ViewportController {
  constructor({
    modeButtons,
    panels,
    canvas3d,
    stats3dEl,
    wireframeToggleEl,
    file3dInputEl,
    sheetImgEl,
    sheetCanvasEl,
    sheetMetaEl,
    sheetBleedToggleEl,
    sheetFileInputEl,
    webIframeEl,
    webOpenLinkEl = null,
    webSizeBtns,
    webReloadBtn,
    webSqlInputEl,
    webSqlRunBtn,
    webSqlOutEl,
    mediaSelectEl,
    mediaIframeEl,
    wasmSelectEl,
    wasmIframeEl,
    wasmEmptyEl,
    wasmOpenLinkEl,
    studioFetch = (u, o) => fetch(u, o),
    isAuthenticated = () => false,
    getPreviewBaseUrl = () => null,
    onModeChange = () => {}
  }) {
    this.modeButtons = modeButtons;
    this.panels = panels;
    this.canvas3d = canvas3d;
    this.stats3dEl = stats3dEl;
    this.wireframeToggleEl = wireframeToggleEl;
    this.sheetImgEl = sheetImgEl;
    this.sheetCanvasEl = sheetCanvasEl;
    this.sheetMetaEl = sheetMetaEl;
    this.sheetBleedToggleEl = sheetBleedToggleEl;
    this.webIframeEl = webIframeEl;
    this.webOpenLinkEl = webOpenLinkEl;
    this.webSqlInputEl = webSqlInputEl;
    this.webSqlOutEl = webSqlOutEl;
    this.mediaSelectEl = mediaSelectEl;
    this.mediaIframeEl = mediaIframeEl;
    this.wasmSelectEl = wasmSelectEl;
    this.wasmIframeEl = wasmIframeEl;
    this.wasmEmptyEl = wasmEmptyEl;
    this.wasmOpenLinkEl = wasmOpenLinkEl;
    this.studioFetch = studioFetch;
    this.isAuthenticated = isAuthenticated;
    this.getPreviewBaseUrl = getPreviewBaseUrl;
    this.onModeChange = onModeChange;

    this.mode = "game";
    this.meshName = "Demo Calibration Bracket (40×24×16 mm)";
    this.triangles = makeDemoBracketMesh();
    this.meshStats = analyzeMesh(this.triangles);
    this.rotX = -0.55;
    this.rotY = 0.65;
    this.zoom3d = 1.0;
    this.wireframe = false;
    this.sheetZoom = 1.0;
    this.sheetBleed = true;
    this.sheetSrc = "";

    this.#bindModeButtons();
    this.#bind3dViewer(file3dInputEl);
    this.#bindSheetViewer(sheetFileInputEl);
    this.#bindWebViewer(webSizeBtns, webReloadBtn, webSqlRunBtn);
    this.#bindMediaViewer();
    this.#bindWasmViewer();
    this.render3d();
  }

  resolveWebPreviewUrl(rel = "") {
    const base = this.getPreviewBaseUrl?.();
    const clean = String(rel || "").replace(/^\/+/, "");
    if (base) {
      return `${base}/web/${clean}`;
    }
    return `/workspace-preview/${clean}`;
  }

  resolveCutsceneUrl(id, fallbackUrl = "") {
    const base = this.getPreviewBaseUrl?.();
    if (base && id) return `${base}/cutscene/${encodeURIComponent(id)}`;
    return fallbackUrl;
  }

  resolveWasmUrl(appId, fallbackUrl = "") {
    const base = this.getPreviewBaseUrl?.();
    if (base && appId) return `${base}/wasm/${encodeURIComponent(appId)}/`;
    return fallbackUrl;
  }

  #bindModeButtons() {
    for (const btn of this.modeButtons) {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-vp-mode");
        this.setMode(mode, { emit: true });
      });
    }
  }

  setMode(mode, { target = null, emit = false } = {}) {
    if (!this.panels[mode]) return;
    this.mode = mode;
    for (const btn of this.modeButtons) {
      btn.classList.toggle("active", btn.getAttribute("data-vp-mode") === mode);
    }
    for (const [k, el] of Object.entries(this.panels)) {
      if (el) el.classList.toggle("hidden", k !== mode);
    }
    if (mode === "model3d") {
      this.render3d();
    } else if (mode === "sheet2d") {
      this.renderSheetOverlay();
    } else if (mode === "web" && this.webIframeEl) {
      const baseWeb = this.resolveWebPreviewUrl("");
      if (this.webOpenLinkEl) this.webOpenLinkEl.href = baseWeb;
      if (this.isAuthenticated?.()) {
        const nextUrl = target?.url && !target.url.startsWith("/workspace-preview")
          ? target.url
          : baseWeb;
        if (!this.webIframeEl.src || this.webIframeEl.getAttribute("data-loaded") !== "1" || target?.url) {
          this.webIframeEl.src = `${nextUrl}${nextUrl.includes("?") ? "&" : "?"}_t=${Date.now()}`;
          this.webIframeEl.setAttribute("data-loaded", "1");
        }
      }
    } else if (mode === "media" && target?.url && this.mediaIframeEl) {
      this.mediaIframeEl.src = target.url;
    } else if (mode === "wasm" && target?.wasmAppId && this.wasmSelectEl) {
      this.wasmSelectEl.value = target.wasmAppId;
      this.loadSelectedWasm();
    }
    if (emit) {
      this.onModeChange(mode, target);
    }
  }

  #bind3dViewer(fileInput) {
    if (this.wireframeToggleEl) {
      this.wireframeToggleEl.addEventListener("change", () => {
        this.wireframe = Boolean(this.wireframeToggleEl.checked);
        this.render3d();
      });
    }
    if (this.canvas3d) {
      let dragging = false;
      let lx = 0;
      let ly = 0;
      this.canvas3d.addEventListener("pointerdown", (e) => {
        dragging = true;
        lx = e.clientX;
        ly = e.clientY;
        this.canvas3d.setPointerCapture?.(e.pointerId);
      });
      this.canvas3d.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        this.rotY += (e.clientX - lx) * 0.01;
        this.rotX += (e.clientY - ly) * 0.01;
        lx = e.clientX;
        ly = e.clientY;
        this.render3d();
      });
      const stop = () => { dragging = false; };
      this.canvas3d.addEventListener("pointerup", stop);
      this.canvas3d.addEventListener("pointercancel", stop);
      this.canvas3d.addEventListener("wheel", (e) => {
        e.preventDefault();
        this.zoom3d = Math.max(0.3, Math.min(4, this.zoom3d * (e.deltaY > 0 ? 0.9 : 1.1)));
        this.render3d();
      }, { passive: false });
    }
    if (fileInput) {
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const lower = file.name.toLowerCase();
        const buf = await file.arrayBuffer();
        let tris = [];
        if (lower.endsWith(".obj")) {
          tris = parseObj(new TextDecoder().decode(buf));
        } else if (lower.endsWith(".stl")) {
          const head = new TextDecoder().decode(buf.slice(0, 80)).trim();
          tris = head.startsWith("solid") ? parseAsciiStl(new TextDecoder().decode(buf)) : parseBinaryStl(buf);
          if (tris.length === 0) tris = parseBinaryStl(buf);
        } else if (lower.endsWith(".glb")) {
          tris = parseGlbV2(buf);
          if (tris.length === 0) {
            this.meshName = `${file.name} (GLB binary, ${Math.round(buf.byteLength / 1024)} KB — no triangle primitives found)`;
            this.render3d();
            fileInput.value = "";
            return;
          }
        }
        if (tris.length > 0) {
          this.meshName = file.name;
          this.triangles = tris.slice(0, 12000);
          this.meshStats = analyzeMesh(tris);
          this.render3d();
        }
        fileInput.value = "";
      });
    }
  }

  render3d() {
    if (!this.canvas3d) return;
    const rect = this.canvas3d.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width || 640));
    const h = Math.max(220, Math.floor(rect.height || 380));
    if (this.canvas3d.width !== w || this.canvas3d.height !== h) {
      this.canvas3d.width = w;
      this.canvas3d.height = h;
    }
    const ctx = this.canvas3d.getContext("2d");
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, w, h);

    // Subtle CAD grid
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y < h; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    const stats = this.meshStats;
    const cx = stats.center[0], cy = stats.center[1], cz = stats.center[2];
    const scale = (Math.min(w, h) * 0.36 * this.zoom3d) / Math.max(0.001, stats.radius);
    const cosY = Math.cos(this.rotY), sinY = Math.sin(this.rotY);
    const cosX = Math.cos(this.rotX), sinX = Math.sin(this.rotX);

    const project = (v) => {
      const dx = v[0] - cx, dy = v[1] - cy, dz = v[2] - cz;
      const x1 = dx * cosY - dz * sinY;
      const z1 = dx * sinY + dz * cosY;
      const y2 = dy * cosX - z1 * sinX;
      const z2 = dy * sinX + z1 * cosX;
      const persp = 1 / (1 - z2 / (stats.radius * 5.5));
      return [w / 2 + x1 * scale * persp, h / 2 - y2 * scale * persp, z2, x1, y2];
    };

    const drawList = [];
    for (const tri of this.triangles) {
      const p0 = project(tri[0]);
      const p1 = project(tri[1]);
      const p2 = project(tri[2]);
      const ux = p1[3] - p0[3], uy = p1[4] - p0[4], uz = p1[2] - p0[2];
      const vx = p2[3] - p0[3], vy = p2[4] - p0[4], vz = p2[2] - p0[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      const shade = Math.max(0.22, Math.min(1, ((nx * 0.35 + ny * 0.45 + nz * 0.82) / len) * 0.5 + 0.55));
      drawList.push({ p0, p1, p2, depth: (p0[2] + p1[2] + p2[2]) / 3, shade });
    }
    drawList.sort((a, b) => a.depth - b.depth);

    for (const f of drawList) {
      ctx.beginPath();
      ctx.moveTo(f.p0[0], f.p0[1]);
      ctx.lineTo(f.p1[0], f.p1[1]);
      ctx.lineTo(f.p2[0], f.p2[1]);
      ctx.closePath();
      if (!this.wireframe) {
        const r = Math.round(56 * f.shade);
        const g = Math.round(189 * f.shade);
        const b = Math.round(248 * f.shade);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fill();
      }
      ctx.strokeStyle = this.wireframe ? "#38bdf8" : "rgba(15,23,42,0.45)";
      ctx.lineWidth = this.wireframe ? 1 : 0.7;
      ctx.stroke();
    }

    if (this.stats3dEl) {
      const [sx, sy, sz] = stats.size;
      const wt = stats.watertight ? "Watertight" : `Open:${stats.openEdges} NonManifold:${stats.nonManifoldEdges}`;
      this.stats3dEl.textContent = `${this.meshName} · ${stats.triangles} tris · ${sx}×${sy}×${sz} mm · ${wt}`;
    }
  }

  #bindSheetViewer(fileInput) {
    if (this.sheetBleedToggleEl) {
      this.sheetBleedToggleEl.addEventListener("change", () => {
        this.sheetBleed = Boolean(this.sheetBleedToggleEl.checked);
        this.renderSheetOverlay();
      });
    }
    if (fileInput) {
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          this.setSheetSource(String(reader.result || ""), file.name);
        };
        reader.readAsDataURL(file);
        fileInput.value = "";
      });
    }
  }

  setSheetSource(src, label = "Sheet Preview") {
    this.sheetSrc = src;
    if (this.sheetImgEl) {
      this.sheetImgEl.src = src;
      this.sheetImgEl.classList.toggle("hidden", !src);
    }
    if (this.sheetMetaEl) {
      this.sheetMetaEl.textContent = label;
    }
    this.renderSheetOverlay();
  }

  renderSheetOverlay() {
    if (!this.sheetCanvasEl) return;
    const rect = this.sheetCanvasEl.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width || 640));
    const h = Math.max(220, Math.floor(rect.height || 380));
    this.sheetCanvasEl.width = w;
    this.sheetCanvasEl.height = h;
    const ctx = this.sheetCanvasEl.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    // Millimeter grid + bleed / safe-zone guides
    ctx.strokeStyle = "rgba(148,163,184,0.16)";
    ctx.lineWidth = 1;
    for (let x = 24; x < w; x += 24) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 24; y < h; y += 24) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    if (this.sheetBleed) {
      const m = 28;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#f43f5e";
      ctx.strokeRect(m, m, w - m * 2, h - m * 2);
      ctx.strokeStyle = "#22c55e";
      ctx.strokeRect(m + 14, m + 14, w - (m + 14) * 2, h - (m + 14) * 2);
      ctx.setLineDash([]);
      ctx.fillStyle = "#fda4af";
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillText("BLEED / CUT LINE", m + 6, m - 6);
      ctx.fillStyle = "#86efac";
      ctx.fillText("SAFE PRINT ZONE", m + 20, m + 28);
    }
  }

  #bindWebViewer(sizeBtns, reloadBtn, sqlRunBtn) {
    for (const btn of sizeBtns) {
      btn.addEventListener("click", () => {
        const width = btn.getAttribute("data-web-width") || "100%";
        for (const b of sizeBtns) b.classList.toggle("active", b === btn);
        if (this.webIframeEl) {
          this.webIframeEl.style.width = width;
        }
      });
    }
    if (reloadBtn) {
      reloadBtn.addEventListener("click", () => {
        if (this.webIframeEl) {
          const url = this.resolveWebPreviewUrl("");
          if (this.webOpenLinkEl) this.webOpenLinkEl.href = url;
          this.webIframeEl.src = `${url}${url.includes("?") ? "&" : "?"}_t=${Date.now()}`;
        }
      });
    }
    if (sqlRunBtn) {
      sqlRunBtn.addEventListener("click", async () => {
        const sql = this.webSqlInputEl?.value.trim() || "";
        if (!sql) return;
        if (!this.isAuthenticated?.()) {
          if (this.webSqlOutEl) this.webSqlOutEl.textContent = "Sign in via Sync (API Token) first to execute SQL.";
          return;
        }
        try {
          const res = await this.studioFetch("/api/agent/actions/db_query", {
            method: "POST",
            body: JSON.stringify({ sql })
          });
          const data = await res.json();
          if (this.webSqlOutEl) {
            this.webSqlOutEl.textContent = data.ok
              ? JSON.stringify({ tables: data.result.tables, rowCount: data.result.rowCount, rows: data.result.rows }, null, 2)
              : `Error: ${data.error || res.status}`;
          }
        } catch (err) {
          if (this.webSqlOutEl) this.webSqlOutEl.textContent = `Error: ${err.message}`;
        }
      });
    }
  }

  #bindMediaViewer() {
    if (this.mediaSelectEl) {
      this.mediaSelectEl.addEventListener("change", () => {
        const url = this.mediaSelectEl.value;
        if (this.mediaIframeEl && url) {
          this.mediaIframeEl.src = url;
        }
      });
    }
  }

  updateMediaList(cutscenes = []) {
    if (!this.mediaSelectEl) return;
    const prev = this.mediaSelectEl.value;
    this.mediaSelectEl.textContent = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = cutscenes.length ? "Select built cutscene..." : "No cutscenes built yet";
    this.mediaSelectEl.appendChild(def);
    for (const c of cutscenes) {
      const opt = document.createElement("option");
      opt.value = this.resolveCutsceneUrl(c.id, c.previewUrl);
      opt.textContent = `▶ ${c.id}`;
      this.mediaSelectEl.appendChild(opt);
    }
    if (prev) this.mediaSelectEl.value = prev;
  }

  #bindWasmViewer() {
    if (this.wasmSelectEl) {
      this.wasmSelectEl.addEventListener("change", () => this.loadSelectedWasm());
    }
  }

  updateWasmList(wasmApps = []) {
    if (!this.wasmSelectEl) return;
    const prev = this.wasmSelectEl.value;
    this.wasmSelectEl.textContent = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = wasmApps.length ? "Select installed WASM Craft app..." : "No WASM apps installed yet (use Fabricators → Install)";
    this.wasmSelectEl.appendChild(def);
    for (const app of wasmApps) {
      const opt = document.createElement("option");
      opt.value = app.id;
      opt.dataset.url = this.resolveWasmUrl(app.id, app.wasmUrl);
      opt.textContent = `${app.name} (${app.id})`;
      this.wasmSelectEl.appendChild(opt);
    }
    if (prev && wasmApps.some((a) => a.id === prev)) {
      this.wasmSelectEl.value = prev;
    } else if (wasmApps.length > 0) {
      this.wasmSelectEl.value = wasmApps[0].id;
    }
    this.loadSelectedWasm();
  }

  loadSelectedWasm() {
    if (!this.wasmSelectEl || !this.wasmIframeEl) return;
    const opt = this.wasmSelectEl.selectedOptions?.[0];
    const url = opt?.dataset?.url || "";
    const hasApp = Boolean(url);
    this.wasmIframeEl.classList.toggle("hidden", !hasApp);
    if (this.wasmEmptyEl) this.wasmEmptyEl.classList.toggle("hidden", hasApp);
    if (this.wasmOpenLinkEl) {
      this.wasmOpenLinkEl.classList.toggle("hidden", !hasApp);
      if (hasApp) this.wasmOpenLinkEl.href = url;
    }
    if (hasApp && this.wasmIframeEl.getAttribute("data-src") !== url) {
      this.wasmIframeEl.setAttribute("data-src", url);
      this.wasmIframeEl.src = url;
    }
  }
}
