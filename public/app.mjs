import {
  AudioSystem,
  GameLoop,
  InputManager,
  Renderer,
  ScriptRunner,
  World,
  createDefaultCollider,
  createDefaultPhysics,
  createDefaultSprite
} from "/src/engine/index.mjs";
import { getTemplate } from "/src/templates/index.mjs";
import { WindowManager } from "/public/dock.mjs";
import { ViewportController } from "/public/viewports.mjs";
import { initPasteBridgeUi } from "/public/paste-bridge.mjs";
import { initRecorderUi } from "/public/recorder.mjs";

const canvas = document.getElementById("stage-canvas");
const ctx = canvas.getContext("2d");

const modePill = document.getElementById("mode-pill");
const hudSceneName = document.getElementById("hud-scene-name");
const hudScore = document.getElementById("hud-score");
const hudWin = document.getElementById("hud-win");
const touchOverlay = document.getElementById("touch-overlay");

const entityListEl = document.getElementById("entity-list");
const sceneSettingsEl = document.getElementById("scene-settings");
const inspectorBodyEl = document.getElementById("inspector-body");
const selectedTagEl = document.getElementById("selected-tag");
const assetGridEl = document.getElementById("asset-grid");
const codeEditorEl = document.getElementById("code-editor");
const consoleLogEl = document.getElementById("console-log");

const templateSelect = document.getElementById("template-select");
const workspaceLaneSelect = document.getElementById("workspace-lane-select");
const windowsMenu = document.getElementById("windows-menu");
const btnWindows = document.getElementById("btn-windows");

const sections = {
  scene: { el: document.querySelector('[data-drawer="scene"]'), title: "Scene" },
  assets: { el: document.querySelector('[data-drawer="assets"]'), title: "Assets" },
  inspector: { el: document.querySelector('[data-drawer="inspector"]'), title: "Inspector" },
  code: { el: document.querySelector('[data-drawer="code"]'), title: "Script & Console" },
  brain: { el: document.querySelector('[data-drawer="brain"]'), title: "Brain" },
  fabricators: { el: document.querySelector('[data-drawer="fabricators"]'), title: "Fabricators" },
  workflow: { el: document.querySelector('[data-drawer="workflow"]'), title: "Guided Workflow" },
  qa: { el: document.querySelector('[data-drawer="qa"]'), title: "QA Gate Suite" }
};

let selectedId = null;
let loadedAssets = [];

const world = new World(getTemplate("platformer"));
const input = new InputManager();
const audio = new AudioSystem();
const renderer = new Renderer();
const scripts = new ScriptRunner({
  onLog: (entry) => appendLog(entry.level, entry.message)
});

const loop = new GameLoop({
  world,
  input,
  audio,
  scripts,
  renderer,
  onStateChange: ({ mode, score, won }) => {
    modePill.textContent = mode.toUpperCase();
    hudScore.textContent = `Score: ${score}`;
    hudWin.classList.toggle("hidden", !won);
    touchOverlay.classList.toggle("hidden", mode !== "play");
    if (mode === "edit") {
      renderAllPanels();
    }
  },
  onScoreChange: (score) => {
    hudScore.textContent = `Score: ${score}`;
  },
  onWin: () => {
    hudWin.classList.remove("hidden");
  }
});

function appendLog(level, message) {
  const row = document.createElement("div");
  row.className = level === "error" ? "log-error" : "log-info";
  row.textContent = `[${level}] ${message}`;
  consoleLogEl.appendChild(row);
  consoleLogEl.scrollTop = consoleLogEl.scrollHeight;
}

function clearLogs() {
  consoleLogEl.textContent = "";
}

function updateHud() {
  if (hudSceneName) hudSceneName.textContent = world.scene.name || "Untitled Scene";
  if (hudScore) hudScore.textContent = `Score: ${world.score || 0}`;
  if (hudWin) hudWin.classList.toggle("hidden", !world.won);
}

const studioToastEl = document.getElementById("studio-toast");
const studioToastTextEl = document.getElementById("studio-toast-text");
const btnToastCopy = document.getElementById("btn-toast-copy");
const btnToastClose = document.getElementById("btn-toast-close");
let toastTimer = null;
let toastCopyValue = "";

function hideToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  studioToastEl?.classList.add("hidden");
}

function showToast(message, { copyValue = "", isError = false, durationMs = 5200 } = {}) {
  if (!studioToastEl || !studioToastTextEl) return;
  studioToastTextEl.textContent = String(message || "");
  studioToastEl.classList.toggle("toast-error", Boolean(isError));
  toastCopyValue = String(copyValue || "");
  if (btnToastCopy) {
    btnToastCopy.classList.toggle("hidden", !toastCopyValue);
    btnToastCopy.textContent = "Copy Path";
  }
  studioToastEl.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  if (durationMs > 0) {
    toastTimer = setTimeout(() => hideToast(), durationMs);
  }
}

btnToastClose?.addEventListener("click", hideToast);
btnToastCopy?.addEventListener("click", async () => {
  if (!toastCopyValue) return;
  try {
    await navigator.clipboard.writeText(toastCopyValue);
    btnToastCopy.textContent = "Copied ✓";
  } catch {
    appendLog("info", `Path: ${toastCopyValue}`);
    btnToastCopy.textContent = "Logged";
  }
});

function getSelectedEntity() {
  return selectedId ? world.getEntity(selectedId) : null;
}

function selectEntity(id) {
  selectedId = id;
  renderEntityList();
  renderInspector();
  renderCodeEditor();
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(320, Math.floor(rect.width));
  canvas.height = Math.max(240, Math.floor(rect.height));
}

function createField(labelText, inputEl) {
  const row = document.createElement("div");
  row.className = "field-row";
  const label = document.createElement("label");
  label.textContent = labelText;
  row.appendChild(label);
  row.appendChild(inputEl);
  return row;
}

function createNumberInput(value, step, onChange) {
  const inp = document.createElement("input");
  inp.type = "number";
  inp.step = String(step);
  inp.className = "field-input";
  inp.value = String(Number.isFinite(Number(value)) ? Number(value) : 0);
  inp.addEventListener("input", () => {
    const n = Number(inp.value);
    if (Number.isFinite(n)) onChange(n);
  });
  return inp;
}

function createTextInput(value, onChange) {
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "field-input";
  inp.value = value ?? "";
  inp.addEventListener("input", () => onChange(inp.value));
  return inp;
}

function createCheckbox(labelText, checked, onChange) {
  const row = document.createElement("label");
  row.className = "checkbox-row";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = Boolean(checked);
  cb.addEventListener("change", () => onChange(cb.checked));
  const span = document.createElement("span");
  span.textContent = labelText;
  row.appendChild(cb);
  row.appendChild(span);
  return row;
}

function renderEntityList() {
  entityListEl.textContent = "";
  for (const ent of world.entities) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `entity-item${ent.id === selectedId ? " selected" : ""}`;
    const nameSpan = document.createElement("span");
    nameSpan.textContent = ent.name;
    const tagSpan = document.createElement("span");
    tagSpan.className = "entity-tag";
    tagSpan.textContent = ent.collider?.tag || ent.sprite?.kind || "entity";
    btn.appendChild(nameSpan);
    btn.appendChild(tagSpan);
    btn.addEventListener("click", () => selectEntity(ent.id));
    entityListEl.appendChild(btn);
  }
}

function renderSceneSettings() {
  sceneSettingsEl.textContent = "";
  hudSceneName.textContent = world.scene.name;

  const group = document.createElement("div");
  group.className = "insp-group";

  const title = document.createElement("div");
  title.className = "insp-group-title";
  title.textContent = "Scene & Camera";
  group.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "insp-grid";

  grid.appendChild(
    createField("Name", createTextInput(world.scene.name, (val) => {
      world.scene.name = val || "Untitled";
      hudSceneName.textContent = world.scene.name;
    }))
  );
  grid.appendChild(
    createField("Gravity Y", createNumberInput(world.scene.gravityY, 10, (val) => {
      world.scene.gravityY = val;
    }))
  );
  grid.appendChild(
    createField("Cam Target ID", createTextInput(world.camera.targetId, (val) => {
      world.camera.targetId = val;
    }))
  );
  grid.appendChild(
    createField("Cam Zoom", createNumberInput(world.camera.zoom, 0.1, (val) => {
      world.camera.zoom = Math.max(0.25, val);
    }))
  );

  group.appendChild(grid);
  group.appendChild(
    createCheckbox("2.5D Depth Sort", world.scene.mode25d, (checked) => {
      world.scene.mode25d = checked;
    })
  );
  sceneSettingsEl.appendChild(group);
}

function renderInspector() {
  inspectorBodyEl.textContent = "";
  const ent = getSelectedEntity();
  if (!ent) {
    selectedTagEl.textContent = "None";
    const empty = document.createElement("div");
    empty.className = "entity-tag";
    empty.textContent = "Select an entity on the canvas or Scene list.";
    inspectorBodyEl.appendChild(empty);
    return;
  }

  selectedTagEl.textContent = ent.id;

  // Identity
  const idGroup = document.createElement("div");
  idGroup.className = "insp-group";
  const idTitle = document.createElement("div");
  idTitle.className = "insp-group-title";
  idTitle.textContent = "Entity";
  idGroup.appendChild(idTitle);
  idGroup.appendChild(
    createField("Name", createTextInput(ent.name, (val) => {
      ent.name = val;
      renderEntityList();
    }))
  );
  idGroup.appendChild(
    createCheckbox("Active", ent.active, (checked) => {
      ent.active = checked;
    })
  );
  inspectorBodyEl.appendChild(idGroup);

  // Transform
  const trGroup = document.createElement("div");
  trGroup.className = "insp-group";
  const trTitle = document.createElement("div");
  trTitle.className = "insp-group-title";
  trTitle.textContent = "Transform";
  trGroup.appendChild(trTitle);
  const trGrid = document.createElement("div");
  trGrid.className = "insp-grid";
  for (const key of ["x", "y", "w", "h", "z", "rotation"]) {
    trGrid.appendChild(
      createField(key.toUpperCase(), createNumberInput(ent.transform[key], 1, (val) => {
        ent.transform[key] = val;
      }))
    );
  }
  trGroup.appendChild(trGrid);
  inspectorBodyEl.appendChild(trGroup);

  // Sprite
  if (!ent.sprite) ent.sprite = createDefaultSprite();
  const spGroup = document.createElement("div");
  spGroup.className = "insp-group";
  const spTitle = document.createElement("div");
  spTitle.className = "insp-group-title";
  spTitle.textContent = "Sprite";
  spGroup.appendChild(spTitle);
  const spGrid = document.createElement("div");
  spGrid.className = "insp-grid";

  const kindSel = document.createElement("select");
  kindSel.className = "field-input";
  for (const k of ["rect", "circle", "emoji", "svg", "image"]) {
    const opt = document.createElement("option");
    opt.value = k;
    opt.textContent = k;
    if (ent.sprite.kind === k) opt.selected = true;
    kindSel.appendChild(opt);
  }
  kindSel.addEventListener("change", () => {
    ent.sprite.kind = kindSel.value;
  });
  spGrid.appendChild(createField("Kind", kindSel));
  spGrid.appendChild(
    createField("Color", createTextInput(ent.sprite.color, (val) => {
      ent.sprite.color = val;
    }))
  );
  spGrid.appendChild(
    createField("Emoji / Text", createTextInput(ent.sprite.text, (val) => {
      ent.sprite.text = val;
    }))
  );
  spGrid.appendChild(
    createField("Image Src", createTextInput(ent.sprite.src, (val) => {
      ent.sprite.src = val;
    }))
  );
  spGroup.appendChild(spGrid);
  spGroup.appendChild(
    createCheckbox("Flip X", ent.sprite.flipX, (checked) => {
      ent.sprite.flipX = checked;
    })
  );
  spGroup.appendChild(
    createCheckbox("Drop Shadow", ent.sprite.shadow, (checked) => {
      ent.sprite.shadow = checked;
    })
  );
  inspectorBodyEl.appendChild(spGroup);

  // Physics
  const phGroup = document.createElement("div");
  phGroup.className = "insp-group";
  const phTitle = document.createElement("div");
  phTitle.className = "insp-group-title";
  phTitle.textContent = "Physics";
  phGroup.appendChild(phTitle);
  if (!ent.physics) {
    const addPh = document.createElement("button");
    addPh.type = "button";
    addPh.className = "btn btn-sm";
    addPh.textContent = "+ Add Physics";
    addPh.addEventListener("click", () => {
      ent.physics = createDefaultPhysics();
      renderInspector();
    });
    phGroup.appendChild(addPh);
  } else {
    const phGrid = document.createElement("div");
    phGrid.className = "insp-grid";
    phGrid.appendChild(
      createField("Gravity Scale", createNumberInput(ent.physics.gravityScale, 0.1, (val) => {
        ent.physics.gravityScale = val;
      }))
    );
    phGrid.appendChild(
      createField("Bounce", createNumberInput(ent.physics.bounce, 0.1, (val) => {
        ent.physics.bounce = val;
      }))
    );
    phGrid.appendChild(
      createField("Friction", createNumberInput(ent.physics.friction, 0.05, (val) => {
        ent.physics.friction = val;
      }))
    );
    phGroup.appendChild(phGrid);
    phGroup.appendChild(
      createCheckbox("Static Body", ent.physics.isStatic, (checked) => {
        ent.physics.isStatic = checked;
      })
    );
  }
  inspectorBodyEl.appendChild(phGroup);

  // Collider
  const coGroup = document.createElement("div");
  coGroup.className = "insp-group";
  const coTitle = document.createElement("div");
  coTitle.className = "insp-group-title";
  coTitle.textContent = "Collider";
  coGroup.appendChild(coTitle);
  if (!ent.collider) {
    const addCo = document.createElement("button");
    addCo.type = "button";
    addCo.className = "btn btn-sm";
    addCo.textContent = "+ Add Collider";
    addCo.addEventListener("click", () => {
      ent.collider = createDefaultCollider();
      renderInspector();
    });
    coGroup.appendChild(addCo);
  } else {
    coGroup.appendChild(
      createField("Tag", createTextInput(ent.collider.tag, (val) => {
        ent.collider.tag = val;
        renderEntityList();
      }))
    );
    coGroup.appendChild(
      createCheckbox("Solid", ent.collider.solid, (checked) => {
        ent.collider.solid = checked;
      })
    );
    coGroup.appendChild(
      createCheckbox("Trigger", ent.collider.trigger, (checked) => {
        ent.collider.trigger = checked;
      })
    );
  }
  inspectorBodyEl.appendChild(coGroup);
}

