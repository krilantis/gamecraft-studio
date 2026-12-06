const KEY_MAP = new Map([
  ["ArrowLeft", "left"],
  ["KeyA", "left"],
  ["a", "left"],
  ["A", "left"],
  ["ArrowRight", "right"],
  ["KeyD", "right"],
  ["d", "right"],
  ["D", "right"],
  ["ArrowUp", "up"],
  ["KeyW", "up"],
  ["w", "up"],
  ["W", "up"],
  ["ArrowDown", "down"],
  ["KeyS", "down"],
  ["s", "down"],
  ["S", "down"],
  ["Space", "jump"],
  [" ", "jump"],
  ["KeyE", "action"],
  ["e", "action"],
  ["E", "action"],
  ["Enter", "action"]
]);

export const INPUT_KEYS = ["left", "right", "up", "down", "jump", "action"];

export class InputManager {
  constructor() {
    this._keyboard = new Map();
    this._virtual = new Map();
    this._prevDown = new Map();
    this._currDown = new Map();
    for (const k of INPUT_KEYS) {
      this._keyboard.set(k, false);
      this._virtual.set(k, false);
      this._prevDown.set(k, false);
      this._currDown.set(k, false);
    }
    this._boundTarget = null;
    this._onKeyDown = null;
    this._onKeyUp = null;
    this._onBlur = null;
  }

  setKeyState(rawKey, pressed) {
    const mapped = KEY_MAP.get(rawKey) || (INPUT_KEYS.includes(rawKey) ? rawKey : null);
    if (!mapped) return false;
    this._keyboard.set(mapped, Boolean(pressed));
    return true;
  }

  setVirtualInput(key, pressed) {
    if (!INPUT_KEYS.includes(key)) return false;
    this._virtual.set(key, Boolean(pressed));
    return true;
  }

  beginTick() {
    for (const k of INPUT_KEYS) {
      this._prevDown.set(k, Boolean(this._currDown.get(k)));
      const down = Boolean(this._keyboard.get(k)) || Boolean(this._virtual.get(k));
      this._currDown.set(k, down);
    }
  }

  isDown(key) {
    if (this._currDown.has(key)) {
      return Boolean(this._currDown.get(key)) || Boolean(this._keyboard.get(key)) || Boolean(this._virtual.get(key));
    }
    return false;
  }

  justPressed(key) {
    return Boolean(this._currDown.get(key)) && !Boolean(this._prevDown.get(key));
  }

  get axes() {
    const x = (this.isDown("right") ? 1 : 0) - (this.isDown("left") ? 1 : 0);
    const y = (this.isDown("down") ? 1 : 0) - (this.isDown("up") ? 1 : 0);
    return { x, y };
  }

  clear() {
    for (const k of INPUT_KEYS) {
      this._keyboard.set(k, false);
      this._virtual.set(k, false);
      this._prevDown.set(k, false);
      this._currDown.set(k, false);
    }
  }

  attachWindow(win) {
    if (!win || typeof win.addEventListener !== "function") return;
    this.detachWindow();
    this._boundTarget = win;
    this._onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (this.setKeyState(e.code || e.key, true)) {
        if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
          e.preventDefault?.();
        }
      }
    };
    this._onKeyUp = (e) => {
      this.setKeyState(e.code || e.key, false);
    };
    this._onBlur = () => this.clear();
    win.addEventListener("keydown", this._onKeyDown);
    win.addEventListener("keyup", this._onKeyUp);
    win.addEventListener("blur", this._onBlur);
  }

  detachWindow() {
    if (!this._boundTarget) return;
    this._boundTarget.removeEventListener("keydown", this._onKeyDown);
    this._boundTarget.removeEventListener("keyup", this._onKeyUp);
    this._boundTarget.removeEventListener("blur", this._onBlur);
    this._boundTarget = null;
  }
}
