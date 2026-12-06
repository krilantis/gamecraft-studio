export function aabbOverlap(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

export function getEntityBox(entity) {
  const t = entity.transform;
  const sx = Number.isFinite(t.scaleX) ? Math.abs(t.scaleX) : 1;
  const sy = Number.isFinite(t.scaleY) ? Math.abs(t.scaleY) : 1;
  return {
    x: t.x,
    y: t.y,
    w: t.w * sx,
    h: t.h * sy
  };
}

export function stepPhysics(world, dt) {
  const gravityY = Number.isFinite(world.scene.gravityY) ? world.scene.gravityY : 980;
  const entities = world.entities.filter((e) => e.active);
  const solids = entities.filter((e) => e.collider?.solid);
  const collidables = entities.filter((e) => e.collider);

  const collisionPairs = [];
  const pairKeys = new Set();

  function recordPair(a, b, isTrigger) {
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    if (pairKeys.has(key)) return;
    pairKeys.add(key);
    collisionPairs.push({ a, b, isTrigger });
  }

  for (const ent of entities) {
    const phys = ent.physics;
    if (!phys || phys.isStatic) continue;

    phys.grounded = false;
    const gScale = Number.isFinite(phys.gravityScale) ? phys.gravityScale : 1;
    phys.vy += gravityY * gScale * dt;

    // Apply horizontal friction damping (60Hz normalized)
    const friction = Number.isFinite(phys.friction) ? phys.friction : 0.82;
    if (friction >= 0 && friction < 1) {
      phys.vx *= Math.pow(friction, dt * 60);
      if (Math.abs(phys.vx) < 0.5) phys.vx = 0;
    }

    // Move & resolve X axis
    ent.transform.x += phys.vx * dt;
    if (ent.collider?.solid) {
      for (const other of solids) {
        if (other === ent) continue;
        const boxA = getEntityBox(ent);
        const boxB = getEntityBox(other);
        if (aabbOverlap(boxA, boxB)) {
          if (phys.vx > 0) {
            ent.transform.x = boxB.x - boxA.w;
          } else if (phys.vx < 0) {
            ent.transform.x = boxB.x + boxB.w;
          }
          if (phys.bounce > 0) {
            phys.vx = -phys.vx * phys.bounce;
          } else {
            phys.vx = 0;
          }
          recordPair(ent, other, false);
        }
      }
    }

    // Move & resolve Y axis
    ent.transform.y += phys.vy * dt;
    if (ent.collider?.solid) {
      for (const other of solids) {
        if (other === ent) continue;
        const boxA = getEntityBox(ent);
        const boxB = getEntityBox(other);
        if (aabbOverlap(boxA, boxB)) {
          if (phys.vy > 0) {
            ent.transform.y = boxB.y - boxA.h;
            phys.grounded = true;
          } else if (phys.vy < 0) {
            ent.transform.y = boxB.y + boxB.h;
          }
          if (phys.bounce > 0 && Math.abs(phys.vy) > 40) {
            phys.vy = -phys.vy * phys.bounce;
          } else {
            phys.vy = 0;
          }
          recordPair(ent, other, false);
        }
      }
    }
  }

  // Detect trigger / remaining overlaps
  for (let i = 0; i < collidables.length; i++) {
    const a = collidables[i];
    const boxA = getEntityBox(a);
    for (let j = i + 1; j < collidables.length; j++) {
      const b = collidables[j];
      if (!a.collider.trigger && !b.collider.trigger) continue;
      const boxB = getEntityBox(b);
      if (aabbOverlap(boxA, boxB)) {
        recordPair(a, b, true);
      }
    }
  }

  return collisionPairs;
}
