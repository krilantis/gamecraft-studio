/**
 * Modular Dockable & Floating Window Manager for GameCraft Studio.
 * Supports mouse & touch dragging, corner resizing, dock-zone anchoring,
 * custom user-created boxes, and localStorage persistence.
 */

const STORAGE_KEY = "gamecraft_workspace_v2";
const PRESETS_KEY = "gamecraft_workspace_presets_v1";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class WindowManager {
  constructor({
    workspaceEl,
    dockEls,
    splitterEls,
    floatingLayerEl,
    dropZonesEl,
    windowsMenuEl,
    onLayoutChange = () => {}
  }) {
    this.workspaceEl = workspaceEl;
    this.dockEls = dockEls;
    this.splitterEls = splitterEls;
    this.floatingLayerEl = floatingLayerEl;
    this.dropZonesEl = dropZonesEl;
    this.windowsMenuEl = windowsMenuEl;
    this.onLayoutChange = onLayoutChange;

    this.windows = new Map();
    this.zCounter = 30;
    this.dockSizes = { left: 268, right: 296, bottom: 210, top: 160 };
    this.customCount = 0;

    this.#initSplitters();
  }

  isCompactScreen() {
    return window.innerWidth < 1024;
  }

  registerWindow({
    id,
    title,
    contentEl,
    defaultAnchor = "float",
    defaultVisible = true,
    defaultRect = null,
    isCustom = false,
    customKind = "notes",
    customData = null
  }) {
    const winEl = document.createElement("div");
    winEl.className = "gc-window";
    winEl.dataset.winId = id;

    const header = document.createElement("div");
    header.className = "gc-win-header";

    const titleSpan = document.createElement("span");
    titleSpan.className = "gc-win-title";
    titleSpan.textContent = title;

    const actions = document.createElement("div");
    actions.className = "gc-win-actions";

    const anchorSelect = document.createElement("select");
    anchorSelect.className = "gc-win-anchor-select";
    anchorSelect.title = "Anchor position";
    anchorSelect.setAttribute("aria-label", `Anchor ${title}`);
    for (const [val, label] of [
      ["float", "Float"],
      ["left", "Dock Left"],
      ["right", "Dock Right"],
      ["bottom", "Dock Bottom"],
      ["top", "Dock Top"]
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      anchorSelect.appendChild(opt);
    }

    const btnMin = document.createElement("button");
    btnMin.type = "button";
    btnMin.className = "gc-win-btn";
    btnMin.title = "Minimize / Expand";
    btnMin.textContent = "–";

    const btnClose = document.createElement("button");
    btnClose.type = "button";
    btnClose.className = "gc-win-btn";
    btnClose.title = "Close window";
    btnClose.textContent = "×";

    actions.append(anchorSelect, btnMin, btnClose);
    header.append(titleSpan, actions);

    const body = document.createElement("div");
    body.className = "gc-win-body";
    if (contentEl) {
      body.appendChild(contentEl);
    }

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "gc-win-resize";
    resizeHandle.title = "Resize window";
    resizeHandle.setAttribute("aria-label", `Resize ${title}`);

    winEl.append(header, body, resizeHandle);

    const wsRect = this.workspaceEl.getBoundingClientRect();
    const fallbackW = Math.min(340, Math.max(250, Math.round((wsRect.width || 360) * 0.88)));
    const fallbackH = Math.min(320, Math.max(200, Math.round((wsRect.height || 500) * 0.52)));
    const rect = defaultRect || {
      x: Math.max(8, Math.round(((wsRect.width || 360) - fallbackW) / 2)),
      y: Math.max(8, Math.round(((wsRect.height || 500) - fallbackH) / 2)),
      w: fallbackW,
      h: fallbackH
    };

    const rec = {
      id,
      title,
      winEl,
      header,
      body,
      anchorSelect,
      btnMin,
      anchor: defaultAnchor,
      visible: defaultVisible,
      minimized: false,
      rect,
      isCustom,
      customKind,
      customData
    };
    this.windows.set(id, rec);

    // Events
    anchorSelect.addEventListener("change", () => {
      this.setAnchor(id, anchorSelect.value);
    });
    btnMin.addEventListener("click", (e) => {
      e.stopPropagation();
      rec.minimized = !rec.minimized;
      this.#syncWindow(rec);
      this.saveLayout();
    });
    btnClose.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setVisible(id, false);
    });
    winEl.addEventListener("pointerdown", () => {
      if (rec.anchor === "float") {
        this.bringToFront(id);
      }
    });

    this.#attachDrag(rec);
    this.#attachResize(rec, resizeHandle);
    this.#syncWindow(rec);
    this.#syncDockVisibility();
    return rec;
  }

  bringToFront(id) {
    const rec = this.windows.get(id);
    if (!rec) return;
    this.zCounter += 1;
    rec.winEl.style.zIndex = String(this.zCounter);
  }

  setVisible(id, visible) {
    const rec = this.windows.get(id);
    if (!rec) return;
    rec.visible = Boolean(visible);
    if (rec.visible && rec.anchor === "float") {
      this.bringToFront(id);
      this.#clampFloatingRect(rec);
    }
    this.#syncWindow(rec);
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.saveLayout();
    this.onLayoutChange();
  }

  toggleWindow(id) {
    const rec = this.windows.get(id);
    if (!rec) return;
    this.setVisible(id, !rec.visible);
  }

  setAnchor(id, anchor) {
    const rec = this.windows.get(id);
    if (!rec) return;
    const valid = ["float", "left", "right", "bottom", "top"];
    rec.anchor = valid.includes(anchor) ? anchor : "float";
    rec.visible = true;
    if (rec.anchor === "float") {
      this.#clampFloatingRect(rec);
      this.bringToFront(id);
    }
    this.#syncWindow(rec);
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.saveLayout();
    this.onLayoutChange();
  }

  removeCustomWindow(id) {
    const rec = this.windows.get(id);
    if (!rec || !rec.isCustom) return;
    rec.winEl.remove();
    this.windows.delete(id);
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.saveLayout();
    this.onLayoutChange();
  }

  resetLayout() {
    localStorage.removeItem(STORAGE_KEY);
    const compact = this.isCompactScreen();
    const defaults = {
      scene: { anchor: compact ? "float" : "left", visible: !compact },
      assets: { anchor: compact ? "float" : "left", visible: !compact },
      inspector: { anchor: compact ? "float" : "right", visible: !compact },
      code: { anchor: compact ? "float" : "right", visible: !compact },
      brain: { anchor: compact ? "float" : "right", visible: false },
      fabricators: { anchor: compact ? "float" : "bottom", visible: false },
      workflow: { anchor: compact ? "float" : "left", visible: false },
      qa: { anchor: compact ? "float" : "bottom", visible: false }
    };
    this.dockSizes = { left: 268, right: 296, bottom: 210, top: 160 };
    for (const [id, rec] of this.windows.entries()) {
      rec.minimized = false;
      if (defaults[id]) {
        rec.anchor = defaults[id].anchor;
        rec.visible = defaults[id].visible;
      } else if (rec.isCustom) {
        rec.anchor = "float";
        rec.visible = true;
      }
      this.#syncWindow(rec);
    }
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.saveLayout();
    this.onLayoutChange();
  }

  applyWorkspaceWindows(visibleIds = []) {
    const compact = this.isCompactScreen();
    const wanted = new Set(visibleIds);
    const anchorByWin = {
      scene: "left",
      assets: "left",
      workflow: "left",
      inspector: "right",
      code: "right",
      brain: "right",
      fabricators: "bottom",
      qa: "bottom"
    };
    for (const [id, rec] of this.windows.entries()) {
      if (rec.isCustom) continue;
      rec.minimized = false;
      rec.anchor = compact ? "float" : (anchorByWin[id] || "right");
      rec.visible = compact ? false : wanted.has(id);
      this.#syncWindow(rec);
    }
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.saveLayout();
    this.onLayoutChange();
  }

  #serializeLayout() {
    const payload = {
      dockSizes: { ...this.dockSizes },
      windows: {}
    };
    for (const [id, rec] of this.windows.entries()) {
      payload.windows[id] = {
        title: rec.title,
        anchor: rec.anchor,
        visible: rec.visible,
        minimized: rec.minimized,
        rect: { ...rec.rect },
        isCustom: rec.isCustom,
        customKind: rec.customKind,
        customData: rec.isCustom ? this.#readCustomData(rec) : null
      };
    }
    return payload;
  }

  #applyLayoutPayload(parsed, createCustomBoxFn) {
    if (!parsed || typeof parsed !== "object") return false;
    const boxCreator = createCustomBoxFn || this._createCustomBoxFn;
    if (boxCreator) this._createCustomBoxFn = boxCreator;

    if (parsed.dockSizes && typeof parsed.dockSizes === "object") {
      this.dockSizes = {
        left: clamp(Number(parsed.dockSizes.left) || 268, 180, 520),
        right: clamp(Number(parsed.dockSizes.right) || 296, 180, 520),
        bottom: clamp(Number(parsed.dockSizes.bottom) || 210, 120, 480),
        top: clamp(Number(parsed.dockSizes.top) || 160, 100, 360)
      };
    }
    const winMap = parsed.windows || {};

    // Remove any existing custom windows not present in the target layout
    for (const [id, rec] of [...this.windows.entries()]) {
      if (rec.isCustom && !winMap[id]) {
        rec.winEl.remove();
        this.windows.delete(id);
      }
    }

    for (const [id, saved] of Object.entries(winMap)) {
      if (!saved || typeof saved !== "object") continue;
      let rec = this.windows.get(id);
      if (!rec && saved.isCustom && typeof boxCreator === "function") {
        rec = boxCreator({
          id,
          title: saved.title || "Custom Box",
          kind: saved.customKind || "notes",
          data: saved.customData || null,
          anchor: saved.anchor || "float",
          visible: saved.visible !== false,
          rect: saved.rect || null
        });
      }
      if (rec) {
        rec.anchor = ["float", "left", "right", "bottom", "top"].includes(saved.anchor)
          ? saved.anchor
          : "float";
        rec.visible = Boolean(saved.visible);
        rec.minimized = Boolean(saved.minimized);
        if (saved.rect && typeof saved.rect === "object") {
          rec.rect = {
            x: Number(saved.rect.x) || 12,
            y: Number(saved.rect.y) || 12,
            w: clamp(Number(saved.rect.w) || 300, 200, 900),
            h: clamp(Number(saved.rect.h) || 260, 120, 800)
          };
        }
        if (rec.isCustom && saved.customData && typeof saved.customData.text === "string") {
          const ta = rec.body.querySelector("textarea");
          if (ta) ta.value = saved.customData.text;
          rec.customData = saved.customData;
        }
        this.#syncWindow(rec);
      }
    }
    this.#syncDockVisibility();
    this.renderWindowsMenu();
    this.onLayoutChange();
    return true;
  }

  saveLayout() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#serializeLayout()));
    } catch {
      // ignore storage quota errors
    }
  }

  loadSavedLayout(createCustomBoxFn) {
    if (createCustomBoxFn) this._createCustomBoxFn = createCustomBoxFn;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return this.#applyLayoutPayload(parsed, createCustomBoxFn);
    } catch {
      return false;
    }
  }

  getPresets() {
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      if (!raw) return [];
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  #writePresets(list) {
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota errors
    }
  }

  savePreset(name) {
    const clean = String(name || "").trim();
    if (!clean) return false;
    const presets = this.getPresets();
    const layout = this.#serializeLayout();
    const idx = presets.findIndex((p) => p.name.toLowerCase() === clean.toLowerCase());
    const entry = { name: clean, updatedAt: Date.now(), layout };
    if (idx >= 0) {
      presets[idx] = entry;
    } else {
      presets.push(entry);
    }
    this.#writePresets(presets);
    this.renderWindowsMenu();
    return true;
  }

  loadPreset(name, createCustomBoxFn) {
    const presets = this.getPresets();
    const match = presets.find((p) => p.name === name);
    if (!match) return false;
    const ok = this.#applyLayoutPayload(match.layout, createCustomBoxFn);
    if (ok) this.saveLayout();
    return ok;
  }

  deletePreset(name) {
    const presets = this.getPresets().filter((p) => p.name !== name);
    this.#writePresets(presets);
    this.renderWindowsMenu();
  }

  #readCustomData(rec) {
    const ta = rec.body.querySelector("textarea");
    return ta ? { text: ta.value } : rec.customData;
  }

  #clampFloatingRect(rec) {
    const ws = this.workspaceEl.getBoundingClientRect();
    const maxW = Math.max(220, (ws.width || 360) - 16);
    const maxH = Math.max(150, (ws.height || 500) - 16);
    rec.rect.w = clamp(rec.rect.w, 200, maxW);
    rec.rect.h = clamp(rec.rect.h, 120, maxH);
    rec.rect.x = clamp(rec.rect.x, 4, Math.max(4, (ws.width || 360) - rec.rect.w - 4));
    rec.rect.y = clamp(rec.rect.y, 4, Math.max(4, (ws.height || 500) - 48));
  }

  #syncWindow(rec) {
    rec.anchorSelect.value = rec.anchor;
    rec.winEl.classList.toggle("hidden", !rec.visible);
    rec.winEl.classList.toggle("minimized", rec.minimized);
    rec.btnMin.textContent = rec.minimized ? "+" : "–";

    const isFloat = rec.anchor === "float";
    rec.winEl.classList.toggle("floating", isFloat);
    rec.winEl.classList.toggle("docked", !isFloat);

    if (isFloat) {
      if (rec.winEl.parentElement !== this.floatingLayerEl) {
        this.floatingLayerEl.appendChild(rec.winEl);
      }
      this.#clampFloatingRect(rec);
      rec.winEl.style.left = `${rec.rect.x}px`;
      rec.winEl.style.top = `${rec.rect.y}px`;
      rec.winEl.style.width = `${rec.rect.w}px`;
      rec.winEl.style.height = rec.minimized ? "auto" : `${rec.rect.h}px`;
    } else {
      const targetDock = this.dockEls[rec.anchor] || this.dockEls.left;
      if (rec.winEl.parentElement !== targetDock) {
        targetDock.appendChild(rec.winEl);
      }
      rec.winEl.style.left = "";
      rec.winEl.style.top = "";
      rec.winEl.style.width = "";
      rec.winEl.style.height = "";
      rec.winEl.style.zIndex = "";
    }
  }

  #syncDockVisibility() {
    for (const side of ["left", "right", "bottom", "top"]) {
      const dockEl = this.dockEls[side];
      if (!dockEl) continue;
      let hasVisible = false;
      for (const rec of this.windows.values()) {
        if (rec.visible && rec.anchor === side) {
          hasVisible = true;
          break;
        }
      }
      dockEl.classList.toggle("hidden", !hasVisible);
      if (hasVisible) {
        if (side === "left" || side === "right") {
          const maxSide = Math.max(180, Math.round((this.workspaceEl.clientWidth || 800) * 0.45));
          dockEl.style.width = `${clamp(this.dockSizes[side], 180, maxSide)}px`;
        } else {
          const maxVert = Math.max(120, Math.round((this.workspaceEl.clientHeight || 600) * 0.5));
          dockEl.style.height = `${clamp(this.dockSizes[side], 110, maxVert)}px`;
        }
      }
      const splitter = this.splitterEls[side];
      if (splitter) {
        splitter.classList.toggle("hidden", !hasVisible);
      }
    }
  }

  #attachDrag(rec) {
    let dragging = null;

    const findHoverZone = (clientX, clientY) => {
      const zones = this.dropZonesEl.querySelectorAll(".dock-drop-zone");
      let matched = null;
      for (const z of zones) {
        const r = z.getBoundingClientRect();
        const hit = clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
        z.classList.toggle("active", hit);
        if (hit) matched = z.dataset.zone;
      }
      return matched;
    };

    rec.header.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, select, input")) return;
      e.preventDefault();
      const ws = this.workspaceEl.getBoundingClientRect();
      const winRect = rec.winEl.getBoundingClientRect();
      if (rec.anchor !== "float") {
        // Undock into floating immediately at pointer
        rec.rect.w = clamp(winRect.width, 220, Math.max(240, ws.width - 16));
        rec.rect.h = clamp(winRect.height, 160, Math.max(180, ws.height - 16));
        rec.rect.x = clamp(e.clientX - ws.left - Math.round(rec.rect.w / 2), 4, ws.width - rec.rect.w - 4);
        rec.rect.y = clamp(e.clientY - ws.top - 18, 4, ws.height - 48);
        rec.anchor = "float";
        this.#syncWindow(rec);
        this.#syncDockVisibility();
        this.onLayoutChange();
      }
      this.bringToFront(rec.id);
      dragging = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origX: rec.rect.x,
        origY: rec.rect.y
      };
      rec.header.setPointerCapture(e.pointerId);
      this.dropZonesEl.classList.remove("hidden");
    });

    rec.header.addEventListener("pointermove", (e) => {
      if (!dragging || e.pointerId !== dragging.pointerId) return;
      const ws = this.workspaceEl.getBoundingClientRect();
      rec.rect.x = clamp(dragging.origX + (e.clientX - dragging.startX), 4, Math.max(4, ws.width - rec.rect.w - 4));
      rec.rect.y = clamp(dragging.origY + (e.clientY - dragging.startY), 4, Math.max(4, ws.height - 44));
      rec.winEl.style.left = `${rec.rect.x}px`;
      rec.winEl.style.top = `${rec.rect.y}px`;
      findHoverZone(e.clientX, e.clientY);
    });

    const endDrag = (e) => {
      if (!dragging || e.pointerId !== dragging.pointerId) return;
      const zone = findHoverZone(e.clientX, e.clientY);
      this.dropZonesEl.classList.add("hidden");
      dragging = null;
      if (zone) {
        this.setAnchor(rec.id, zone);
      } else {
        this.renderWindowsMenu();
        this.saveLayout();
      }
    };

    rec.header.addEventListener("pointerup", endDrag);
    rec.header.addEventListener("pointercancel", endDrag);
  }

  #attachResize(rec, handleEl) {
    let resizing = null;
    handleEl.addEventListener("pointerdown", (e) => {
      if (rec.anchor !== "float") return;
      e.preventDefault();
      e.stopPropagation();
      this.bringToFront(rec.id);
      resizing = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origW: rec.rect.w,
        origH: rec.rect.h
      };
      handleEl.setPointerCapture(e.pointerId);
    });

    handleEl.addEventListener("pointermove", (e) => {
      if (!resizing || e.pointerId !== resizing.pointerId) return;
      const ws = this.workspaceEl.getBoundingClientRect();
      const maxW = Math.max(220, ws.width - rec.rect.x - 4);
      const maxH = Math.max(140, ws.height - rec.rect.y - 4);
      rec.rect.w = clamp(resizing.origW + (e.clientX - resizing.startX), 200, maxW);
      rec.rect.h = clamp(resizing.origH + (e.clientY - resizing.startY), 120, maxH);
      rec.winEl.style.width = `${rec.rect.w}px`;
      rec.winEl.style.height = `${rec.rect.h}px`;
    });

    const endResize = (e) => {
      if (!resizing || e.pointerId !== resizing.pointerId) return;
      resizing = null;
      this.saveLayout();
    };
    handleEl.addEventListener("pointerup", endResize);
    handleEl.addEventListener("pointercancel", endResize);
  }

  #initSplitters() {
    for (const [side, splitter] of Object.entries(this.splitterEls)) {
      if (!splitter) continue;
      let drag = null;
      splitter.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        drag = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origSize: this.dockSizes[side]
        };
        splitter.setPointerCapture(e.pointerId);
      });
      splitter.addEventListener("pointermove", (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (side === "left") this.dockSizes.left = clamp(drag.origSize + dx, 180, 520);
        else if (side === "right") this.dockSizes.right = clamp(drag.origSize - dx, 180, 520);
        else if (side === "bottom") this.dockSizes.bottom = clamp(drag.origSize - dy, 110, 480);
        else if (side === "top") this.dockSizes.top = clamp(drag.origSize + dy, 100, 360);
        this.#syncDockVisibility();
        this.onLayoutChange();
      });
      const endSplit = (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        drag = null;
        this.saveLayout();
      };
      splitter.addEventListener("pointerup", endSplit);
      splitter.addEventListener("pointercancel", endSplit);
    }
  }

  renderWindowsMenu(onCreateCustomBox) {
    if (!this.windowsMenuEl) return;
    if (onCreateCustomBox) this._onCreateCustomBox = onCreateCustomBox;
    const listEl = this.windowsMenuEl.querySelector("#windows-menu-list");
    if (!listEl) return;
    listEl.textContent = "";

    for (const rec of this.windows.values()) {
      const row = document.createElement("div");
      row.className = "win-menu-row";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = `btn btn-xs ${rec.visible ? "btn-primary" : ""}`;
      toggleBtn.textContent = rec.visible ? "✓" : " ";
      toggleBtn.title = rec.visible ? "Hide window" : "Show window";
      toggleBtn.addEventListener("click", () => this.toggleWindow(rec.id));

      const nameEl = document.createElement("span");
      nameEl.className = "win-menu-name";
      nameEl.textContent = rec.title;

      const anchorSel = document.createElement("select");
      anchorSel.className = "win-menu-anchor";
      for (const [val, label] of [
        ["float", "Float"],
        ["left", "Left"],
        ["right", "Right"],
        ["bottom", "Bottom"],
        ["top", "Top"]
      ]) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = label;
        anchorSel.appendChild(opt);
      }
      anchorSel.value = rec.anchor;
      anchorSel.addEventListener("change", () => this.setAnchor(rec.id, anchorSel.value));

      row.append(toggleBtn, nameEl, anchorSel);
      if (rec.isCustom) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-xs btn-danger";
        delBtn.textContent = "×";
        delBtn.title = "Delete custom box";
        delBtn.addEventListener("click", () => this.removeCustomWindow(rec.id));
        row.appendChild(delBtn);
      }
      listEl.appendChild(row);
    }

    const presetsEl = this.windowsMenuEl.querySelector("#layout-presets-list");
    if (presetsEl) {
      presetsEl.textContent = "";
      const presets = this.getPresets();
      if (presets.length === 0) {
        const empty = document.createElement("div");
        empty.className = "saved-layouts-empty";
        empty.textContent = "No saved layouts yet.";
        presetsEl.appendChild(empty);
      } else {
        for (const preset of presets) {
          const chip = document.createElement("div");
          chip.className = "saved-layout-chip";

          const loadBtn = document.createElement("button");
          loadBtn.type = "button";
          loadBtn.className = "btn btn-xs saved-layout-load";
          loadBtn.textContent = preset.name;
          loadBtn.title = `Load layout "${preset.name}"`;
          loadBtn.addEventListener("click", () => {
            this.loadPreset(preset.name);
          });

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn btn-xs btn-danger";
          delBtn.textContent = "×";
          delBtn.title = `Delete layout "${preset.name}"`;
          delBtn.addEventListener("click", () => {
            this.deletePreset(preset.name);
          });

          chip.append(loadBtn, delBtn);
          presetsEl.appendChild(chip);
        }
      }
    }
  }
}
