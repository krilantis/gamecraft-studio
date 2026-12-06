export function createPlatformerTemplate() {
  return {
    version: 1,
    name: "Platformer Demo",
    mode25d: false,
    gravityY: 980,
    bgColor: "#141824",
    camera: {
      targetId: "player",
      x: 0,
      y: 0,
      zoom: 1,
      bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 640 }
    },
    assets: [],
    entities: [
      {
        id: "ground",
        name: "Ground",
        active: true,
        transform: { x: 0, y: 420, w: 1280, h: 64, rotation: 0, scaleX: 1, scaleY: 1, z: 1 },
        sprite: { kind: "rect", color: "#334155", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
      },
      {
        id: "plat_1",
        name: "Platform 1",
        active: true,
        transform: { x: 220, y: 330, w: 140, h: 22, rotation: 0, scaleX: 1, scaleY: 1, z: 1 },
        sprite: { kind: "rect", color: "#475569", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
      },
      {
        id: "plat_2",
        name: "Platform 2",
        active: true,
        transform: { x: 430, y: 255, w: 150, h: 22, rotation: 0, scaleX: 1, scaleY: 1, z: 1 },
        sprite: { kind: "rect", color: "#475569", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
      },
      {
        id: "plat_3",
        name: "Platform 3",
        active: true,
        transform: { x: 670, y: 200, w: 170, h: 22, rotation: 0, scaleX: 1, scaleY: 1, z: 1 },
        sprite: { kind: "rect", color: "#475569", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
      },
      {
        id: "coin_1",
        name: "Coin 1",
        active: true,
        transform: { x: 274, y: 288, w: 28, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "🪙", color: "#fbbf24", shadow: false },
        collider: { type: "aabb", solid: false, trigger: true, tag: "coin" },
        light: { color: "#fbbf24", radius: 64, intensity: 0.35 }
      },
      {
        id: "coin_2",
        name: "Coin 2",
        active: true,
        transform: { x: 492, y: 212, w: 28, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "🪙", color: "#fbbf24", shadow: false },
        collider: { type: "aabb", solid: false, trigger: true, tag: "coin" },
        light: { color: "#fbbf24", radius: 64, intensity: 0.35 }
      },
      {
        id: "coin_3",
        name: "Coin 3",
        active: true,
        transform: { x: 740, y: 158, w: 28, h: 28, rotation: 0, scaleX: 1, scaleY: 1, z: 5 },
        sprite: { kind: "emoji", text: "🪙", color: "#fbbf24", shadow: false },
        collider: { type: "aabb", solid: false, trigger: true, tag: "coin" },
        light: { color: "#fbbf24", radius: 64, intensity: 0.35 }
      },
      {
        id: "goal",
        name: "Goal Flag",
        active: true,
        transform: { x: 800, y: 148, w: 34, h: 48, rotation: 0, scaleX: 1, scaleY: 1, z: 4 },
        sprite: { kind: "emoji", text: "🏁", color: "#38bdf8", shadow: false },
        collider: { type: "aabb", solid: false, trigger: true, tag: "goal" },
        light: { color: "#38bdf8", radius: 90, intensity: 0.45 }
      },
      {
        id: "player",
        name: "Player",
        active: true,
        transform: { x: 64, y: 360, w: 32, h: 40, rotation: 0, scaleX: 1, scaleY: 1, z: 10 },
        sprite: { kind: "rect", color: "#4ade80", shadow: true },
        physics: { vx: 0, vy: 0, gravityScale: 1, bounce: 0, friction: 0.82, isStatic: false, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "player" },
        light: { color: "#4ade80", radius: 110, intensity: 0.25 },
        script: {
          code: `exports.onUpdate = (dt, api) => {
  const move = api.input.axes.x;
  if (move !== 0) {
    api.entity.physics.vx = move * 240;
    api.entity.sprite.flipX = move < 0;
  }

  if ((api.input.justPressed("jump") || api.input.justPressed("up")) && api.entity.physics.grounded) {
    api.entity.physics.vy = -460;
    api.audio.play("jump");
  }

  if (api.entity.transform.y > 700) {
    api.scene.reset();
  }
};

exports.onCollide = (other, api) => {
  if (other.collider?.tag === "coin") {
    api.world.destroy(other.id);
    api.audio.play("coin");
    api.scene.setScore(api.scene.score + 10);
  } else if (other.collider?.tag === "goal") {
    api.scene.win();
  }
};`
        }
      }
    ]
  };
}
