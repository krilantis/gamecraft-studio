import { cloneData, normalizeEntity, normalizeScene } from "./serialize.mjs";

export class World {
  constructor(sceneData = {}) {
    this._snapshotData = null;
    this.score = 0;
    this.won = false;
    this.scene = normalizeScene(sceneData);
  }

  get entities() {
    return this.scene.entities;
  }

  get camera() {
    return this.scene.camera;
  }

  get assets() {
    return this.scene.assets;
  }

  loadScene(sceneData) {
    this.scene = normalizeScene(sceneData);
    this.score = 0;
    this.won = false;
    this._snapshotData = null;
    return this.scene;
  }

  toJSON() {
    return cloneData(this.scene);
  }

  snapshot() {
    this._snapshotData = {
      scene: cloneData(this.scene),
      score: this.score,
      won: this.won
    };
    return this._snapshotData;
  }

  restore() {
    if (!this._snapshotData) return false;
    this.scene = normalizeScene(cloneData(this._snapshotData.scene));
    this.score = 0;
    this.won = false;
    return true;
  }

  clearSnapshot() {
    this._snapshotData = null;
  }

  getEntity(id) {
    return this.scene.entities.find((e) => e.id === id) || null;
  }

  findByName(name) {
    return this.scene.entities.find((e) => e.name === name && e.active) || null;
  }

  findByTag(tag) {
    return this.scene.entities.filter((e) => e.active && e.collider?.tag === tag);
  }

  spawn(entityDef) {
    const idx = this.scene.entities.length;
    const entity = normalizeEntity(entityDef, idx);
    while (this.getEntity(entity.id)) {
      entity.id = `${entity.id}_${Math.random().toString(36).slice(2, 5)}`;
    }
    this.scene.entities.push(entity);
    return entity;
  }

  destroy(id) {
    const idx = this.scene.entities.findIndex((e) => e.id === id);
    if (idx === -1) return false;
    this.scene.entities.splice(idx, 1);
    return true;
  }

  addAsset(asset) {
    if (!asset || typeof asset.src !== "string") return null;
    const existing = this.scene.assets.find((a) => a.id === asset.id);
    if (existing) {
      Object.assign(existing, asset);
      return existing;
    }
    const entry = {
      id: asset.id || `asset_${this.scene.assets.length}_${Math.random().toString(36).slice(2, 6)}`,
      name: asset.name || "Asset",
      kind: asset.kind || "svg",
      src: asset.src
    };
    this.scene.assets.push(entry);
    return entry;
  }
}
