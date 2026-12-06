import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SCENE_VERSION,
  cloneData,
  normalizeEntity,
  normalizeScene,
  validateScene,
  World,
  aabbOverlap,
  getEntityBox,
  stepPhysics,
  InputManager,
  AudioSystem,
  ScriptRunner,
  FIXED_DT,
  MAX_FRAME_DT,
  GameLoop
} from "../src/engine/index.mjs";
import { getTemplate, listTemplates } from "../src/templates/index.mjs";

function createHarness(sceneData = {}, { onLog, onStateChange, onScoreChange, onWin } = {}) {
  const world = new World(sceneData);
  const input = new InputManager();
  const audio = new AudioSystem();
  const logs = [];
  const scripts = new ScriptRunner({
    onLog: (entry) => {
      logs.push(entry);
      onLog?.(entry);
    }
  });
  const loop = new GameLoop({
    world,
    input,
    audio,
    scripts,
    onStateChange,
    onScoreChange,
    onWin
  });
  return { world, input, audio, scripts, loop, logs };
}

describe("Scene serialization and validation", () => {
  it("normalizes a minimal scene with defaults and version", () => {
    const scene = normalizeScene({ name: "Test World" });
    assert.equal(scene.version, SCENE_VERSION);
    assert.equal(scene.name, "Test World");
    assert.equal(scene.gravityY, 980);
    assert.equal(scene.camera.zoom, 1);
    assert.deepEqual(scene.entities, []);
    assert.deepEqual(scene.assets, []);
  });

  it("throws when normalizing non-object scene", () => {
    assert.throws(() => normalizeScene(null), /Scene must be a JSON object/);
    assert.throws(() => normalizeScene("bad"), /Scene must be a JSON object/);
  });

  it("validates valid scenes and rejects malformed scenes", () => {
    const valid = normalizeScene({
      name: "Valid",
      entities: [
        { id: "a", transform: { x: 0, y: 0, w: 32, h: 32 } },
        { id: "b", transform: { x: 10, y: 10, w: 16, h: 16 } }
      ]
    });
    assert.deepEqual(validateScene(valid), { valid: true, errors: [] });

    assert.equal(validateScene(null).valid, false);
    assert.equal(validateScene({ entities: "nope" }).valid, false);

    const dup = validateScene({
      entities: [
        { id: "dup", transform: { x: 0, y: 0, w: 10, h: 10 } },
        { id: "dup", transform: { x: 1, y: 1, w: 10, h: 10 } }
      ]
    });
    assert.equal(dup.valid, false);
    assert.ok(dup.errors.some((e) => e.includes("duplicate entity id")));

    const missingTransform = validateScene({
      entities: [{ id: "no_t" }]
    });
    assert.equal(missingTransform.valid, false);
    assert.ok(missingTransform.errors.some((e) => e.includes("missing transform")));
  });

  it("deep-clones scene data independently via cloneData", () => {
    const original = normalizeScene({
      name: "Clone Me",
      entities: [{ id: "p1", name: "Player", transform: { x: 10, y: 20, w: 32, h: 32 } }]
    });
    const copy = cloneData(original);
    copy.name = "Mutated";
    copy.entities[0].transform.x = 999;

    assert.equal(original.name, "Clone Me");
    assert.equal(original.entities[0].transform.x, 10);
  });
});

describe("World entity/component management", () => {
  it("spawns, queries, and destroys entities", () => {
    const world = new World({ name: "World Test" });

    const hero = world.spawn({
      id: "hero",
      name: "Hero",
      transform: { x: 10, y: 20, w: 32, h: 32 },
      collider: { tag: "player" }
    });
    assert.equal(hero.id, "hero");
    assert.equal(world.getEntity("hero"), hero);
    assert.equal(world.findByName("Hero"), hero);
    assert.deepEqual(world.findByTag("player"), [hero]);

    // Duplicate ID gets deduplicated automatically
    const hero2 = world.spawn({ id: "hero", name: "Hero Clone" });
    assert.notEqual(hero2.id, "hero");
    assert.equal(world.entities.length, 2);

    // Inactive entities are excluded from findByName / findByTag
    hero2.active = false;
    assert.equal(world.findByName("Hero Clone"), null);

    assert.equal(world.destroy(hero2.id), true);
    assert.equal(world.destroy("missing_id"), false);
    assert.equal(world.entities.length, 1);
  });

  it("manages assets and snapshot/restore", () => {
    const world = new World({
      entities: [{ id: "box", name: "Box", transform: { x: 5, y: 10, w: 20, h: 20 } }]
    });
    const added = world.addAsset({ id: "a1", name: "gem.svg", kind: "svg", src: "data:image/svg+xml;utf8,<svg/>" });
    assert.equal(added.id, "a1");
    assert.equal(world.assets.length, 1);

    world.snapshot();
    world.getEntity("box").transform.x = 500;
    world.spawn({ id: "temp", name: "Temp" });
    world.score = 100;
    world.won = true;

    assert.equal(world.restore(), true);
    assert.equal(world.getEntity("box").transform.x, 5);
    assert.equal(world.getEntity("temp"), null);
    assert.equal(world.score, 0);
    assert.equal(world.won, false);
  });
});

