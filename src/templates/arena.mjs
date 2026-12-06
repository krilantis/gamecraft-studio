export function createArenaTemplate() {
  return {
    version: 1,
    name: "Top-Down Arena",
    mode25d: true,
    gravityY: 0,
    bgColor: "#181825",
    camera: {
      targetId: "hero",
      x: 0,
      y: 0,
      zoom: 1,
      bounds: { minX: 0, minY: 0, maxX: 960, maxY: 640 }
    },
    assets: [],
    entities: [
      {
        id: "wall_top",
        name: "North Wall",
        active: true,
        transform: { x: 0, y: 0, w: 960, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
        sprite: { kind: "rect", color: "#313244", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      },
      {
        id: "wall_bottom",
        name: "South Wall",
        active: true,
        transform: { x: 0, y: 612, w: 960, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
        sprite: { kind: "rect", color: "#313244", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      },
      {
        id: "wall_left",
        name: "West Wall",
        active: true,
        transform: { x: 0, y: 28, w: 28, h: 584, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
        sprite: { kind: "rect", color: "#313244", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      },
      {
        id: "wall_right",
        name: "East Wall",
        active: true,
        transform: { x: 932, y: 28, w: 28, h: 584, rotation: 0, scaleX: 1, scaleY: 1, z: 2 },
        sprite: { kind: "rect", color: "#313244", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      },
      {
        id: "pillar_1",
        name: "Pillar",
        active: true,
        transform: { x: 260, y: 220, w: 48, h: 48, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "rect", color: "#585b70", shadow: true },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "wall" }
      },
      {
        id: "gem_1",
        name: "Gem 1",
        active: true,
        transform: { x: 460, y: 180, w: 28, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "💎", color: "#38bdf8", shadow: true },
        collider: { type: "aabb", solid: false, trigger: true, tag: "gem" },
        light: { color: "#38bdf8", radius: 75, intensity: 0.4 }
      },
      {
        id: "gem_2",
        name: "Gem 2",
        active: true,
        transform: { x: 720, y: 420, w: 28, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "💎", color: "#38bdf8", shadow: true },
        collider: { type: "aabb", solid: false, trigger: true, tag: "gem" },
        light: { color: "#38bdf8", radius: 75, intensity: 0.4 }
      },
      {
        id: "slime_1",
        name: "Slime",
        active: true,
        transform: { x: 600, y: 280, w: 34, h: 34, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "👾", color: "#f43f5e", shadow: true },
        physics: { vx: 70, vy: 50, gravityScale: 0, bounce: 1, friction: 1, isStatic: false, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "enemy" },
        script: {
          code: `exports.onUpdate = (dt, api) => {
  const hero = api.world.findByName("Hero");
  if (!hero) return;
  const dx = hero.transform.x - api.entity.transform.x;
  const dy = hero.transform.y - api.entity.transform.y;
  const dist = Math.hypot(dx, dy) || 1;
  if (dist < 220) {
    api.entity.physics.vx = (dx / dist) * 95;
    api.entity.physics.vy = (dy / dist) * 95;
  }
};`
        }
      },
      {
        id: "hero",
        name: "Hero",
        active: true,
        transform: { x: 140, y: 300, w: 34, h: 34, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "🧙", color: "#a6e3a1", shadow: true },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 0.78, isStatic: false, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "player" },
        light: { color: "#a6e3a1", radius: 130, intensity: 0.35 },
        script: {
          code: `exports.onUpdate = (dt, api) => {
  const ax = api.input.axes.x;
  const ay = api.input.axes.y;
  const len = Math.hypot(ax, ay) || 1;
  const speed = api.input.isDown("action") ? 320 : 210;
  if (ax !== 0 || ay !== 0) {
    api.entity.physics.vx = (ax / len) * speed;
    api.entity.physics.vy = (ay / len) * speed;
  }
  if (api.input.justPressed("jump") || api.input.justPressed("action")) {
    api.audio.play("jump");
  }
};

exports.onCollide = (other, api) => {
  if (other.collider?.tag === "gem") {
    api.world.destroy(other.id);
    api.audio.play("coin");
    api.scene.setScore(api.scene.score + 25);
    if (api.world.findByTag("gem").length === 0) {
      api.scene.win();
    }
  } else if (other.collider?.tag === "enemy") {
    api.audio.play("hit");
  }
};`
        }
      }
    ]
  };
}