function renderCodeEditor() {
  const ent = getSelectedEntity();
  codeEditorEl.value = ent?.script?.code || "";
  codeEditorEl.disabled = !ent;
}

function renderAssetGrid() {
  assetGridEl.textContent = "";
  const seen = new Set();
  const all = [];
  for (const a of [...loadedAssets, ...world.assets]) {
    if (!a || !a.src || seen.has(a.id)) continue;
    seen.add(a.id);
    all.push(a);
  }
  audio.syncAssets(all);
  for (const asset of all) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "asset-card";
    if (asset.kind === "audio") {
      const icon = document.createElement("div");
      icon.className = "asset-audio-icon";
      icon.textContent = "🔊";
      const name = document.createElement("span");
      name.className = "asset-name";
      name.textContent = asset.name;
      card.append(icon, name);
      card.title = `Click to preview audio (${asset.name})`;
      card.addEventListener("click", () => {
        audio.unlock();
        audio.play(asset.id);
        appendLog("info", `Preview audio: ${asset.name} (use api.audio.play("${asset.name.replace(/\.[^.]+$/, "")}"))`);
      });
    } else {
      const img = document.createElement("img");
      img.src = asset.src;
      img.alt = asset.name;
      const name = document.createElement("span");
      name.className = "asset-name";
      name.textContent = asset.name;
      card.append(img, name);
      card.addEventListener("click", () => {
        const ent = getSelectedEntity();
        if (ent) {
          if (!ent.sprite) ent.sprite = createDefaultSprite();
          ent.sprite.kind = asset.kind === "image" ? "image" : "svg";
          ent.sprite.src = asset.src;
          renderInspector();
          scheduleStudioSync();
        } else {
          const spawned = world.spawn({
            name: asset.name.replace(/\.[^.]+$/, ""),
            transform: { x: 120, y: 120, w: 40, h: 40, z: 5 },
            sprite: { kind: asset.kind === "image" ? "image" : "svg", src: asset.src, shadow: true },
            collider: { type: "aabb", solid: true, trigger: false, tag: "prop" }
          });
          selectEntity(spawned.id);
          renderEntityList();
          scheduleStudioSync();
        }
      });
    }
    assetGridEl.appendChild(card);
  }
}

function renderAllPanels() {
  renderEntityList();
  renderSceneSettings();
  renderInspector();
  renderCodeEditor();
  renderAssetGrid();
}

// Modular Dockable & Floating Window Manager
const wm = new WindowManager({
  workspaceEl: document.getElementById("workspace"),
  dockEls: {
    left: document.getElementById("dock-left"),
    right: document.getElementById("dock-right"),
    bottom: document.getElementById("dock-bottom"),
    top: document.getElementById("dock-top")
  },
  splitterEls: {
    left: document.getElementById("splitter-left"),
    right: document.getElementById("splitter-right"),
    bottom: document.getElementById("splitter-bottom"),
    top: document.getElementById("splitter-top")
  },
  floatingLayerEl: document.getElementById("floating-layer"),
  dropZonesEl: document.getElementById("dock-drop-zones"),
  windowsMenuEl: windowsMenu,
  onLayoutChange: () => {
    resizeCanvas();
    syncBottomNavActive();
  }
});

function createCustomBoxContent(kind, data) {
  const wrap = document.createElement("div");
  wrap.className = "panel-section";
  if (kind === "notes") {
    const ta = document.createElement("textarea");
    ta.className = "custom-notes";
    ta.placeholder = "Write level notes, checklists, or ideas...";
    ta.value = data?.text || "";
    ta.addEventListener("input", () => wm.saveLayout());
    wrap.appendChild(ta);
  } else if (kind === "actions") {
    const grid = document.createElement("div");
    grid.className = "custom-actions-grid";
    for (const [label, fn] of [
      ["Play", () => document.getElementById("btn-play").click()],
      ["Pause", () => document.getElementById("btn-pause").click()],
      ["Reset", () => document.getElementById("btn-reset").click()],
      ["+ Entity", () => document.getElementById("btn-add-entity").click()],
      ["Save", () => document.getElementById("btn-save-project").click()],
      ["Export HTML", () => document.getElementById("btn-export-html").click()]
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-sm";
      b.textContent = label;
      b.addEventListener("click", fn);
      grid.appendChild(b);
    }
    wrap.appendChild(grid);
  } else {
    const stats = document.createElement("div");
    stats.className = "custom-stats-grid";
    stats.dataset.liveStats = "1";
    const updateStats = () => {
      if (!document.body.contains(stats)) return;
      stats.textContent = "";
      const ent = getSelectedEntity();
      for (const line of [
        `Mode: ${loop.mode.toUpperCase()}`,
        `Entities: ${world.entities.length}`,
        `Score: ${loop.score}`,
        `Selected: ${ent ? `${ent.name} (${Math.round(ent.transform.x)}, ${Math.round(ent.transform.y)})` : "None"}`
      ]) {
        const row = document.createElement("div");
        row.textContent = line;
        stats.appendChild(row);
      }
    };
    updateStats();
    const timer = setInterval(() => {
      if (!document.body.contains(stats)) {
        clearInterval(timer);
        return;
      }
      updateStats();
    }, 350);
    wrap.appendChild(stats);
  }
  return wrap;
}

function createCustomBox({ id, title, kind = "notes", data = null, anchor = "float", visible = true, rect = null }) {
  const boxId = id || `custom_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`;
  const contentEl = createCustomBoxContent(kind, data);
  return wm.registerWindow({
    id: boxId,
    title: title || "Custom Box",
    contentEl,
    defaultAnchor: anchor,
    defaultVisible: visible,
    defaultRect: rect,
    isCustom: true,
    customKind: kind,
    customData: data
  });
}

function syncBottomNavActive() {
  for (const btn of document.querySelectorAll(".tab-btn")) {
    const tab = btn.getAttribute("data-tab");
    const rec = wm.windows.get(tab);
    btn.classList.toggle("active", Boolean(rec && rec.visible));
  }
}

function initWindows() {
  const compact = wm.isCompactScreen();
  wm.registerWindow({
    id: "scene",
    title: "Scene",
    contentEl: sections.scene.el,
    defaultAnchor: compact ? "float" : "left",
    defaultVisible: !compact
  });
  wm.registerWindow({
    id: "assets",
    title: "Assets",
    contentEl: sections.assets.el,
    defaultAnchor: compact ? "float" : "left",
    defaultVisible: !compact
  });
  wm.registerWindow({
    id: "inspector",
    title: "Inspector",
    contentEl: sections.inspector.el,
    defaultAnchor: compact ? "float" : "right",
    defaultVisible: !compact
  });
  wm.registerWindow({
    id: "code",
    title: "Script & Console",
    contentEl: sections.code.el,
    defaultAnchor: compact ? "float" : "right",
    defaultVisible: !compact
  });
  wm.registerWindow({
    id: "brain",
    title: "Brain",
    contentEl: sections.brain.el,
    defaultAnchor: compact ? "float" : "right",
    defaultVisible: false
  });
  wm.registerWindow({
    id: "fabricators",
    title: "Fabricators",
    contentEl: sections.fabricators.el,
    defaultAnchor: compact ? "float" : "bottom",
    defaultVisible: false
  });
  wm.registerWindow({
    id: "workflow",
    title: "Guided Workflow",
    contentEl: sections.workflow.el,
    defaultAnchor: compact ? "float" : "left",
    defaultVisible: false
  });
  wm.registerWindow({
    id: "qa",
    title: "QA Gate Suite",
    contentEl: sections.qa.el,
    defaultAnchor: compact ? "float" : "bottom",
    defaultVisible: false
  });

  wm.loadSavedLayout(createCustomBox);
  wm.renderWindowsMenu();
  syncBottomNavActive();
  resizeCanvas();
}

btnWindows.addEventListener("click", (e) => {
  e.stopPropagation();
  document.getElementById("ui-size-menu")?.classList.add("hidden");
  document.getElementById("rec-menu")?.classList.add("hidden");
  document.getElementById("export-menu")?.classList.add("hidden");
  windowsMenu.classList.toggle("hidden");
  if (!windowsMenu.classList.contains("hidden")) {
    wm.renderWindowsMenu();
  }
});

document.getElementById("btn-close-windows-menu").addEventListener("click", () => {
  windowsMenu.classList.add("hidden");
});

document.getElementById("btn-reset-layout").addEventListener("click", () => {
  wm.resetLayout();
});

document.getElementById("btn-create-custom-box").addEventListener("click", () => {
  const nameInput = document.getElementById("custom-box-name");
  const kindSelect = document.getElementById("custom-box-kind");
  const title = nameInput.value.trim() || `Box ${wm.windows.size + 1}`;
  const kind = kindSelect.value || "notes";
  createCustomBox({ title, kind, anchor: "float", visible: true });
  nameInput.value = "";
  wm.renderWindowsMenu();
  wm.saveLayout();
  windowsMenu.classList.add("hidden");
});

document.getElementById("btn-save-layout-preset").addEventListener("click", () => {
  const input = document.getElementById("layout-preset-name");
  const name = input.value.trim() || `Layout ${wm.getPresets().length + 1}`;
  if (wm.savePreset(name)) {
    input.value = "";
    appendLog("info", `Saved layout preset "${name}".`);
    showToast(`Saved layout preset "${name}"`);
  }
});

document.addEventListener("pointerdown", (e) => {
  if (!windowsMenu.classList.contains("hidden") && !windowsMenu.contains(e.target) && e.target !== btnWindows) {
    windowsMenu.classList.add("hidden");
  }
});

for (const btn of document.querySelectorAll(".tab-btn")) {
  btn.addEventListener("click", () => {
    const tab = btn.getAttribute("data-tab");
    wm.toggleWindow(tab);
  });
}

window.addEventListener("resize", () => {
  resizeCanvas();
});

// Sandboxed Play Stage controller (P0 security boundary: untrusted builder entity scripts
// NEVER execute on the authenticated Studio origin; Play runs inside a credential-free
// previewServer iframe with sandbox="allow-scripts" and CSP connect-src 'none').
const stagePlayIframe = document.getElementById("stage-play-iframe");
const btnPause = document.getElementById("btn-pause");
let sandboxedPlayActive = false;

if (stagePlayIframe) {
  stagePlayIframe.addEventListener("load", () => {
    if (!sandboxedPlayActive) return;
    try {
      stagePlayIframe.focus();
      stagePlayIframe.contentWindow?.focus?.();
    } catch {
      // cross-origin focus best-effort
    }
  });
}

async function startSandboxedPlay({ syncScene = true } = {}) {
  if (!(await ensureAuthenticated())) return;
  if (!studioAuth.previewBaseUrl || !stagePlayIframe) {
    appendLog("error", "Sandboxed preview origin unavailable; refusing unsandboxed script execution on Studio origin.");
    showToast("Sandboxed preview origin unavailable.", { isError: true });
    return;
  }
  if (syncScene && (studioAuth.role === "admin" || studioAuth.role === "builder")) {
    try {
      await studioFetch("/api/agent/actions/set_scene", {
        method: "POST",
        body: JSON.stringify({ scene: world.toJSON(), source: "studio" })
      });
    } catch {
      // continue with live server scene
    }
  }
  sandboxedPlayActive = true;
  modePill.textContent = "PLAY (SANDBOX)";
  if (btnPause) btnPause.textContent = "Stop";
  stagePlayIframe.src = `${studioAuth.previewBaseUrl}/play-stage.html?v=${Date.now()}`;
  stagePlayIframe.classList.remove("hidden");
  touchOverlay.classList.add("hidden");
}

function stopSandboxedPlay() {
  sandboxedPlayActive = false;
  if (stagePlayIframe) {
    stagePlayIframe.classList.add("hidden");
    stagePlayIframe.src = "about:blank";
  }
  if (btnPause) btnPause.textContent = "Pause";
  modePill.textContent = "EDIT";
  touchOverlay.classList.add("hidden");
  renderAllPanels();
}

// Transport controls (all entity script execution isolated off the Studio origin)
document.getElementById("btn-play").addEventListener("click", () => {
  audio.unlock();
  clearLogs();
  startSandboxedPlay({ syncScene: true });
});
document.getElementById("btn-pause").addEventListener("click", () => {
  if (sandboxedPlayActive) stopSandboxedPlay();
});
document.getElementById("btn-step").addEventListener("click", async () => {
  if (!(await ensureAuthenticated())) return;
  audio.unlock();
  try {
    const res = await studioFetch("/api/agent/actions/step", {
      method: "POST",
      body: JSON.stringify({ frames: 1 })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      appendLog("error", `Isolated step error: ${data.error || res.status}`);
      return;
    }
    await fetchLiveAgentScene();
    modePill.textContent = "STEP (SANDBOX)";
  } catch (err) {
    appendLog("error", `Isolated step error: ${err.message}`);
  }
});
document.getElementById("btn-reset").addEventListener("click", async () => {
  stopSandboxedPlay();
  if (studioAuth.authenticated && (studioAuth.role === "admin" || studioAuth.role === "builder")) {
    try {
      await studioFetch("/api/agent/actions/reset", { method: "POST", body: "{}" });
      await fetchLiveAgentScene();
    } catch {
      // ignore
    }
  }
});

// Template picker
templateSelect.addEventListener("change", () => {
  const tpl = getTemplate(templateSelect.value);
  if (!tpl) return;
  loop.reset();
  world.loadScene(tpl);
  selectedId = world.entities[world.entities.length - 1]?.id || null;
  renderAllPanels();
  scheduleStudioSync();
});

// Add / Delete Entity
document.getElementById("btn-add-entity").addEventListener("click", () => {
  const ent = world.spawn({
    name: `Entity ${world.entities.length + 1}`,
    transform: { x: 160, y: 160, w: 36, h: 36, z: 5 },
    sprite: { kind: "rect", color: "#38bdf8", shadow: true },
    physics: { vx: 0, vy: 0, gravityScale: 1, bounce: 0, friction: 0.82, isStatic: false },
    collider: { type: "aabb", solid: true, trigger: false, tag: "actor" }
  });
  selectEntity(ent.id);
  scheduleStudioSync();
});

document.getElementById("btn-delete-entity").addEventListener("click", () => {
  if (!selectedId) return;
  world.destroy(selectedId);
  selectedId = world.entities[0]?.id || null;
  renderAllPanels();
  scheduleStudioSync();
});

// Apply script
document.getElementById("btn-apply-script").addEventListener("click", () => {
  const ent = getSelectedEntity();
  if (!ent) return;
  ent.script = { code: codeEditorEl.value };
  appendLog("info", `Updated script for ${ent.name}`);
  scheduleStudioSync();
});

// SFX preview buttons
for (const btn of document.querySelectorAll("[data-sfx]")) {
  btn.addEventListener("click", () => {
    audio.unlock();
    audio.play(btn.getAttribute("data-sfx"));
  });
}

// Export dropdown menu controller
const exportMenuEl = document.getElementById("export-menu");
const btnExportMenu = document.getElementById("btn-export-menu");
if (btnExportMenu && exportMenuEl) {
  btnExportMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    windowsMenu?.classList.add("hidden");
    document.getElementById("ui-size-menu")?.classList.add("hidden");
    document.getElementById("rec-menu")?.classList.add("hidden");
    exportMenuEl.classList.toggle("hidden");
  });
  document.getElementById("btn-close-export-menu")?.addEventListener("click", () => {
    exportMenuEl.classList.add("hidden");
  });
  document.addEventListener("pointerdown", (e) => {
    if (!exportMenuEl.classList.contains("hidden") && !exportMenuEl.contains(e.target) && e.target !== btnExportMenu) {
      exportMenuEl.classList.add("hidden");
    }
  });
}

