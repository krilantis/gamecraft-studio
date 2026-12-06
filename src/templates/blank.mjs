export function createBlankTemplate() {
  return {
    version: 1,
    name: "Blank Scene",
    mode25d: false,
    gravityY: 980,
    bgColor: "#161922",
    camera: {
      targetId: "",
      x: 0,
      y: 0,
      zoom: 1,
      bounds: { minX: 0, minY: 0, maxX: 1600, maxY: 900 }
    },
    assets: [],
    entities: [
      {
        id: "ground",
        name: "Ground",
        active: true,
        transform: { x: 0, y: 400, w: 960, h: 48, rotation: 0, scaleX: 1, scaleY: 1, z: 0 },
        sprite: { kind: "rect", color: "#334155", shadow: false },
        physics: { vx: 0, vy: 0, gravityScale: 0, bounce: 0, friction: 1, isStatic: true, grounded: false },
        collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
      }
    ]
  };
}
