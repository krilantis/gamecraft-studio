export const SCENE_VERSION = 1;

export function cloneData(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

export function createDefaultTransform(overrides = {}) {
  return {
    x: 0,
    y: 0,
    w: 32,
    h: 32,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    z: 0,
    ...overrides
  };
}

export function createDefaultSprite(overrides = {}) {
  return {
    kind: "rect",
    color: "#4ade80",
    text: "",
    src: "",
    frame: 0,
    frameW: 0,
    frameH: 0,
    flipX: false,
    shadow: false,
    ...overrides
  };
}

export function createDefaultPhysics(overrides = {}) {
  return {
    vx: 0,
    vy: 0,
    gravityScale: 1,
    bounce: 0,
    friction: 0.82,
    isStatic: false,
    grounded: false,
    ...overrides
  };
}

export function createDefaultCollider(overrides = {}) {
  return {
    type: "aabb",
    solid: true,
    trigger: false,
    tag: "",
    ...overrides
  };
}

export function normalizeEntity(raw = {}, fallbackIndex = 0) {
  const id = typeof raw.id === "string" && raw.id.trim()
    ? raw.id.trim()
    : `ent_${fallbackIndex}_${Math.random().toString(36).slice(2, 7)}`;

  const entity = {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : `Entity ${fallbackIndex + 1}`,
    active: raw.active !== false,
    transform: createDefaultTransform(raw.transform || {})
  };

  if (raw.sprite) {
    entity.sprite = createDefaultSprite(raw.sprite);
  }
  if (raw.physics) {
    entity.physics = createDefaultPhysics(raw.physics);
  }
  if (raw.collider) {
    entity.collider = createDefaultCollider(raw.collider);
  }
  if (raw.script) {
    entity.script = {
      code: typeof raw.script.code === "string" ? raw.script.code : ""
    };
  }
  if (raw.light) {
    entity.light = {
      color: typeof raw.light.color === "string" ? raw.light.color : "#fde047",
      radius: Number.isFinite(raw.light.radius) ? raw.light.radius : 140,
      intensity: Number.isFinite(raw.light.intensity) ? raw.light.intensity : 0.45
    };
  }

  return entity;
}

export function normalizeScene(raw = {}) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Scene must be a JSON object");
  }

  const cameraRaw = raw.camera && typeof raw.camera === "object" ? raw.camera : {};
  const boundsRaw = cameraRaw.bounds && typeof cameraRaw.bounds === "object"
    ? {
        minX: Number(cameraRaw.bounds.minX ?? 0),
        minY: Number(cameraRaw.bounds.minY ?? 0),
        maxX: Number(cameraRaw.bounds.maxX ?? 1600),
        maxY: Number(cameraRaw.bounds.maxY ?? 900)
      }
    : null;

  const entities = Array.isArray(raw.entities)
    ? raw.entities.map((ent, idx) => normalizeEntity(ent, idx))
    : [];

  const assets = Array.isArray(raw.assets)
    ? raw.assets
        .filter((a) => a && typeof a === "object" && typeof a.src === "string")
        .map((a, idx) => ({
          id: typeof a.id === "string" && a.id ? a.id : `asset_${idx}`,
          name: typeof a.name === "string" && a.name ? a.name : `Asset ${idx + 1}`,
          kind: typeof a.kind === "string" && a.kind ? a.kind : "svg",
          src: a.src
        }))
    : [];

  return {
    version: SCENE_VERSION,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : "Untitled Scene",
    mode25d: Boolean(raw.mode25d),
    gravityY: Number.isFinite(Number(raw.gravityY)) ? Number(raw.gravityY) : 980,
    bgColor: typeof raw.bgColor === "string" && raw.bgColor ? raw.bgColor : "#161922",
    camera: {
      targetId: typeof cameraRaw.targetId === "string" ? cameraRaw.targetId : "",
      x: Number.isFinite(Number(cameraRaw.x)) ? Number(cameraRaw.x) : 0,
      y: Number.isFinite(Number(cameraRaw.y)) ? Number(cameraRaw.y) : 0,
      zoom: Number.isFinite(Number(cameraRaw.zoom)) && Number(cameraRaw.zoom) > 0 ? Number(cameraRaw.zoom) : 1,
      bounds: boundsRaw
    },
    assets,
    entities
  };
}

export function validateScene(scene) {
  const errors = [];
  if (!scene || typeof scene !== "object") {
    return { valid: false, errors: ["Scene is not an object"] };
  }
  if (!Array.isArray(scene.entities)) {
    errors.push("scene.entities must be an array");
  } else {
    const seenIds = new Set();
    for (let i = 0; i < scene.entities.length; i++) {
      const ent = scene.entities[i];
      if (!ent || typeof ent !== "object") {
        errors.push(`entities[${i}] must be an object`);
        continue;
      }
      if (!ent.id || typeof ent.id !== "string") {
        errors.push(`entities[${i}] missing string id`);
      } else if (seenIds.has(ent.id)) {
        errors.push(`duplicate entity id: ${ent.id}`);
      } else {
        seenIds.add(ent.id);
      }
      if (!ent.transform || typeof ent.transform !== "object") {
        errors.push(`entities[${i}] missing transform`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