// Save Project to server
document.getElementById("btn-save-project").addEventListener("click", async () => {
  try {
    if (!(await ensureAuthenticated())) return;
    const res = await studioFetch("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: world.scene.name, scene: world.toJSON() })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Save failed");
    appendLog("info", `Saved project "${data.id}"`);
    showToast(`Saved project "${data.id}" to .gamecraft-projects/`);
  } catch (err) {
    appendLog("error", err.message);
    showToast(`Save error: ${err.message}`, { isError: true });
  }
});

// Export JSON
document.getElementById("btn-export-json").addEventListener("click", () => {
  exportMenuEl?.classList.add("hidden");
  const filename = `${(world.scene.name || "scene").toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}.json`;
  const blob = new Blob([JSON.stringify(world.toJSON(), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`Downloaded ${filename}`);
});

// Load JSON
const fileLoadJson = document.getElementById("file-load-json");
document.getElementById("btn-load-json").addEventListener("click", () => {
  exportMenuEl?.classList.add("hidden");
  fileLoadJson.click();
});
fileLoadJson.addEventListener("change", async () => {
  const file = fileLoadJson.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    loop.reset();
    world.loadScene(parsed);
    selectedId = world.entities[0]?.id || null;
    renderAllPanels();
    updateHud();
    appendLog("info", `Loaded ${file.name}`);
    showToast(`Loaded scene "${file.name}"`);
  } catch (err) {
    appendLog("error", `Failed to load JSON: ${err.message}`);
    showToast(`Load JSON failed: ${err.message}`, { isError: true });
  }
  fileLoadJson.value = "";
});

// Export HTML
document.getElementById("btn-export-html").addEventListener("click", async () => {
  exportMenuEl?.classList.add("hidden");
  try {
    if (!(await ensureAuthenticated())) return;
    const res = await studioFetch("/api/export/html", {
      method: "POST",
      body: JSON.stringify({ scene: world.toJSON() })
    });
    if (!res.ok) throw new Error("Export failed");
    const html = await res.text();
    const filename = `${(world.scene.name || "game").toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}.html`;
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    appendLog("info", "Exported standalone HTML build");
    showToast(`Exported standalone ${filename}`);
  } catch (err) {
    appendLog("error", err.message);
    showToast(`HTML export failed: ${err.message}`, { isError: true });
  }
});

// Import Asset
const fileImportAsset = document.getElementById("file-import-asset");
document.getElementById("btn-import-asset").addEventListener("click", () => fileImportAsset.click());
fileImportAsset.addEventListener("change", async () => {
  const file = fileImportAsset.files?.[0];
  if (!file) return;
  try {
    const reader = new FileReader();
    reader.onload = async () => {
      if (!(await ensureAuthenticated())) return;
      const src = String(reader.result || "");
      const lower = file.name.toLowerCase();
      const kind = lower.endsWith(".svg")
        ? "svg"
        : (lower.endsWith(".wav") || lower.endsWith(".mp3") || lower.endsWith(".ogg") || src.startsWith("data:audio/"))
          ? "audio"
          : "image";
      const res = await studioFetch("/api/assets/import", {
        method: "POST",
        body: JSON.stringify({ name: file.name, kind, src })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");
      loadedAssets.push(data.asset);
      if (data.asset.kind === "audio") {
        world.addAsset(data.asset);
        scheduleStudioSync();
      }
      renderAssetGrid();
      appendLog("info", `Imported asset ${file.name}`);
    };
    reader.readAsDataURL(file);
  } catch (err) {
    appendLog("error", err.message);
  }
  fileImportAsset.value = "";
});

// Canvas Edit-mode Pointer Selection & Drag
let dragState = null;

canvas.addEventListener("pointerdown", (e) => {
  if (loop.mode !== "edit") return;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const pt = renderer.screenToWorld(world, sx, sy, canvas.width, canvas.height, Boolean(world.camera.targetId));

  // Hit-test topmost entity
  const candidates = world.entities
    .filter((ent) => ent.active)
    .slice()
    .reverse();

  const hit = candidates.find((ent) => {
    const t = ent.transform;
    const w = (t.w || 32) * (t.scaleX ?? 1);
    const h = (t.h || 32) * (t.scaleY ?? 1);
    return pt.x >= t.x && pt.x <= t.x + w && pt.y >= t.y && pt.y <= t.y + h;
  });

  if (hit) {
    selectEntity(hit.id);
    dragState = {
      id: hit.id,
      offsetX: pt.x - hit.transform.x,
      offsetY: pt.y - hit.transform.y
    };
    canvas.setPointerCapture?.(e.pointerId);
  } else {
    selectEntity(null);
  }
});

canvas.addEventListener("pointermove", (e) => {
  if (!dragState || loop.mode !== "edit") return;
  const ent = world.getEntity(dragState.id);
  if (!ent) return;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const pt = renderer.screenToWorld(world, sx, sy, canvas.width, canvas.height, Boolean(world.camera.targetId));
  ent.transform.x = Math.round(pt.x - dragState.offsetX);
  ent.transform.y = Math.round(pt.y - dragState.offsetY);
});

canvas.addEventListener("pointerup", () => {
  if (dragState) {
    dragState = null;
    renderInspector();
    scheduleStudioSync();
  }
});
canvas.addEventListener("pointercancel", () => {
  dragState = null;
});

// Virtual Touch Controls
for (const btn of document.querySelectorAll("[data-key]")) {
  const key = btn.getAttribute("data-key");
  const down = (e) => {
    e.preventDefault();
    audio.unlock();
    input.setVirtualInput(key, true);
    btn.classList.add("active");
  };
  const up = (e) => {
    e.preventDefault();
    input.setVirtualInput(key, false);
    btn.classList.remove("active");
  };
  btn.addEventListener("pointerdown", down);
  btn.addEventListener("pointerup", up);
  btn.addEventListener("pointercancel", up);
  btn.addEventListener("pointerleave", up);
}

// Keyboard input
input.attachWindow(window);

// Studio Session Auth & Live Sync (HttpOnly SameSite=Strict Cookie + CSRF — ZERO localStorage/URL tokens)
let agentEventSource = null;
let studioAuth = {
  authenticated: false,
  role: null,
  previewOrigin: null,
  previewBaseUrl: null
};
let suppressAgentPush = false;
let studioSyncTimer = null;
const btnAgentSync = document.getElementById("btn-agent-sync");

function studioFetch(url, opts = {}) {
  const method = String(opts.method || "GET").toUpperCase();
  const headers = { ...(opts.headers || {}) };
  if (method !== "GET" && method !== "HEAD") {
    if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
    headers["X-GameCraft-Csrf"] = "1";
  }
  return fetch(url, {
    ...opts,
    method,
    headers,
    credentials: "same-origin"
  });
}

async function loginWithToken(token) {
  const clean = String(token || "").trim();
  if (!clean) return false;
  try {
    const res = await fetch("/api/auth/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ token: clean })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      appendLog("error", `Sign-in rejected: ${data.error || res.status}`);
      return false;
    }
    studioAuth = {
      authenticated: true,
      role: data.role || null,
      previewOrigin: data.previewOrigin || null,
      previewBaseUrl: data.previewBaseUrl || null
    };
    connectAgentSync();
    await hydrateAuthenticatedData();
    return true;
  } catch (err) {
    appendLog("error", `Sign-in error: ${err.message}`);
    return false;
  }
}

const authModalEl = document.getElementById("auth-modal");
const authModalFormEl = document.getElementById("auth-modal-form");
const authTokenInputEl = document.getElementById("auth-token-input");
const authModalErrorEl = document.getElementById("auth-modal-error");
const btnAuthCancel = document.getElementById("btn-auth-cancel");
let pendingAuthResolve = null;

function closeAuthModal(result) {
  authModalEl?.classList.add("hidden");
  if (authTokenInputEl) authTokenInputEl.value = "";
  if (authModalErrorEl) {
    authModalErrorEl.textContent = "";
    authModalErrorEl.classList.add("hidden");
  }
  const resolver = pendingAuthResolve;
  pendingAuthResolve = null;
  resolver?.(Boolean(result));
}

btnAuthCancel?.addEventListener("click", () => closeAuthModal(false));
authModalEl?.addEventListener("click", (e) => {
  if (e.target === authModalEl) closeAuthModal(false);
});
authModalFormEl?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = authTokenInputEl?.value.trim() || "";
  if (!token) {
    if (authModalErrorEl) {
      authModalErrorEl.textContent = "Please paste a valid Studio / Agent API token.";
      authModalErrorEl.classList.remove("hidden");
    }
    return;
  }
  const ok = await loginWithToken(token);
  if (ok) {
    showToast(`Signed in (${studioAuth.role || "authenticated"})`);
    closeAuthModal(true);
  } else if (authModalErrorEl) {
    authModalErrorEl.textContent = "Token rejected. Copy the admin/builder token or one-time sign-in URL from your terminal.";
    authModalErrorEl.classList.remove("hidden");
  }
});

async function ensureAuthenticated() {
  if (studioAuth.authenticated) return true;
  if (!authModalEl) return false;
  if (pendingAuthResolve) return false;
  return new Promise((resolve) => {
    pendingAuthResolve = resolve;
    if (authModalErrorEl) {
      authModalErrorEl.textContent = "";
      authModalErrorEl.classList.add("hidden");
    }
    authModalEl.classList.remove("hidden");
    authTokenInputEl?.focus();
  });
}

async function logoutStudioSession() {
  disconnectAgentSync();
  try {
    await studioFetch("/api/auth/logout", { method: "POST", body: "{}" });
  } catch {
    // ignore
  }
  studioAuth = { authenticated: false, role: null, previewOrigin: null, previewBaseUrl: null };
  setSyncUiState(false);
}

function scheduleStudioSync() {
  if (suppressAgentPush || !studioAuth.authenticated || !agentEventSource || loop.mode !== "edit") return;
  if (studioSyncTimer) clearTimeout(studioSyncTimer);
  studioSyncTimer = setTimeout(async () => {
    studioSyncTimer = null;
    if (suppressAgentPush || !studioAuth.authenticated || loop.mode !== "edit") return;
    try {
      await studioFetch("/api/agent/actions/set_scene", {
        method: "POST",
        body: JSON.stringify({ scene: world.toJSON(), source: "studio" })
      });
    } catch {
      // ignore transient network errors
    }
  }, 150);
}

inspectorBodyEl?.addEventListener("change", () => scheduleStudioSync());
sceneSettingsEl?.addEventListener("change", () => scheduleStudioSync());

function setSyncUiState(connected) {
  if (!btnAgentSync) return;
  const roleTag = studioAuth.role ? ` (${studioAuth.role})` : "";
  btnAgentSync.textContent = connected ? `Sync: Live${roleTag}` : (studioAuth.authenticated ? `Sync: Ready${roleTag}` : "Sync: Locked");
  btnAgentSync.classList.toggle("btn-accent", connected);
}

function applyRemoteScene(scene) {
  if (!scene || typeof scene !== "object") return;
  suppressAgentPush = true;
  try {
    if (loop.mode !== "edit") {
      loop.reset();
    }
    world.loadScene(scene);
    if (!world.getEntity(selectedId)) {
      selectedId = world.entities[world.entities.length - 1]?.id || null;
    }
    renderAllPanels();
    updateHud();
  } finally {
    suppressAgentPush = false;
  }
}

async function fetchLiveAgentScene() {
  if (!studioAuth.authenticated) return false;
  try {
    const res = await studioFetch("/api/agent/actions/get_scene", {
      method: "POST",
      body: "{}"
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (data.ok && data.result?.scene) {
      applyRemoteScene(data.result.scene);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function fetchLiveDesignMd() {
  if (!studioAuth.authenticated || !brainDesignMdEl) return;
  try {
    const res = await studioFetch("/api/agent/actions/get_design_md", {
      method: "POST",
      body: "{}"
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok && typeof data.result?.designMd === "string") {
      brainDesignMdEl.value = data.result.designMd;
    }
  } catch {
    // ignore
  }
}

function disconnectAgentSync() {
  if (agentEventSource) {
    agentEventSource.close();
    agentEventSource = null;
  }
  setSyncUiState(false);
}

function connectAgentSync() {
  if (!studioAuth.authenticated) return;
  disconnectAgentSync();
  // EventSource sends the HttpOnly SameSite=Strict session cookie automatically; ZERO token in URL
  const es = new EventSource("/api/agent/events");
  agentEventSource = es;

  es.addEventListener("connected", () => {
    setSyncUiState(true);
    fetchLiveAgentScene();
    refreshBrainStatus();
    fetchLiveDesignMd();
    appendLog("info", `Agent live sync connected (role: ${studioAuth.role || "authenticated"}).`);
  });

  es.addEventListener("scene_changed", (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.source !== "studio" && data.scene) {
        applyRemoteScene(data.scene);
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("transport", (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.mode === "play" && !sandboxedPlayActive) {
        startSandboxedPlay({ syncScene: false });
      } else if ((data.mode === "paused" || data.mode === "edit") && sandboxedPlayActive) {
        stopSandboxedPlay();
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("asset_imported", async () => {
    try {
      const res = await studioFetch("/api/assets");
      if (res.ok) {
        const data = await res.json();
        loadedAssets = data.assets || [];
        renderAllPanels();
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("log", (e) => {
    try {
      const data = JSON.parse(e.data);
      appendLog(data.level || "info", `[agent] ${data.message}`);
    } catch {
      // ignore
    }
  });

  es.addEventListener("brain_start", (e) => {
    try {
      const data = JSON.parse(e.data);
      activeBrainRunId = data.runId || null;
      setBrainUiState("running");
      appendBrainLog(`Prompt: ${data.prompt || ""}`, "info");
    } catch {
      // ignore
    }
  });

  es.addEventListener("brain_step", (e) => {
    try {
      const data = JSON.parse(e.data);
      const summary = data.ok
        ? JSON.stringify(data.result ?? {}).slice(0, 140)
        : (data.error || "failed");
      appendBrainLog(`→ ${data.action}: ${data.ok ? "ok" : "error"} (${summary})`, data.ok ? "action" : "error");
    } catch {
      // ignore
    }
  });

  es.addEventListener("brain_done", (e) => {
    try {
      const data = JSON.parse(e.data);
      activeBrainRunId = null;
      setBrainUiState("ready");
      if (data.reply) {
        appendBrainLog(`Brain: ${data.reply}`, "info");
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("brain_stopped", () => {
    activeBrainRunId = null;
    setBrainUiState("ready");
    appendBrainLog("Stopped by user.", "error");
  });

  es.addEventListener("brain_cleared", () => {
    if (brainLogEl) brainLogEl.textContent = "";
    appendBrainLog("Conversation history cleared.", "info");
  });

  es.addEventListener("design_changed", () => {
    fetchLiveDesignMd();
  });

  es.addEventListener("brain_error", (e) => {
    try {
      const data = JSON.parse(e.data);
      activeBrainRunId = null;
      setBrainUiState("ready");
      appendBrainLog(`Error: ${data.error || "Brain run failed"}`, "error");
    } catch {
      // ignore
    }
  });

  es.addEventListener("fleet_install_progress", (e) => {
    try {
      const ev = JSON.parse(e.data);
      if (fleetInstallLogEl) {
        fleetInstallLogEl.classList.remove("hidden");
        fleetInstallLogEl.textContent = `[${ev.phase || "fleet"}] ${ev.name || ev.appId || ""} ${ev.asset || ev.tag || ""}`.trim();
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("fleet_updated", () => {
    refreshFabricators();
  });

  es.addEventListener("workspace_changed", (e) => {
    try {
      applyWorkspaceState(JSON.parse(e.data));
    } catch {
      // ignore
    }
  });

  es.addEventListener("workflow_updated", () => {
    refreshWorkspace();
  });

  es.addEventListener("viewport_changed", (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.source !== "studio" && data.viewportMode) {
        viewports.setMode(data.viewportMode, { target: data.viewportTarget || null, emit: false });
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener("webapp_updated", () => {
    if (viewports.mode === "web") {
      document.getElementById("btn-vp-web-reload")?.click();
    }
  });

  es.addEventListener("qa_result", () => {
    refreshQaStatus();
  });

  es.onerror = () => {
    setSyncUiState(false);
  };
}

// Brain Window Controller (Server-side Proxy Only)
const brainStatusPill = document.getElementById("brain-status-pill");
const brainPromptEl = document.getElementById("brain-prompt");
const brainDesignMdEl = document.getElementById("brain-design-md");
const brainLogEl = document.getElementById("brain-log");
const btnBrainRun = document.getElementById("btn-brain-run");
const btnBrainStop = document.getElementById("btn-brain-stop");
const btnBrainUndo = document.getElementById("btn-brain-undo");
const btnBrainClear = document.getElementById("btn-brain-clear");
const btnSaveDesignMd = document.getElementById("btn-save-design-md");
let activeBrainRunId = null;

function appendBrainLog(text, kind = "info") {
  if (!brainLogEl) return;
  const row = document.createElement("div");
  row.className = `brain-log-entry ${kind}`;
  row.textContent = text;
  brainLogEl.appendChild(row);
  brainLogEl.scrollTop = brainLogEl.scrollHeight;
}

function setBrainUiState(state, label = null) {
  const isRunning = state === "running";
  if (btnBrainRun) btnBrainRun.disabled = isRunning;
  if (btnBrainStop) btnBrainStop.disabled = !isRunning;
  if (brainStatusPill) {
    brainStatusPill.classList.toggle("running", isRunning);
    brainStatusPill.classList.toggle("ready", state === "ready");
    brainStatusPill.textContent = label || (isRunning ? "Running..." : state === "ready" ? "Ready" : "Idle");
  }
}

async function refreshBrainStatus() {
  if (!studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/agent/brain/status");
    if (!res.ok) return;
    const data = await res.json();
    if (data.running) {
      activeBrainRunId = data.runId || null;
      setBrainUiState("running");
    } else if (data.configured) {
      setBrainUiState("ready", `Ready (${data.model || "brain"} · ${data.role || "builder"})`);
    } else {
      setBrainUiState("idle", "No Server URL");
    }
  } catch {
    // ignore
  }
}

if (btnBrainRun) {
  btnBrainRun.addEventListener("click", async () => {
    const prompt = brainPromptEl?.value.trim() || "";
    if (!prompt) return;
    if (!(await ensureAuthenticated())) return;
    setBrainUiState("running");
    try {
      const res = await studioFetch("/api/agent/brain/run", {
        method: "POST",
        body: JSON.stringify({ prompt })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        await refreshBrainStatus();
        appendBrainLog(`Error: ${data.error || `HTTP ${res.status}`}`, "error");
      } else {
        await refreshBrainStatus();
      }
    } catch (err) {
      await refreshBrainStatus();
      appendBrainLog(`Error: ${err.message}`, "error");
    }
  });
}

if (btnBrainStop) {
  btnBrainStop.addEventListener("click", async () => {
    if (!studioAuth.authenticated) return;
    try {
      await studioFetch("/api/agent/brain/stop", {
        method: "POST",
        body: JSON.stringify({ runId: activeBrainRunId })
      });
    } catch {
      // ignore
    }
  });
}

if (btnBrainUndo) {
  btnBrainUndo.addEventListener("click", async () => {
    if (!studioAuth.authenticated) return;
    try {
      const res = await studioFetch("/api/agent/actions/undo", {
        method: "POST",
        body: "{}"
      });
      const data = await res.json();
      if (data.ok && data.result?.undone) {
        appendBrainLog(`Undid: ${data.result.label || "snapshot"}`, "action");
      } else {
        appendBrainLog("Nothing to undo.", "info");
      }
    } catch (err) {
      appendBrainLog(`Undo failed: ${err.message}`, "error");
    }
  });
}

if (btnBrainClear) {
  btnBrainClear.addEventListener("click", async () => {
    if (!studioAuth.authenticated) {
      if (brainLogEl) brainLogEl.textContent = "";
      return;
    }
    try {
      await studioFetch("/api/agent/brain/clear", {
        method: "POST",
        body: "{}"
      });
    } catch {
      // ignore
    }
  });
}

if (btnSaveDesignMd) {
  btnSaveDesignMd.addEventListener("click", async () => {
    if (!brainDesignMdEl || !(await ensureAuthenticated())) return;
    try {
      const res = await studioFetch("/api/agent/actions/set_design_md", {
        method: "POST",
        body: JSON.stringify({ content: brainDesignMdEl.value })
      });
      const data = await res.json();
      if (data.ok) {
        appendBrainLog(`Applied DESIGN.md (${data.result?.length || 0} chars).`, "action");
      }
    } catch (err) {
      appendBrainLog(`DESIGN.md failed: ${err.message}`, "error");
    }
  });
}

initPasteBridgeUi({
  studioFetch,
  ensureAuthenticated,
  getGoalText: () => brainPromptEl?.value || "",
  onLog: (msg, kind) => appendBrainLog(msg, kind),
  onAfterTurn: async () => {
    await Promise.all([refreshWorkspace(), refreshQaStatus()]);
  }
});

// Fabricators, Craft Fleet & Cutscenes Window Controller
const fabStatusListEl = document.getElementById("fab-status-list");
const fabCutsceneListEl = document.getElementById("fab-cutscene-list");
const fabCutsceneTitleEl = document.getElementById("fab-cutscene-title");
const fabCutsceneStyleEl = document.getElementById("fab-cutscene-style");
const fabCutsceneFormatEl = document.getElementById("fab-cutscene-format");
const btnRefreshFabricators = document.getElementById("btn-refresh-fabricators");
const btnFabBuildCutscene = document.getElementById("btn-fab-build-cutscene");
const fleetSummaryBadgeEl = document.getElementById("fleet-summary-badge");
const fleetPackSelectEl = document.getElementById("fleet-pack-select");
const fleetLaneFilterEl = document.getElementById("fleet-lane-filter");
const fleetSearchInputEl = document.getElementById("fleet-search-input");
const fleetOptWasmEl = document.getElementById("fleet-opt-wasm");
const fleetOptSourceEl = document.getElementById("fleet-opt-source");
const fleetInstallLogEl = document.getElementById("fleet-install-log");
const fleetAppListEl = document.getElementById("fleet-app-list");
const btnFleetPlan = document.getElementById("btn-fleet-plan");
const btnFleetInstall = document.getElementById("btn-fleet-install");
const btnFleetInstallAll = document.getElementById("btn-fleet-install-all");
const btnFleetCheckUpdates = document.getElementById("btn-fleet-check-updates");
const btnFleetApplyUpdates = document.getElementById("btn-fleet-apply-updates");
let cachedFleetApps = [];
let pendingFleetUpdateIds = [];

function renderFleetAppList() {
  if (!fleetAppListEl) return;
  const lane = fleetLaneFilterEl?.value || "";
  const query = (fleetSearchInputEl?.value || "").trim().toLowerCase();
  const filtered = cachedFleetApps.filter((app) => {
    if (lane && app.lane !== lane) return false;
    if (query) {
      const hay = `${app.id} ${app.name} ${app.tagline} ${app.repo} ${app.license}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  fleetAppListEl.textContent = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "saved-layouts-empty";
    empty.textContent = "No matching Craft apps.";
    fleetAppListEl.appendChild(empty);
    return;
  }

  for (const app of filtered) {
    const row = document.createElement("div");
    row.className = "fleet-app-row";
    const info = document.createElement("div");
    info.className = "fleet-app-info";
    const title = document.createElement("div");
    title.className = "fleet-app-name";
    title.textContent = `${app.name} `;
    const lic = document.createElement("span");
    lic.className = `fleet-lic-tag${app.copyleft ? " copyleft" : ""}`;
    lic.textContent = app.license;
    title.appendChild(lic);

    const sub = document.createElement("div");
    sub.className = "fleet-app-sub";
    sub.textContent = `${app.tagline} (${app.repo})`;
    info.append(title, sub);

    const tags = document.createElement("div");
    tags.className = "fleet-app-tags";
    if (app.cliPath) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-xs fleet-app-action-btn";
      b.textContent = "CLI Cmds";
      b.title = `Discover CLI commands for ${app.name}`;
      b.addEventListener("click", async () => {
        if (!(await ensureAuthenticated())) return;
        if (fleetInstallLogEl) {
          fleetInstallLogEl.classList.remove("hidden");
          fleetInstallLogEl.textContent = `Discovering commands for ${app.name}...`;
        }
        try {
          const res = await studioFetch("/api/agent/actions/fleet_discover", {
            method: "POST",
            body: JSON.stringify({ app: app.id, limit: 15 })
          });
          const data = await res.json();
          if (fleetInstallLogEl) {
            fleetInstallLogEl.textContent = data.ok
              ? `${app.name} (${data.result?.route}): ${JSON.stringify(data.result?.data || data.result?.stdout || "ready").slice(0, 260)}`
              : `Error: ${data.error || res.status}`;
          }
        } catch (err) {
          if (fleetInstallLogEl) fleetInstallLogEl.textContent = `Error: ${err.message}`;
        }
      });
      tags.appendChild(b);
    }
    if (app.wasmUrl) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-xs btn-primary fleet-app-action-btn";
      openBtn.textContent = "Open App";
      openBtn.title = `Stand ${app.name} up inside the browser WASM viewport`;
      openBtn.addEventListener("click", () => {
        viewports.setMode("wasm", { target: { wasmAppId: app.id }, emit: true });
      });
      tags.appendChild(openBtn);

      const a = document.createElement("a");
      a.className = "fab-badge online";
      a.href = viewports.resolveWasmUrl(app.id, app.wasmUrl);
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Tab ↗";
      tags.appendChild(a);
    }
    if (app.sourceMirror) {
      const b = document.createElement("span");
      b.className = "fab-badge";
      b.textContent = "SRC";
      tags.appendChild(b);
    }
    if (!app.cliPath && !app.wasmUrl) {
      const b = document.createElement("span");
      b.className = "fab-badge";
      b.textContent = app.surfaces?.wasm ? "WASM Ready" : app.surfaces?.mcp ? "MCP" : "CLI";
      tags.appendChild(b);
    }

    row.append(info, tags);
    fleetAppListEl.appendChild(row);
  }
}

async function refreshFleetCatalog() {
  if (!fleetAppListEl || !studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/fleet/catalog");
    if (!res.ok) return;
    const data = await res.json();
    cachedFleetApps = data.apps || [];
    const st = data.status || {};
    if (fleetSummaryBadgeEl) {
      fleetSummaryBadgeEl.textContent = `${st.installedCount || 0} / ${st.totalCatalog || cachedFleetApps.length} · ${st.wasmReadyCount || 0} WASM`;
    }
    renderFleetAppList();
  } catch {
    // ignore offline errors
  }
}

async function runFleetInstall(dryRun, overridePack = null, explicitApps = null) {
  if (!(await ensureAuthenticated())) return;
  const pack = overridePack || fleetPackSelectEl?.value || "core";
  const includeWasm = Boolean(fleetOptWasmEl?.checked);
  const includeSource = Boolean(fleetOptSourceEl?.checked);
  if (fleetInstallLogEl) {
    fleetInstallLogEl.classList.remove("hidden");
    fleetInstallLogEl.textContent = dryRun
      ? `Planning "${pack}" pack (checking upstream releases)...`
      : explicitApps
        ? `Applying human-approved updates for ${explicitApps.length} app(s)...`
        : `Installing "${pack}" pack (+WASM=${includeWasm}, +Source=${includeSource}, SHA-256 verified)...`;
  }
  try {
    const payload = explicitApps
      ? { apps: explicitApps, includeWasm, includeSource, dryRun: false }
      : { pack, includeWasm, includeSource, dryRun };
    const res = await studioFetch("/api/agent/actions/fleet_install", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (fleetInstallLogEl) fleetInstallLogEl.textContent = `Error: ${data.error || `HTTP ${res.status}`}`;
      return;
    }
    const r = data.result || {};
    const mb = Math.round(((r.totalBytes || 0) / 1048576) * 10) / 10;
    if (fleetInstallLogEl) {
      fleetInstallLogEl.textContent = `${dryRun ? "Plan" : "Install"} "${r.pack}": ${r.succeeded}/${r.requested} OK, ${r.failed} failed (~${mb} MB)`;
    }
    if (explicitApps) {
      pendingFleetUpdateIds = [];
      if (btnFleetApplyUpdates) btnFleetApplyUpdates.disabled = true;
    }
    await refreshFabricators();
  } catch (err) {
    if (fleetInstallLogEl) fleetInstallLogEl.textContent = `Error: ${err.message}`;
  }
}

async function checkFleetUpdates() {
  if (!(await ensureAuthenticated())) return;
  if (fleetInstallLogEl) {
    fleetInstallLogEl.classList.remove("hidden");
    fleetInstallLogEl.textContent = "Checking installed fleet apps for upstream release updates (read-only)...";
  }
  try {
    const res = await studioFetch("/api/agent/actions/fleet_check_updates", {
      method: "POST",
      body: "{}"
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (fleetInstallLogEl) fleetInstallLogEl.textContent = `Update check error: ${data.error || res.status}`;
      return;
    }
    const r = data.result || {};
    const avail = (r.items || []).filter((i) => i.updateAvailable);
    pendingFleetUpdateIds = avail.map((i) => i.id);
    if (btnFleetApplyUpdates) {
      btnFleetApplyUpdates.disabled = pendingFleetUpdateIds.length === 0;
      btnFleetApplyUpdates.textContent = pendingFleetUpdateIds.length > 0
        ? `Apply ${pendingFleetUpdateIds.length} Update(s) (Tap)`
        : "Apply Updates (Tap)";
    }
    if (fleetInstallLogEl) {
      fleetInstallLogEl.textContent = avail.length > 0
        ? `Updates detected (human tap required): ${avail.map((i) => `${i.name} ${i.installedTag}→${i.latestTag}`).join(", ")}`
        : `Checked ${r.checkedCount || 0} installed app(s): all up to date (auto-apply off).`;
    }
  } catch (err) {
    if (fleetInstallLogEl) fleetInstallLogEl.textContent = `Update check error: ${err.message}`;
  }
}

if (btnFleetInstallAll) {
  btnFleetInstallAll.addEventListener("click", () => {
    if (fleetPackSelectEl) fleetPackSelectEl.value = "all";
    if (fleetOptWasmEl) fleetOptWasmEl.checked = true;
    runFleetInstall(false, "all");
  });
}
if (btnFleetCheckUpdates) {
  btnFleetCheckUpdates.addEventListener("click", checkFleetUpdates);
}
if (btnFleetApplyUpdates) {
  btnFleetApplyUpdates.addEventListener("click", () => {
    if (pendingFleetUpdateIds.length === 0) return;
    runFleetInstall(false, null, [...pendingFleetUpdateIds]);
  });
}

async function refreshFabricators() {
  if (!fabStatusListEl || !fabCutsceneListEl || !studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/fabricators");
    if (!res.ok) return;
    const data = await res.json();
    const fabs = data.fabricators || {};

    fabStatusListEl.textContent = "";
    const rows = [
      [
        `Craft Fleet (${fabs.fleet?.installedCount || 0}/${fabs.fleet?.totalCatalog || 0} installed, ${fabs.fleet?.sourceArchivedCount || 0} src)`,
        true
      ],
      ["Official craft-ai-mcp Gateway", Boolean(fabs.craftAiMcp?.available)],
      ["ArtCraft MCP Bridge", fabs.artcraft?.available],
      ["Headless Blender", fabs.blender?.available],
      [
        `Headless Aseprite${fabs.aseprite?.scripts?.length ? ` (${fabs.aseprite.scripts.length} Lua)` : ""}`,
        fabs.aseprite?.available
      ],
      ["PixelCraft CLI (asad-albadi)", fabs.pixelcraft?.available],
      ["Procedural Cutscenes", Boolean(fabs.cutscenes?.available)]
    ];
    for (const [label, online] of rows) {
      const row = document.createElement("div");
      row.className = "fab-row";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = label;
      const badge = document.createElement("span");
      badge.className = `fab-badge${online ? " online" : ""}`;
      badge.textContent = online ? "Online" : "Not Detected";
      row.append(nameSpan, badge);
      fabStatusListEl.appendChild(row);
    }

    fabCutsceneListEl.textContent = "";
    const items = fabs.cutscenes?.items || [];
    viewports.updateMediaList(items);
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "saved-layouts-empty";
      empty.textContent = "No cutscenes built yet.";
      fabCutsceneListEl.appendChild(empty);
    } else {
      for (const item of items) {
        const isolatedUrl = viewports.resolveCutsceneUrl(item.id, item.previewUrl);
        const a = document.createElement("a");
        a.className = "fab-cutscene-link";
        a.href = isolatedUrl;
        a.textContent = `▶ ${item.id}`;
        a.addEventListener("click", (e) => {
          e.preventDefault();
          viewports.setMode("media", { target: { url: isolatedUrl }, emit: false });
          if (viewports.mediaSelectEl) viewports.mediaSelectEl.value = isolatedUrl;
        });
        fabCutsceneListEl.appendChild(a);
      }
    }
    await refreshFleetCatalog();
    viewports.updateWasmList(cachedFleetApps.filter((a) => Boolean(a.wasmUrl)));
  } catch {
    // ignore offline errors
  }
}

// Multi-Mode Center Viewport & Modular Workspace Controller
const viewports = new ViewportController({
  modeButtons: document.querySelectorAll(".vp-tab"),
  panels: {
    game: document.getElementById("vp-game"),
    model3d: document.getElementById("vp-model3d"),
    sheet2d: document.getElementById("vp-sheet2d"),
    web: document.getElementById("vp-web"),
    media: document.getElementById("vp-media"),
    wasm: document.getElementById("vp-wasm")
  },
  canvas3d: document.getElementById("vp-3d-canvas"),
  stats3dEl: document.getElementById("vp-3d-stats"),
  wireframeToggleEl: document.getElementById("vp-3d-wireframe"),
  file3dInputEl: document.getElementById("vp-3d-file"),
  sheetImgEl: document.getElementById("vp-sheet-img"),
  sheetCanvasEl: document.getElementById("vp-sheet-canvas"),
  sheetMetaEl: document.getElementById("vp-sheet-meta"),
  sheetBleedToggleEl: document.getElementById("vp-sheet-bleed"),
  sheetFileInputEl: document.getElementById("vp-sheet-file"),
  webIframeEl: document.getElementById("vp-web-iframe"),
  webOpenLinkEl: document.getElementById("vp-web-open-link"),
  webSizeBtns: document.querySelectorAll("[data-web-width]"),
  webReloadBtn: document.getElementById("btn-vp-web-reload"),
  webSqlInputEl: document.getElementById("vp-sql-input"),
  webSqlRunBtn: document.getElementById("btn-vp-sql-run"),
  webSqlOutEl: document.getElementById("vp-sql-out"),
  mediaSelectEl: document.getElementById("vp-media-select"),
  mediaIframeEl: document.getElementById("vp-media-iframe"),
  wasmSelectEl: document.getElementById("vp-wasm-select"),
  wasmIframeEl: document.getElementById("vp-wasm-iframe"),
  wasmEmptyEl: document.getElementById("vp-wasm-empty"),
  wasmOpenLinkEl: document.getElementById("vp-wasm-open"),
  studioFetch,
  isAuthenticated: () => studioAuth.authenticated,
  getPreviewBaseUrl: () => studioAuth.previewBaseUrl,
  onModeChange: (mode) => {
    workspaceMutationSeq += 1;
    if (mode === "game") resizeCanvas();
    if (studioAuth.authenticated) {
      studioFetch("/api/agent/actions/viewport_set_mode", {
        method: "POST",
        body: JSON.stringify({ mode, source: "studio" })
      }).catch(() => {});
    }
  }
});

const workflowLaneTitleEl = document.getElementById("workflow-lane-title");
const workflowLaneDescEl = document.getElementById("workflow-lane-desc");
const workflowStepsListEl = document.getElementById("workflow-steps-list");
const btnWorkflowApplyLayout = document.getElementById("btn-workflow-apply-layout");
let currentWorkspaceState = null;
let workspaceMutationSeq = 0;

function applyWorkspaceState(ws) {
  if (!ws || typeof ws !== "object") return;
  currentWorkspaceState = ws;
  if (workspaceLaneSelect && ws.lane) {
    workspaceLaneSelect.value = ws.lane;
  }
  if (ws.viewportMode) {
    viewports.setMode(ws.viewportMode, { target: ws.viewportTarget || null, emit: false });
  }
  if (workflowLaneTitleEl) {
    workflowLaneTitleEl.textContent = ws.laneMeta?.name || `Lane: ${ws.lane || "game"}`;
  }
  if (workflowLaneDescEl) {
    workflowLaneDescEl.textContent = ws.laneMeta?.description || "Step-by-step AI guide & QA checklist.";
  }
  if (fleetPackSelectEl && ws.laneMeta?.recommendedPack) {
    fleetPackSelectEl.value = ws.laneMeta.recommendedPack;
  }
  renderWorkflowSteps(ws.steps || []);
}

function renderWorkflowSteps(steps = []) {
  if (!workflowStepsListEl) return;
  workflowStepsListEl.textContent = "";
  steps.forEach((step, idx) => {
    const card = document.createElement("div");
    card.className = `workflow-step-card ${step.status || "pending"}`;

    const head = document.createElement("div");
    head.className = "workflow-step-head";
    const title = document.createElement("span");
    title.className = "workflow-step-title";
    title.textContent = `${idx + 1}. ${step.title}`;
    const badge = document.createElement("span");
    badge.className = `fab-badge${step.status === "passed" ? " online" : ""}`;
    badge.textContent = String(step.status || "pending").replace("_", " ").toUpperCase();
    head.append(title, badge);

    const guide = document.createElement("div");
    guide.className = "workflow-step-guidance";
    guide.textContent = step.guidance || "";

    const meta = document.createElement("div");
    meta.className = "workflow-step-meta";
    const tool = document.createElement("span");
    tool.textContent = `Tools: ${step.toolHint || "Studio"} · QA: ${step.qaGate || "manual"}`;
    const acts = document.createElement("div");
    acts.className = "panel-actions";

    const btnGuide = document.createElement("button");
    btnGuide.type = "button";
    btnGuide.className = "btn btn-xs";
    btnGuide.textContent = "Ask Brain";
    btnGuide.addEventListener("click", () => {
      wm.setVisible("brain", true);
      if (brainPromptEl) {
        brainPromptEl.value = `Guide me through Step ${idx + 1} (${step.title}): ${step.guidance} [Tools: ${step.toolHint}; QA Gate: ${step.qaGate}]`;
        brainPromptEl.focus();
      }
    });

    const btnRunQa = document.createElement("button");
    btnRunQa.type = "button";
    btnRunQa.className = "btn btn-xs btn-accent";
    btnRunQa.textContent = "Run QA";
    btnRunQa.addEventListener("click", async () => {
      wm.setVisible("qa", true);
      await triggerQaGate(step.qaGate || "game_playtest", "", step.id);
    });

    const btnSubmitQa = document.createElement("button");
    btnSubmitQa.type = "button";
    btnSubmitQa.className = "btn btn-xs btn-primary";
    btnSubmitQa.textContent = step.status === "ready_for_qa" ? "Reopen" : "Submit QA";
    btnSubmitQa.addEventListener("click", async () => {
      if (!(await ensureAuthenticated())) return;
      const nextStatus = step.status === "ready_for_qa" ? "in_progress" : "ready_for_qa";
      try {
        const res = await studioFetch("/api/agent/actions/workflow_update_step", {
          method: "POST",
          body: JSON.stringify({ id: step.id, status: nextStatus })
        });
        const data = await res.json();
        if (data.ok && data.result) applyWorkspaceState(data.result);
      } catch {
        // ignore
      }
    });

    acts.append(btnGuide, btnSubmitQa, btnRunQa);
    meta.append(tool, acts);
    card.append(head, guide, meta);
    workflowStepsListEl.appendChild(card);
  });
}

// QA Gate Suite Window Controller
const qaLedgerTallyEl = document.getElementById("qa-ledger-tally");
const qaEnginesListEl = document.getElementById("qa-engines-list");
const qaGateSelectEl = document.getElementById("qa-gate-select");
const qaTargetInputEl = document.getElementById("qa-target-input");
const qaReceiptsListEl = document.getElementById("qa-receipts-list");
const btnQaRunGate = document.getElementById("btn-qa-run-gate");
const btnQaRunLane = document.getElementById("btn-qa-run-lane");

async function refreshQaStatus() {
  if (!qaEnginesListEl || !qaReceiptsListEl || !studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/qa/status");
    if (!res.ok) return;
    const data = await res.json();
    const qa = data.qa || {};
    const ledger = qa.ledger || { passedRuns: 0, failedRuns: 0, notRunRuns: 0, staleRuns: 0, recent: [] };
    if (qaLedgerTallyEl) {
      qaLedgerTallyEl.textContent = `${ledger.passedRuns || 0} Pass · ${ledger.failedRuns || 0} Fail · ${ledger.notRunRuns || 0} NotRun · ${ledger.staleRuns || 0} Stale`;
    }
    qaEnginesListEl.textContent = "";
    const ext = qa.externalEngines || {};
    const pills = [
      ["OS Sandbox", Boolean(qa.isolation?.available)],
      ["CDP Browser", Boolean(ext.browserCdp?.available)],
      ["Craft Anything", Boolean(ext.craftAnything?.available)],
      ["REA", Boolean(ext.rea?.available)],
      ["rust-anything", Boolean(ext.rustAnything?.available)],
      ["pixely CNN", Boolean(ext.pixely?.available)],
      ["Blender Manifold", Boolean(ext.blenderManifold?.available)],
      ["Aseprite Lua", Boolean(ext.asepriteLua?.available)]
    ];
    for (const [label, online] of pills) {
      const b = document.createElement("span");
      b.className = `fab-badge${online ? " online" : ""}`;
      b.textContent = `${label}: ${online ? "On" : "Off"}`;
      qaEnginesListEl.appendChild(b);
    }

    const VERDICT_CLASS = {
      PASS: "pass",
      FAIL: "fail",
      STALE: "stale",
      NOT_RUN: "not-run",
      NOT_APPLICABLE: "na"
    };

    qaReceiptsListEl.textContent = "";
    const recent = ledger.recent || [];
    if (recent.length === 0) {
      const empty = document.createElement("div");
      empty.className = "saved-layouts-empty";
      empty.textContent = "No QA gates run yet. Click Run Lane QA or Run QA on any workflow step.";
      qaReceiptsListEl.appendChild(empty);
    } else {
      for (const r of recent) {
        const verdict = String(r.verdict || (r.passed ? "PASS" : "FAIL")).toUpperCase();
        const verdictCls = VERDICT_CLASS[verdict] || "fail";
        const card = document.createElement("div");
        card.className = `qa-receipt-card ${verdictCls}`;
        card.dataset.verdict = verdict;
        const head = document.createElement("div");
        head.className = "qa-receipt-head";
        const left = document.createElement("span");
        const pill = document.createElement("span");
        pill.className = `qa-verdict-pill ${verdictCls}`;
        pill.textContent = verdict;
        left.append(pill, document.createTextNode(`${r.gate_id || r.gate}${r.stepId ? ` (step: ${r.stepId})` : ""}`));
        const right = document.createElement("span");
        right.textContent = (r.checked_at || r.ts || "").slice(11, 19);
        head.append(left, right);

        const sum = document.createElement("div");
        sum.textContent = r.summary || "";
        card.append(head, sum);

        if (Array.isArray(r.findings) && r.findings.length > 0) {
          const f = document.createElement("div");
          f.className = "qa-receipt-findings";
          f.textContent = r.findings.join(" | ");
          card.appendChild(f);
        }
        qaReceiptsListEl.appendChild(card);
      }
    }
  } catch {
    // ignore offline errors
  }
}

async function triggerQaGate(gate, targetPath = "", stepId = null) {
  if (!(await ensureAuthenticated())) return;
  try {
    const res = await studioFetch("/api/agent/actions/qa_run_gate", {
      method: "POST",
      body: JSON.stringify({
        gate,
        targetPath: targetPath || undefined,
        stepId: stepId || undefined
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      appendLog("error", `QA gate rejected: ${data.error || res.status}`);
    } else {
      const r = data.result;
      const v = String(r.verdict || "").toUpperCase();
      const logLevel = v === "PASS" || v === "NOT_APPLICABLE" ? "info" : v === "NOT_RUN" || v === "STALE" ? "warn" : "error";
      appendLog(logLevel, `QA [${r.gate_id || r.gate}]: ${r.verdict} — ${r.summary}`);
    }
    await refreshQaStatus();
    await refreshWorkspace();
  } catch (err) {
    appendLog("error", `QA gate error: ${err.message}`);
  }
}

if (btnQaRunGate) {
  btnQaRunGate.addEventListener("click", () => {
    triggerQaGate(qaGateSelectEl?.value || "game_playtest", qaTargetInputEl?.value.trim() || "");
  });
}

if (btnQaRunLane) {
  btnQaRunLane.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    try {
      const res = await studioFetch("/api/agent/actions/qa_run_lane_suite", {
        method: "POST",
        body: JSON.stringify({ targetPath: qaTargetInputEl?.value.trim() || undefined })
      });
      const data = await res.json();
      if (data.ok && data.result) {
        const r = data.result;
        appendLog(r.allPassed ? "info" : "error", `Lane QA [${r.lane}]: ${r.verdict} (${r.passedCount} pass, ${r.failedCount} fail, ${r.notRunCount || 0} not run)`);
      } else {
        appendLog("error", `Lane QA rejected: ${data.error || res.status}`);
      }
      await refreshQaStatus();
    } catch (err) {
      appendLog("error", `Lane QA error: ${err.message}`);
    }
  });
}

async function refreshWorkspace() {
  if (!studioAuth.authenticated) return;
  const seqAtStart = workspaceMutationSeq;
  try {
    const res = await studioFetch("/api/workspace");
    if (!res.ok) return;
    const data = await res.json();
    if (data.previewBaseUrl) {
      studioAuth.previewBaseUrl = data.previewBaseUrl;
      studioAuth.previewOrigin = data.previewOrigin || null;
    }
    if (seqAtStart === workspaceMutationSeq && data.workspace) {
      applyWorkspaceState(data.workspace);
    }
  } catch {
    // ignore offline errors
  }
}

if (workspaceLaneSelect) {
  workspaceLaneSelect.addEventListener("change", async () => {
    workspaceMutationSeq += 1;
    const lane = workspaceLaneSelect.value;
    if (studioAuth.authenticated) {
      try {
        const res = await studioFetch("/api/agent/actions/workspace_set", {
          method: "POST",
          body: JSON.stringify({ lane, resetSteps: true, switchViewport: true })
        });
        const data = await res.json();
        if (data.ok && data.result) {
          applyWorkspaceState(data.result);
          if (data.result.laneMeta?.defaultWindows) {
            wm.applyWorkspaceWindows(data.result.laneMeta.defaultWindows);
          }
          return;
        }
      } catch {
        // fall through to local switch
      }
    }
    const modeMap = { game: "game", "web-db": "web", "fab-3d": "model3d", "print-pod": "sheet2d", media: "media", "all-in-one": "wasm" };
    viewports.setMode(modeMap[lane] || "game", { emit: false });
  });
}

if (btnWorkflowApplyLayout) {
  btnWorkflowApplyLayout.addEventListener("click", () => {
    const wins = currentWorkspaceState?.laneMeta?.defaultWindows || ["scene", "assets", "inspector", "code", "workflow"];
    wm.applyWorkspaceWindows(wins);
  });
}

if (btnRefreshFabricators) {
  btnRefreshFabricators.addEventListener("click", () => refreshFabricators());
}
if (fleetLaneFilterEl) {
  fleetLaneFilterEl.addEventListener("change", () => renderFleetAppList());
}
if (fleetSearchInputEl) {
  fleetSearchInputEl.addEventListener("input", () => renderFleetAppList());
}
if (btnFleetPlan) {
  btnFleetPlan.addEventListener("click", () => runFleetInstall(true));
}
if (btnFleetInstall) {
  btnFleetInstall.addEventListener("click", () => runFleetInstall(false));
}

if (btnFabBuildCutscene) {
  btnFabBuildCutscene.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const title = fabCutsceneTitleEl?.value.trim() || world.scene.name || "GameCraft Trailer";
    const style = fabCutsceneStyleEl?.value || "cut_paper";
    const format = fabCutsceneFormatEl?.value || "16:9";
    try {
      const res = await studioFetch("/api/agent/actions/cutscene_build", {
        method: "POST",
        body: JSON.stringify({ title, style, format, useDesignPalette: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        appendLog("error", `Cutscene build failed: ${data.error || res.status}`);
      } else {
        appendLog("info", `Built cutscene "${data.result.id}" (${style}, ${format})`);
        if (fabCutsceneTitleEl) fabCutsceneTitleEl.value = "";
        await refreshFabricators();
      }
    } catch (err) {
      appendLog("error", `Cutscene build failed: ${err.message}`);
    }
  });
}

if (btnAgentSync) {
  btnAgentSync.addEventListener("click", async () => {
    if (studioAuth.authenticated && agentEventSource) {
      await logoutStudioSession();
      appendLog("info", "Studio session signed out.");
      return;
    }
    const entered = window.prompt("Enter Studio / Agent API Token (exchanged for HttpOnly cookie):", "");
    if (entered && entered.trim()) {
      await loginWithToken(entered.trim());
    }
  });
}

// --- Display, UI Size Adjustment & Terminal Theme Controller ---
const UI_PREFS_KEY = "gamecraft_ui_prefs_v1";
const btnUiSize = document.getElementById("btn-ui-size");
const uiSizeMenu = document.getElementById("ui-size-menu");
const btnCloseSizeMenu = document.getElementById("btn-close-size-menu");
const uiScaleLabelEl = document.getElementById("ui-scale-label");
const uiScaleSliderEl = document.getElementById("ui-scale-slider");
const uiScaleButtons = [...document.querySelectorAll(".ui-scale-btn")];
const uiThemeButtons = [...document.querySelectorAll(".ui-theme-btn")];

function loadUiPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(UI_PREFS_KEY) || "{}");
    const scale = Math.max(80, Math.min(140, Number(raw.scale) || 100));
    const theme = raw.theme === "classic" ? "classic" : "terminal";
    return { scale, theme };
  } catch {
    return { scale: 100, theme: "terminal" };
  }
}

function applyUiPrefs({ scale, theme }, persist = true) {
  const clamped = Math.max(80, Math.min(140, Math.round(Number(scale) || 100)));
  const cleanTheme = theme === "classic" ? "classic" : "terminal";
  document.documentElement.style.setProperty("--ui-scale", String(clamped / 100));
  document.body.classList.toggle("theme-terminal", cleanTheme === "terminal");
  document.body.classList.toggle("theme-classic", cleanTheme === "classic");
  if (uiScaleLabelEl) uiScaleLabelEl.textContent = `${clamped}%`;
  if (uiScaleSliderEl) uiScaleSliderEl.value = String(clamped);
  for (const b of uiScaleButtons) {
    b.classList.toggle("active", Number(b.getAttribute("data-ui-scale")) === clamped);
  }
  for (const b of uiThemeButtons) {
    b.classList.toggle("active", b.getAttribute("data-ui-theme") === cleanTheme);
  }
  if (persist) {
    try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ scale: clamped, theme: cleanTheme })); } catch { /* ignore */ }
  }
  resizeCanvas();
}

let uiPrefs = loadUiPrefs();
applyUiPrefs(uiPrefs, false);

if (btnUiSize && uiSizeMenu) {
  btnUiSize.addEventListener("click", (e) => {
    e.stopPropagation();
    windowsMenu?.classList.add("hidden");
    document.getElementById("rec-menu")?.classList.add("hidden");
    uiSizeMenu.classList.toggle("hidden");
  });
}
if (btnCloseSizeMenu && uiSizeMenu) {
  btnCloseSizeMenu.addEventListener("click", () => uiSizeMenu.classList.add("hidden"));
}
document.addEventListener("pointerdown", (e) => {
  if (uiSizeMenu && !uiSizeMenu.classList.contains("hidden") && !uiSizeMenu.contains(e.target) && e.target !== btnUiSize) {
    uiSizeMenu.classList.add("hidden");
  }
});
for (const b of uiScaleButtons) {
  b.addEventListener("click", () => {
    uiPrefs = { ...uiPrefs, scale: Number(b.getAttribute("data-ui-scale")) || 100 };
    applyUiPrefs(uiPrefs);
  });
}
if (uiScaleSliderEl) {
  uiScaleSliderEl.addEventListener("input", () => {
    uiPrefs = { ...uiPrefs, scale: Number(uiScaleSliderEl.value) || 100 };
    applyUiPrefs(uiPrefs);
  });
}
for (const b of uiThemeButtons) {
  b.addEventListener("click", () => {
    uiPrefs = { ...uiPrefs, theme: b.getAttribute("data-ui-theme") || "terminal" };
    applyUiPrefs(uiPrefs);
  });
}

// --- Studio Recorder & 3D -> 2D Photoshoot UI Controller ---
const recorderUi = initRecorderUi({
  studioFetch,
  ensureAuthenticated,
  getViewports: () => viewports,
  getStageCanvas: () => canvas,
  onAssetImported: async () => {
    try {
      const res = await studioFetch("/api/assets");
      if (res.ok) {
        const data = await res.json();
        loadedAssets = data.assets || [];
        renderAllPanels();
      }
    } catch {
      // ignore
    }
  }
});

// --- Parametric Shape Kit & Post-Download Open Stock Controller ---
const shapeKindSelectEl = document.getElementById("shape-kind-select");
const shapeIdSelectEl = document.getElementById("shape-id-select");
const btnShapeGenerate = document.getElementById("btn-shape-generate");
const btnShapePhotoshoot = document.getElementById("btn-shape-photoshoot");
const shapeStockStatusEl = document.getElementById("shape-stock-status");
const stockLinksListEl = document.getElementById("stock-links-list");
const SHAPE_PRESETS_UI = {
  "2d": [
    ["shield", "Shield"], ["star", "Star"], ["hex_tile", "Hex Tile"], ["badge", "Badge"],
    ["arrow", "Arrow"], ["speech_bubble", "Speech Bubble"], ["card_frame", "Card Frame"],
    ["button_pill", "Pill Button"], ["crosshair", "Crosshair"], ["gear_2d", "2D Cog"],
    ["diamond", "Diamond"], ["banner", "Banner"]
  ],
  "3d": [
    ["gear", "Spur Gear"], ["box", "Box / Crate"], ["cylinder", "Cylinder"], ["cone", "Cone"],
    ["pyramid", "Pyramid"], ["sphere", "UV Sphere"], ["torus", "Torus"],
    ["column", "Fluted Column"], ["pedestal", "Pedestal"], ["wall_panel", "Wall Panel"]
  ]
};
let lastGenerated3dArtifact = "";

function populateShapeOptions() {
  if (!shapeIdSelectEl) return;
  const kind = shapeKindSelectEl?.value === "3d" ? "3d" : "2d";
  const items = SHAPE_PRESETS_UI[kind] || [];
  shapeIdSelectEl.textContent = "";
  for (const [id, label] of items) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = label;
    shapeIdSelectEl.appendChild(opt);
  }
}
if (shapeKindSelectEl) {
  shapeKindSelectEl.addEventListener("change", populateShapeOptions);
  populateShapeOptions();
}

async function refreshStockCatalogUi() {
  if (!stockLinksListEl || !studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/stock/catalog");
    if (!res.ok) return;
    const data = await res.json();
    const cat = data.stock;
    if (!cat) return;
    stockLinksListEl.textContent = "";
    for (const src of cat.sources || []) {
      const row = document.createElement("div");
      row.className = "stock-source-row";
      const lbl = document.createElement("span");
      lbl.textContent = `${src.name}`;
      lbl.title = `${src.license} — ${src.notes}`;
      const a = document.createElement("a");
      a.href = src.homepage;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Stock ↗";
      row.append(lbl, a);
      stockLinksListEl.appendChild(row);
    }
    if (shapeStockStatusEl && cat.localPackCount > 0) {
      shapeStockStatusEl.textContent = `${cat.localPackCount} local pack(s) · ${cat.localFileCount} file(s) filed in .gamecraft-tools/packs/`;
    }
  } catch {
    // ignore
  }
}

if (btnShapeGenerate) {
  btnShapeGenerate.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const kind = shapeKindSelectEl?.value === "3d" ? "3d" : "2d";
    const shape = shapeIdSelectEl?.value || (kind === "3d" ? "gear" : "shield");
    if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Generating ${kind.toUpperCase()} ${shape}...`;
    try {
      const res = await studioFetch("/api/agent/actions/shape_generate", {
        method: "POST",
        body: JSON.stringify({ kind, shape, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      const r = data.result || {};
      if (kind === "3d") {
        lastGenerated3dArtifact = r.filename || "";
        if (shapeStockStatusEl) {
          shapeStockStatusEl.textContent = `Generated ${r.filename} (${r.triangleCount} tris, watertight STL). Click 3D→2D to shoot sprites!`;
        }
      } else {
        const aRes = await studioFetch("/api/assets");
        if (aRes.ok) {
          loadedAssets = (await aRes.json()).assets || [];
          renderAllPanels();
        }
        if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Generated & imported ${r.filename} into Assets.`;
      }
    } catch (err) {
      if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Error: ${err.message}`;
    }
  });
}

if (btnShapePhotoshoot) {
  btnShapePhotoshoot.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    try {
      const selected3dShape = shapeKindSelectEl?.value === "3d" ? (shapeIdSelectEl?.value || "gear") : "";
      if (!lastGenerated3dArtifact || (selected3dShape && !lastGenerated3dArtifact.includes(selected3dShape))) {
        const shape = selected3dShape || "gear";
        const gRes = await studioFetch("/api/agent/actions/shape_generate", {
          method: "POST",
          body: JSON.stringify({ kind: "3d", shape })
        });
        const gData = await gRes.json();
        if (!gRes.ok || !gData.ok) {
          if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Error: ${gData.error || gRes.status}`;
          showToast(`Shape error: ${gData.error || gRes.status}`, { isError: true });
          return;
        }
        lastGenerated3dArtifact = gData.result?.filename || "";
      }
      if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Shooting 8 headless 3D→2D angles of ${lastGenerated3dArtifact}...`;
      const res = await studioFetch("/api/agent/actions/photoshoot_render", {
        method: "POST",
        body: JSON.stringify({ artifact: lastGenerated3dArtifact, angles: 8, width: 256, height: 256, importHeroToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Photoshoot error: ${data.error || res.status}`;
        showToast(`Photoshoot error: ${data.error || res.status}`, { isError: true });
        return;
      }
      const aRes = await studioFetch("/api/assets");
      if (aRes.ok) {
        loadedAssets = (await aRes.json()).assets || [];
        renderAllPanels();
      }
      const r = data.result || {};
      if (shapeStockStatusEl) {
        shapeStockStatusEl.textContent = `Shot ${r.frameCount} PNGs + spritesheet + SRT (${r.backend}); hero imported to Assets!`;
      }
      showToast(`Shot ${r.frameCount} PNGs + spritesheet + SRT → Assets!`, { copyValue: r.dir || "" });
    } catch (err) {
      if (shapeStockStatusEl) shapeStockStatusEl.textContent = `Photoshoot error: ${err.message}`;
      showToast(`Photoshoot error: ${err.message}`, { isError: true });
    }
  });
}

// --- External Game Engines (Godot 4 MIT & Unity) Export Controller ---
const btnExportGodot = document.getElementById("btn-export-godot");
const btnExportUnity = document.getElementById("btn-export-unity");
const btnMenuExportGodot = document.getElementById("btn-menu-export-godot");
const btnMenuExportUnity = document.getElementById("btn-menu-export-unity");
const engineBridgeStatusEl = document.getElementById("engine-bridge-status");

async function runExternalEngineExport(engineAction, label) {
  exportMenuEl?.classList.add("hidden");
  if (!(await ensureAuthenticated())) return;
  if (engineBridgeStatusEl) engineBridgeStatusEl.textContent = `Exporting scene + sprites + 3D artifacts for ${label}...`;
  try {
    if (studioAuth.role === "admin" || studioAuth.role === "builder") {
      await studioFetch("/api/agent/actions/set_scene", {
        method: "POST",
        body: JSON.stringify({ scene: world.toJSON(), source: "studio" })
      });
    }
    const res = await studioFetch(`/api/agent/actions/${engineAction}`, {
      method: "POST",
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      const msg = `Export error: ${data.error || res.status}`;
      if (engineBridgeStatusEl) engineBridgeStatusEl.textContent = msg;
      showToast(msg, { isError: true });
      return;
    }
    const r = data.result || {};
    const msg = `${label} exported (${r.entityCount || 0} entities) → ${r.dir}`;
    if (engineBridgeStatusEl) {
      engineBridgeStatusEl.textContent = `Exported ${r.entityCount || 0} entities (+${r.assets?.sprites?.length || 0} sprites, ${r.assets?.models?.length || 0} 3D) -> ${r.dir}`;
    }
    showToast(msg, { copyValue: r.dir || "", durationMs: 7000 });
  } catch (err) {
    if (engineBridgeStatusEl) engineBridgeStatusEl.textContent = `Export error: ${err.message}`;
    showToast(`Export error: ${err.message}`, { isError: true });
  }
}

if (btnExportGodot) {
  btnExportGodot.addEventListener("click", () => runExternalEngineExport("engine_export_godot", "Godot 4"));
}
if (btnExportUnity) {
  btnExportUnity.addEventListener("click", () => runExternalEngineExport("engine_export_unity", "Unity"));
}
if (btnMenuExportGodot) {
  btnMenuExportGodot.addEventListener("click", () => runExternalEngineExport("engine_export_godot", "Godot 4"));
}
if (btnMenuExportUnity) {
  btnMenuExportUnity.addEventListener("click", () => runExternalEngineExport("engine_export_unity", "Unity"));
}

// --- 1-Click Quick-Start Modal Controller ---
const quickstartModalEl = document.getElementById("quickstart-modal");
const btnQuickstart = document.getElementById("btn-quickstart");
const btnQuickstartClose = document.getElementById("btn-quickstart-close");

function closeQuickstartModal() {
  quickstartModalEl?.classList.add("hidden");
}

btnQuickstart?.addEventListener("click", () => {
  windowsMenu?.classList.add("hidden");
  exportMenuEl?.classList.add("hidden");
  document.getElementById("ui-size-menu")?.classList.add("hidden");
  document.getElementById("rec-menu")?.classList.add("hidden");
  quickstartModalEl?.classList.remove("hidden");
});
btnQuickstartClose?.addEventListener("click", closeQuickstartModal);
quickstartModalEl?.addEventListener("click", (e) => {
  if (e.target === quickstartModalEl) closeQuickstartModal();
});

for (const tile of document.querySelectorAll(".quickstart-tile")) {
  tile.addEventListener("click", async () => {
    const mode = tile.getAttribute("data-qs");
    closeQuickstartModal();
    if (!(await ensureAuthenticated())) return;
    if (mode === "play-platformer") {
      viewports.setMode("game", { emit: false });
      const tpl = getTemplate("platformer");
      if (tpl) {
        loop.reset();
        world.loadScene(tpl);
        renderAllPanels();
        updateHud();
      }
      await startSandboxedPlay({ syncScene: true });
      showToast("Platformer live! Use WASD / Arrows + Space to play.");
    } else if (mode === "forge-dungeon") {
      viewports.setMode("game", { emit: false });
      showToast("Forging hero sprite + solvable dungeon map...");
      const seed = Math.floor(Math.random() * 99999);
      await studioFetch("/api/agent/actions/proc_sprite", {
        method: "POST",
        body: JSON.stringify({ archetype: "hero", palette: "emerald", seed, scale: 3, frames: 4, importToAssets: true })
      });
      const res = await studioFetch("/api/agent/actions/proc_map", {
        method: "POST",
        body: JSON.stringify({ mode: "dungeon", width: 24, height: 15, seed, applyToScene: true })
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        await refreshAssetsList();
        await fetchLiveAgentScene();
        await startSandboxedPlay({ syncScene: false });
        showToast("Solvable dungeon forged & live! Move with WASD / Arrows.");
      } else {
        showToast(`Forge error: ${data.error || res.status}`, { isError: true });
      }
    } else if (mode === "web-sqlite") {
      if (workspaceLaneSelect) workspaceLaneSelect.value = "web-db";
      await studioFetch("/api/agent/actions/workspace_set", {
        method: "POST",
        body: JSON.stringify({ lane: "web-db" })
      });
      await refreshWorkspace();
      viewports.setMode("web", { emit: false });
      showToast("Switched to Web + SQLite lane (360/720/1280 preview + live SQL).");
    } else if (mode === "shape-photoshoot") {
      showToast("Generating watertight 3D gear STL + 8-angle 2D sprite photoshoot...");
      const gRes = await studioFetch("/api/agent/actions/shape_generate", {
        method: "POST",
        body: JSON.stringify({ kind: "3d", shape: "gear" })
      });
      const gData = await gRes.json();
      if (gRes.ok && gData.ok && gData.result?.filename) {
        lastGenerated3dArtifact = gData.result.filename;
        const pRes = await studioFetch("/api/agent/actions/photoshoot_render", {
          method: "POST",
          body: JSON.stringify({ artifact: lastGenerated3dArtifact, angles: 8, width: 256, height: 256, importHeroToAssets: true })
        });
        const pData = await pRes.json();
        if (pRes.ok && pData.ok) {
          await refreshAssetsList();
          wm.setVisible("assets", true);
          showToast(`Shot ${pData.result?.frameCount || 8} angles + spritesheet + SRT -> Assets!`, { copyValue: pData.result?.dir || "" });
        }
      }
    }
  });
}

// --- Procedural Forge (Sprites, WAV SFX, Seamless Textures, Maps) & MIT Addons Controller ---
const procSpriteArchEl = document.getElementById("proc-sprite-arch");
const procSpritePalEl = document.getElementById("proc-sprite-pal");
const btnProcSprite = document.getElementById("btn-proc-sprite");
const procSfxPresetEl = document.getElementById("proc-sfx-preset");
const btnProcSfx = document.getElementById("btn-proc-sfx");
const procTexStyleEl = document.getElementById("proc-tex-style");
const btnProcTex = document.getElementById("btn-proc-tex");
const procMapModeEl = document.getElementById("proc-map-mode");
const btnProcMap = document.getElementById("btn-proc-map");
const procForgeStatusEl = document.getElementById("proc-forge-status");
const procAddonsListEl = document.getElementById("proc-addons-list");

async function refreshAssetsList() {
  try {
    const aRes = await studioFetch("/api/assets");
    if (aRes.ok) {
      loadedAssets = (await aRes.json()).assets || [];
      renderAllPanels();
    }
  } catch {
    // ignore
  }
}

async function refreshProcAddonsUi() {
  if (!procAddonsListEl || !studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/addons/catalog");
    if (!res.ok) return;
    const data = await res.json();
    const addons = data.addons || [];
    procAddonsListEl.textContent = "";
    for (const ad of addons) {
      const row = document.createElement("div");
      row.className = "stock-source-row";
      const lbl = document.createElement("span");
      lbl.textContent = `${ad.name} (${ad.license})`;
      lbl.title = `${ad.targetEngine} — ${ad.notes}`;
      const a = document.createElement("a");
      a.href = ad.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = ad.id === "spritebooth" && data.spritebooth?.detected ? "Local ✓" : "Get ↗";
      row.append(lbl, a);
      procAddonsListEl.appendChild(row);
    }
  } catch {
    // ignore
  }
}

if (btnProcSprite) {
  btnProcSprite.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const archetype = procSpriteArchEl?.value || "hero";
    const palette = procSpritePalEl?.value || "emerald";
    const seed = Math.floor(Math.random() * 99999);
    if (procForgeStatusEl) procForgeStatusEl.textContent = `Forging ${archetype} (${palette}, seed ${seed})...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_sprite", {
        method: "POST",
        body: JSON.stringify({ archetype, palette, seed, scale: 3, frames: 4, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      await refreshAssetsList();
      if (procForgeStatusEl) {
        procForgeStatusEl.textContent = `Forged ${data.result?.heroFile} + 4-frame sheet (seed ${data.result?.seed}) -> Assets.`;
      }
    } catch (err) {
      if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${err.message}`;
    }
  });
}

if (btnProcSfx) {
  btnProcSfx.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const preset = procSfxPresetEl?.value || "coin";
    const seed = Math.floor(Math.random() * 99999);
    if (procForgeStatusEl) procForgeStatusEl.textContent = `Synthesizing ${preset}.wav...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_sfx", {
        method: "POST",
        body: JSON.stringify({ preset, seed, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      await refreshAssetsList();
      if (procForgeStatusEl) {
        procForgeStatusEl.textContent = `Synthesized ${data.result?.filename} (${data.result?.bytes} B WAV) -> Audio Assets.`;
      }
    } catch (err) {
      if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${err.message}`;
    }
  });
}

const vstPresetEl = document.getElementById("vst-preset");
const btnVstRender = document.getElementById("btn-vst-render");
const vstPluginEl = document.getElementById("vst-plugin");
let vstPluginsLoaded = false;

// Fill the instrument picker from vst_list: installed synths from the plugin
// catalog, never "held" ones (e.g. OB-Xd while its licence is unresolved).
async function refreshVstPlugins() {
  if (vstPluginsLoaded || !vstPluginEl) return;
  if (!(await ensureAuthenticated())) return;
  try {
    const res = await studioFetch("/api/agent/actions/vst_list", { method: "POST", body: "{}" });
    const data = await res.json();
    if (!res.ok || !data.ok) return;
    const synths = (data.result.plugins || []).filter((p) => p.catalog && p.catalog.kind === "synth" && p.catalog.status !== "held");
    if (!synths.length) return;
    const current = vstPluginEl.value;
    vstPluginEl.textContent = "";
    for (const p of synths) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.catalog.status === "user_install" ? `${p.catalog.name} (user install)` : p.catalog.name;
      vstPluginEl.appendChild(opt);
    }
    if ([...vstPluginEl.options].some((o) => o.value === current)) vstPluginEl.value = current;
    vstPluginsLoaded = true;
  } catch {
    /* keep the static Surge XT option */
  }
}
vstPluginEl?.addEventListener("focus", refreshVstPlugins);
vstPluginEl?.addEventListener("pointerdown", refreshVstPlugins);
const VST_DEMO_NOTES = {
  bass: [{ note: 36, start: 0, duration: 0.8 }],
  pad: [{ note: 60, start: 0, duration: 2.5 }, { note: 64, start: 0, duration: 2.5 }, { note: 67, start: 0, duration: 2.5 }],
  lead: [{ note: 72, start: 0, duration: 0.3 }, { note: 76, start: 0.3, duration: 0.3 }, { note: 79, start: 0.6, duration: 0.6 }],
  pluck: [{ note: 64, start: 0, duration: 0.25 }],
  init: [{ note: 60, start: 0, duration: 1 }]
};

if (btnVstRender) {
  btnVstRender.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const preset = vstPresetEl?.value || "pluck";
    const plugin = vstPluginEl?.value || "Surge XT";
    const isSurge = plugin === "Surge XT";
    if (procForgeStatusEl) procForgeStatusEl.textContent = `Rendering ${plugin}${isSurge ? ` ${preset}` : ""} on the box...`;
    try {
      const res = await studioFetch("/api/agent/actions/vst_render", {
        method: "POST",
        // Surge voices are parameter presets; other synths play the same notes on their init patch.
        body: JSON.stringify({ plugin, ...(isSurge ? { preset } : {}), notes: VST_DEMO_NOTES[preset] || VST_DEMO_NOTES.init, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      await refreshAssetsList();
      const r = data.result || {};
      if (procForgeStatusEl) {
        const warn = (r.warnings || []).length ? ` Note: ${r.warnings.join("; ")}` : "";
        procForgeStatusEl.textContent = `VST ${r.filename} (${r.durationSec}s, peak ${r.peakDbfs} dBFS) -> Audio Assets.${warn}`;
      }
    } catch (err) {
      if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${err.message}`;
    }
  });
}

if (btnProcTex) {
  btnProcTex.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const style = procTexStyleEl?.value || "stone";
    const seed = Math.floor(Math.random() * 99999);
    if (procForgeStatusEl) procForgeStatusEl.textContent = `Generating seamless ${style} tile + normal map...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_texture", {
        method: "POST",
        body: JSON.stringify({ style, size: 128, seed, includeNormalMap: true, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      await refreshAssetsList();
      if (procForgeStatusEl) {
        procForgeStatusEl.textContent = `Generated ${data.result?.albedoFile} + ${data.result?.normalFile} -> Assets.`;
      }
    } catch (err) {
      if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${err.message}`;
    }
  });
}

if (btnProcMap) {
  btnProcMap.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const mode = procMapModeEl?.value || "dungeon";
    const seed = Math.floor(Math.random() * 99999);
    if (procForgeStatusEl) procForgeStatusEl.textContent = `Generating solvable ${mode} map (seed ${seed})...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_map", {
        method: "POST",
        body: JSON.stringify({ mode, width: 28, height: 16, seed, applyToScene: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${data.error || res.status}`;
        return;
      }
      await fetchLiveAgentScene();
      const r = data.result || {};
      const msg = `Spawned solvable ${r.mode} (${r.appliedSceneEntities} entities, BFS path ${r.shortestPathLength} steps). Hit Play!`;
      if (procForgeStatusEl) {
        procForgeStatusEl.textContent = msg;
      }
      showToast(msg);
    } catch (err) {
      if (procForgeStatusEl) procForgeStatusEl.textContent = `Error: ${err.message}`;
      showToast(`Map forge error: ${err.message}`, { isError: true });
    }
  });
}

// --- Voxel World, Terrain, Biomes & 3D Prop Forge Controller ---
const voxelBiomeSelectEl = document.getElementById("voxel-biome-select");
const btnVoxelTerrain = document.getElementById("btn-voxel-terrain");
const voxelArchSelectEl = document.getElementById("voxel-arch-select");
const btnVoxelProp = document.getElementById("btn-voxel-prop");
const voxelForgeStatusEl = document.getElementById("voxel-forge-status");

if (btnVoxelTerrain) {
  btnVoxelTerrain.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const biome = voxelBiomeSelectEl?.value || "world_mosaic";
    const seed = Math.floor(Math.random() * 99999);
    if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = `Forging ${biome} 3D voxel terrain (seed ${seed})...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_voxel_terrain", {
        method: "POST",
        body: JSON.stringify({ biome, width: 28, height: 22, depth: 28, seed, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const msg = `Voxel terrain error: ${data.error || res.status}`;
        if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = msg;
        showToast(msg, { isError: true });
        return;
      }
      await refreshAssetsList();
      const r = data.result || {};
      const msg = `Forged ${r.biome} (${r.voxelCount} voxels, ${r.glbTriangles} tris, -${r.greedyReductionPct}% greedy) -> ${r.glbFile} / ${r.stlFile} / ${r.voxFile}`;
      if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = msg;
      showToast(msg, { copyText: r.glbPath || r.stlPath || "" });
    } catch (err) {
      if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = `Error: ${err.message}`;
      showToast(`Voxel terrain error: ${err.message}`, { isError: true });
    }
  });
}

if (btnVoxelProp) {
  btnVoxelProp.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    const archetype = voxelArchSelectEl?.value || "castle_tower";
    const seed = Math.floor(Math.random() * 99999);
    if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = `Forging voxel ${archetype} (seed ${seed})...`;
    try {
      const res = await studioFetch("/api/agent/actions/proc_voxel", {
        method: "POST",
        body: JSON.stringify({ archetype, size: 18, seed, importToAssets: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const msg = `Voxel prop error: ${data.error || res.status}`;
        if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = msg;
        showToast(msg, { isError: true });
        return;
      }
      await refreshAssetsList();
      const r = data.result || {};
      const msg = `Forged ${r.archetype} (${r.voxelCount} voxels, ${r.glbTriangles} tris, -${r.greedyReductionPct}% greedy) -> ${r.glbFile} / ${r.stlFile} / ${r.voxFile}`;
      if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = msg;
      showToast(msg, { copyText: r.glbPath || r.stlPath || "" });
    } catch (err) {
      if (voxelForgeStatusEl) voxelForgeStatusEl.textContent = `Error: ${err.message}`;
      showToast(`Voxel prop error: ${err.message}`, { isError: true });
    }
  });
}

// --- Clean Data Factory UI Controller ---
const dfStatusBadgeEl = document.getElementById("df-status-badge");
const btnDfRecord = document.getElementById("btn-df-record");
const btnDfExport = document.getElementById("btn-df-export");
const dfLogEl = document.getElementById("df-log");
let dfRecording = false;

function renderDataFactoryStatus(st) {
  if (!st) return;
  dfRecording = Boolean(st.recording);
  if (dfStatusBadgeEl) {
    dfStatusBadgeEl.textContent = `${st.totalEpisodes || 0} ep · ${st.passedEpisodes || 0} PASS · ${st.repairPairs || 0} repairs`;
    dfStatusBadgeEl.classList.toggle("online", dfRecording || (st.passedEpisodes || 0) > 0);
  }
  if (btnDfRecord) {
    btnDfRecord.textContent = dfRecording ? "Stop & Save Ep" : "Record Session";
    btnDfRecord.classList.toggle("btn-danger", dfRecording);
    btnDfRecord.classList.toggle("btn-primary", !dfRecording);
  }
}

async function refreshDataFactoryStatus() {
  if (!studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/data-factory/status");
    if (!res.ok) return;
    const data = await res.json();
    renderDataFactoryStatus(data.dataFactory);
  } catch {
    // ignore
  }
}

if (btnDfRecord) {
  btnDfRecord.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    try {
      const mode = dfRecording ? "stop" : "start";
      const goal = brainPromptEl?.value.trim() || `Interactive ${workspaceLaneSelect?.value || "game"} session`;
      const res = await studioFetch("/api/agent/actions/data_factory_record", {
        method: "POST",
        body: JSON.stringify({ mode, goal })
      });
      const data = await res.json();
      if (dfLogEl) {
        dfLogEl.classList.remove("hidden");
        dfLogEl.textContent = data.ok
          ? (mode === "start"
              ? `Recording episode ${data.result?.episode_id} (scrubbed & QA-linked)...`
              : `Saved episode ${data.result?.episode?.episode_id} (${data.result?.episode?.final_verdict}, ${data.result?.episode?.total_calls} calls).`)
          : `Error: ${data.error || res.status}`;
      }
      await refreshDataFactoryStatus();
    } catch (err) {
      if (dfLogEl) {
        dfLogEl.classList.remove("hidden");
        dfLogEl.textContent = `Error: ${err.message}`;
      }
    }
  });
}

if (btnDfExport) {
  btnDfExport.addEventListener("click", async () => {
    if (!(await ensureAuthenticated())) return;
    if (dfLogEl) {
      dfLogEl.classList.remove("hidden");
      dfLogEl.textContent = "Packaging clean SHA-256 verified SFT + DPO + Skills bundle...";
    }
    try {
      const res = await studioFetch("/api/agent/actions/data_factory_export", {
        method: "POST",
        body: JSON.stringify({ includeSkills: true, requirePass: true })
      });
      const data = await res.json();
      if (dfLogEl) {
        const c = data.result?.manifest?.counts;
        dfLogEl.textContent = data.ok
          ? `Packaged ${data.result?.bundleName}: ${c?.sft_pass_records || 0} SFT PASS, ${c?.dpo_repair_pairs || 0} DPO repairs, ${c?.skills_distilled || 0} skills (+SHA256SUMS.txt).`
          : `Error: ${data.error || res.status}`;
      }
      await refreshDataFactoryStatus();
    } catch (err) {
      if (dfLogEl) dfLogEl.textContent = `Error: ${err.message}`;
    }
  });
}

async function hydrateAuthenticatedData() {
  if (!studioAuth.authenticated) return;
  try {
    const res = await studioFetch("/api/assets");
    if (res.ok) {
      const data = await res.json();
      loadedAssets = data.assets || [];
    }
  } catch {
    // ignore
  }
  try {
    const res = await studioFetch("/api/initial-project");
    if (res.ok) {
      const data = await res.json();
      if (data.scene) {
        world.loadScene(data.scene);
      }
    }
  } catch {
    // ignore
  }
  selectedId = world.entities[world.entities.length - 1]?.id || null;
  renderAllPanels();
  await Promise.all([
    refreshFabricators(),
    refreshWorkspace(),
    refreshQaStatus(),
    refreshDataFactoryStatus(),
    recorderUi?.refreshStatus?.(),
    refreshStockCatalogUi(),
    refreshProcAddonsUi()
  ]);
}

// Initial load
async function init() {
  resizeCanvas();
  selectedId = world.entities[world.entities.length - 1]?.id || null;
  initWindows();
  renderAllPanels();

  try {
    const res = await studioFetch("/api/auth/status");
    if (res.ok) {
      const data = await res.json();
      if (data.authenticated) {
        studioAuth = {
          authenticated: true,
          role: data.role || null,
          previewOrigin: data.previewOrigin || null,
          previewBaseUrl: data.previewBaseUrl || null
        };
        connectAgentSync();
        await hydrateAuthenticatedData();
      } else {
        setSyncUiState(false);
      }
    }
  } catch {
    setSyncUiState(false);
  }

  loop.startRenderLoop(() => ({
    ctx,
    width: canvas.width,
    height: canvas.height,
    selectedId
  }));
}

init();