describe("Physics system", () => {
  it("integrates gravity on dynamic bodies and leaves static bodies fixed", () => {
    const world = new World({
      gravityY: 1000,
      entities: [
        {
          id: "ball",
          transform: { x: 0, y: 0, w: 20, h: 20 },
          physics: { vx: 0, vy: 0, gravityScale: 1, isStatic: false }
        },
        {
          id: "wall",
          transform: { x: 100, y: 100, w: 50, h: 50 },
          physics: { vx: 0, vy: 0, gravityScale: 1, isStatic: true }
        }
      ]
    });

    const dt = 1 / 60;
    stepPhysics(world, dt);

    const ball = world.getEntity("ball");
    const wall = world.getEntity("wall");
    assert.ok(ball.physics.vy > 0);
    assert.ok(ball.transform.y > 0);
    assert.equal(wall.transform.y, 100);
    assert.equal(wall.physics.vy, 0);
  });

  it("resolves AABB solid collisions and sets grounded flag", () => {
    const world = new World({
      gravityY: 980,
      entities: [
        {
          id: "floor",
          transform: { x: 0, y: 100, w: 200, h: 32 },
          physics: { isStatic: true, gravityScale: 0 },
          collider: { type: "aabb", solid: true, trigger: false, tag: "ground" }
        },
        {
          id: "player",
          transform: { x: 20, y: 55, w: 30, h: 40 },
          physics: { vx: 0, vy: 200, gravityScale: 1, bounce: 0, isStatic: false },
          collider: { type: "aabb", solid: true, trigger: false, tag: "player" }
        }
      ]
    });

    let pairs = [];
    for (let i = 0; i < 10; i++) {
      pairs = stepPhysics(world, FIXED_DT);
    }

    const player = world.getEntity("player");
    assert.equal(player.physics.grounded, true);
    assert.equal(player.transform.y, 60); // floor.y (100) - player.h (40)
    assert.equal(player.physics.vy, 0);
    assert.ok(pairs.some((p) => !p.isTrigger && p.a.id === "player" && p.b.id === "floor"));
  });

  it("detects trigger overlap without solid push-out", () => {
    const world = new World({
      gravityY: 0,
      entities: [
        {
          id: "player",
          transform: { x: 0, y: 0, w: 32, h: 32 },
          physics: { vx: 120, vy: 0, gravityScale: 0, friction: 1, isStatic: false },
          collider: { type: "aabb", solid: true, trigger: false, tag: "player" }
        },
        {
          id: "coin",
          transform: { x: 20, y: 0, w: 24, h: 24 },
          collider: { type: "aabb", solid: false, trigger: true, tag: "coin" }
        }
      ]
    });

    const pairs = stepPhysics(world, FIXED_DT);
    const player = world.getEntity("player");
    assert.equal(player.transform.x, 2); // moved 120 * (1/60) without push-out
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].isTrigger, true);
    assert.equal(aabbOverlap(getEntityBox(player), getEntityBox(world.getEntity("coin"))), true);
  });
});

