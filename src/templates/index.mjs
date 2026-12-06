import { createPlatformerTemplate } from "./platformer.mjs";
import { createArenaTemplate } from "./arena.mjs";
import { createBlankTemplate } from "./blank.mjs";

export const TEMPLATES = {
  platformer: {
    id: "platformer",
    name: "Platformer Demo",
    description: "Side-view gravity, solid platforms, jump physics, coins, and goal.",
    create: createPlatformerTemplate
  },
  arena: {
    id: "arena",
    name: "Top-Down Arena",
    description: "2.5D top-down movement, wall colliders, chasing slime, and gems.",
    create: createArenaTemplate
  },
  blank: {
    id: "blank",
    name: "Blank Scene",
    description: "Empty camera and ground starter for building from scratch.",
    create: createBlankTemplate
  }
};

export function listTemplates() {
  return Object.values(TEMPLATES).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    scene: t.create()
  }));
}

export function getTemplate(id) {
  const entry = TEMPLATES[id];
  return entry ? entry.create() : null;
}
