/**
 * «Чёрная дыра» controls: drag anywhere with a finger or the mouse (a stick
 * appears where the drag started), or use WASD / arrows.
 */
import type { InputState } from '../../../../shared/src/messages.js';

const KEYS: Record<string, 'up' | 'down' | 'left' | 'right'> = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
};
/** pixels of drag for full speed */
const STICK_PX = 60;

export function bindHoleControls() {
  const keyboard = new Set<string>();
  const abort = new AbortController();
  const { signal } = abort;
  const area = document.getElementById('holeTouch')!;
  const base = document.getElementById('stickBase')!;
  const knob = document.getElementById('stickKnob')!;
  let pointer: number | null = null;
  let origin = { x: 0, y: 0 };
  let stick: [number, number] | null = null;

  addEventListener('keydown', (e) => {
    if (!KEYS[e.code]) return;
    e.preventDefault();
    keyboard.add(e.code);
  }, { signal });
  addEventListener('keyup', (e) => keyboard.delete(e.code), { signal });

  const show = (x: number, y: number, kx: number, ky: number) => {
    base.hidden = knob.hidden = false;
    base.style.transform = `translate(${x}px, ${y}px)`;
    knob.style.transform = `translate(${x + kx * STICK_PX}px, ${y + ky * STICK_PX}px)`;
  };

  area.addEventListener('pointerdown', (e) => {
    if (pointer !== null) return;
    e.preventDefault();
    pointer = e.pointerId;
    area.setPointerCapture(e.pointerId);
    origin = { x: e.clientX, y: e.clientY };
    stick = [0, 0];
    show(origin.x, origin.y, 0, 0);
  }, { signal });
  area.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    let x = (e.clientX - origin.x) / STICK_PX;
    let y = (e.clientY - origin.y) / STICK_PX;
    const len = Math.hypot(x, y);
    if (len > 1) {
      // the stick follows a finger that went past its edge
      origin.x += (x / len) * (len - 1) * STICK_PX;
      origin.y += (y / len) * (len - 1) * STICK_PX;
      x /= len;
      y /= len;
    }
    stick = Math.hypot(x, y) < 0.12 ? [0, 0] : [x, y];
    show(origin.x, origin.y, x, y);
  }, { signal });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    stick = null;
    base.hidden = knob.hidden = true;
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    area.addEventListener(type, end, { signal });
  }
  area.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  addEventListener('blur', () => keyboard.clear(), { signal });

  return {
    read(): InputState {
      const keys: InputState = { up: false, down: false, left: false, right: false, brake: false };
      for (const code of keyboard) keys[KEYS[code]] = true;
      // screen right is world +x, screen down is world +z
      if (stick) {
        keys.sx = +stick[0].toFixed(2);
        keys.sy = +stick[1].toFixed(2);
      }
      return keys;
    },
    destroy() {
      abort.abort();
      keyboard.clear();
      base.hidden = knob.hidden = true;
    },
  };
}