describe("ScriptRunner and GameLoop", () => {
  it("steps at fixed 60 Hz timestep and clamps large frameDt", () => {
    const { world, loop } = createHarness({
      gravityY: 0,
      entities: [
        {
          id: "counter",
          name: "Counter",
          transform: { x: 0, y: 0, w: 10, h: 10 },
          script: {
            code: `
              let ticks = 0;
              exports.onStart = (api) => { api.entity.transform.x = 0; };
              exports.onUpdate = (dt, api) => {
                ticks++;
                api.entity.transform.x = ticks;
              };
            `
          }
        }
      ]
    });

    // Does not advance while in edit mode
    assert.equal(loop.advance(0.05), 0);

    loop.play();
    assert.equal(loop.advance(FIXED_DT), 1);
    assert.equal(world.getEntity("counter").transform.x, 1);

    assert.equal(loop.advance(FIXED_DT * 3), 3);
    assert.equal(world.getEntity("counter").transform.x, 4);

    // Clamps frameDt to MAX_FRAME_DT (0.1s -> 6 steps at 60Hz)
    const clampedSteps = loop.advance(5.0);
    assert.equal(clampedSteps, Math.floor(MAX_FRAME_DT / FIXED_DT));
  });

  it("fires onStart, onUpdate, onCollide and supports spawn/destroy/score/win", () => {
    let scoreEvents = [];
    let winCount = 0;
    const { world, loop } = createHarness(
      {
        gravityY: 0,
        entities: [
          {
            id: "spawner",
            name: "Spawner",
            transform: { x: 0, y: 0, w: 32, h: 32 },
            physics: { vx: 0, vy: 0, gravityScale: 0, friction: 1 },
            collider: { type: "aabb", solid: true, trigger: false, tag: "player" },
            script: {
              code: `
                exports.onStart = (api) => {
                  api.world.spawn({
                    id: "spawned_gem",
                    name: "Spawned Gem",
                    transform: { x: 10, y: 0, w: 20, h: 20 },
                    collider: { type: "aabb", solid: false, trigger: true, tag: "gem" }
                  });
                };
                exports.onCollide = (other, api) => {
                  if (other.collider?.tag === "gem") {
                    api.world.destroy(other.id);
                    api.scene.setScore(api.scene.score + 50);
                    api.scene.win();
                  }
                };
              `
            }
          }
        ]
      },
      {
        onScoreChange: (s) => scoreEvents.push(s),
        onWin: () => { winCount++; }
      }
    );

    loop.play();
    assert.ok(world.getEntity("spawned_gem"), "onStart should spawn gem");

    loop.stepFixed(FIXED_DT);
    assert.equal(world.getEntity("spawned_gem"), null, "onCollide should destroy gem");
    assert.equal(world.score, 50);
    assert.equal(world.won, true);
    assert.deepEqual(scoreEvents, [50]);
    assert.equal(winCount, 1);
  });

  it("restores pre-Play state on Edit -> Play -> Reset", () => {
    const { world, loop } = createHarness({
      gravityY: 0,
      entities: [
        {
          id: "mover",
          name: "Mover",
          transform: { x: 100, y: 100, w: 32, h: 32 },
          script: {
            code: `
              exports.onUpdate = (dt, api) => {
                api.entity.transform.x += 10;
                api.scene.setScore(api.scene.score + 1);
              };
            `
          }
        }
      ]
    });

    assert.equal(loop.mode, "edit");
    loop.play();
    assert.equal(loop.mode, "play");

    loop.stepFixed(FIXED_DT);
    loop.stepFixed(FIXED_DT);
    assert.equal(world.getEntity("mover").transform.x, 120);
    assert.equal(world.score, 2);

    loop.reset();
    assert.equal(loop.mode, "edit");
    assert.equal(world.getEntity("mover").transform.x, 100);
    assert.equal(world.score, 0);
    assert.equal(world.won, false);
  });

  it("isolates compile and runtime script errors without crashing other entities", () => {
    const { world, loop, logs } = createHarness({
      gravityY: 0,
      entities: [
        {
          id: "bad_syntax",
          name: "Bad Syntax",
          transform: { x: 0, y: 0, w: 10, h: 10 },
          script: { code: "exports.onUpdate = ( => {" }
        },
        {
          id: "bad_runtime",
          name: "Bad Runtime",
          transform: { x: 0, y: 0, w: 10, h: 10 },
          collider: { type: "aabb", solid: false, trigger: true },
          script: {
            code: `
              exports.onStart = () => { throw new Error("boom start"); };
              exports.onUpdate = () => { throw new Error("boom update"); };
              exports.onCollide = () => { throw new Error("boom collide"); };
            `
          }
        },
        {
          id: "healthy",
          name: "Healthy",
          transform: { x: 0, y: 0, w: 10, h: 10 },
          collider: { type: "aabb", solid: false, trigger: true },
          script: {
            code: `
              exports.onUpdate = (dt, api) => {
                api.entity.transform.x += 5;
              };
            `
          }
        }
      ]
    });

    loop.play();
    loop.stepFixed(FIXED_DT);

    assert.equal(world.getEntity("healthy").transform.x, 5);
    const errorLogs = logs.filter((l) => l.level === "error");
    assert.ok(errorLogs.some((l) => l.message.includes("Compile error")));
    assert.ok(errorLogs.some((l) => l.message.includes("boom start")));
    assert.ok(errorLogs.some((l) => l.message.includes("boom update")));
    assert.ok(errorLogs.some((l) => l.message.includes("boom collide")));
  });
});

describe("AudioSystem in Node", () => {
  it("degrades silently when AudioContext is absent", () => {
    const audio = new AudioSystem();
    assert.equal(audio.unlock(), false);
    assert.equal(audio.play("jump"), false);
    assert.equal(audio.play("coin"), false);
    assert.equal(audio.play("hit"), false);
    assert.equal(audio.play("win"), false);
    audio.muted = true;
    assert.equal(audio.play("jump"), false);
  });
});

describe("Starter templates", () => {
  it("loads and simulates all 3 starter templates without errors", () => {
    const templates = listTemplates();
    assert.deepEqual(
      templates.map((t) => t.id).sort(),
      ["arena", "blank", "platformer"]
    );

    for (const id of ["platformer", "arena", "blank"]) {
      const scene = getTemplate(id);
      assert.ok(scene, `Template ${id} should exist`);
      const validation = validateScene(normalizeScene(scene));
      assert.equal(validation.valid, true, `Template ${id} should be valid: ${validation.errors.join(", ")}`);

      const { input, loop, logs } = createHarness(scene);
      loop.play();
      if (id === "platformer" || id === "arena") {
        input.setKeyState("ArrowRight", true);
      }
      for (let i = 0; i < 60; i++) {
        loop.stepFixed(FIXED_DT);
      }
      const errors = logs.filter((l) => l.level === "error");
      assert.deepEqual(errors, [], `Template ${id} had script errors`);
      loop.reset();
    }
  });
});
