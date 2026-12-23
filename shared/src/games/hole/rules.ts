/**
 * Rules of "Чёрная дыра", shared by server (authority) and client (prediction of
 * the own hole's movement). Who swallows what is decided by the server only.
 */
import type { InputState } from '../../messages.js';
import { CITY_HALF, KINDS, type CityObject } from './city.js';

export const ROUND_SEC = 120;
export const START_RADIUS = 1.6;
/** seconds a swallowed hole waits before it comes back small */
export const RESPAWN_SEC = 2.5;
/** a hole must be this much wider than another to swallow it */
export const EAT_HOLE_RATIO = 1.2;
/** points for swallowing another hole, plus a share of its size */
export const HOLE_POINTS = 50;

export type HoleBonus = 'magnet' | 'speed';

/** seconds each bonus lasts */
export const BONUS_SEC: Record<HoleBonus, number> = { magnet: 8, speed: 5 };
/** speed bonus: top speed multiplied by this */
export const SPEED_BONUS = 1.5;
/** magnet: things that fit are pulled in from this far beyond the edge, m */
export const MAGNET_REACH = 7;
/** a bonus is picked up this far beyond the hole's edge, m */
export const BONUS_PICKUP = 1;

export interface HoleBody {
  x: number;
  z: number;
  vx: number;
  vz: number;
  r: number;
  /** seconds of the speed bonus left */
  boost: number;
  /** seconds of the magnet left */
  magnet: number;
}

export function createHole(x = 0, z = 0): HoleBody {
  return { x, z, vx: 0, vz: 0, r: START_RADIUS, boost: 0, magnet: 0 };
}

/** Top speed: big holes are a little slower, m/s. */
export function holeSpeed(r: number): number {
  return 11 - Math.min(4, (r - START_RADIUS) * 0.3);
}

/** Start a bonus (a second one of the same kind adds its time). */
export function applyBonus(hole: HoleBody, kind: HoleBonus): void {
  if (kind === 'speed') hole.boost = Math.min(hole.boost + BONUS_SEC.speed, BONUS_SEC.speed * 2);
  else hole.magnet = Math.min(hole.magnet + BONUS_SEC.magnet, BONUS_SEC.magnet * 2);
}

/** Where the player wants to go: the stick if there is one, otherwise the keys. */
export function inputDirection(input: InputState): [number, number] {
  let dx = input.sx ?? 0;
  let dz = input.sy ?? 0;
  if (input.sx === undefined && input.sy === undefined) {
    dx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    // screen up is world -z: the camera looks north
    dz = (input.down ? 1 : 0) - (input.up ? 1 : 0);
  }
  const len = Math.hypot(dx, dz);
  return len > 1 ? [dx / len, dz / len] : [dx, dz];
}

/** One step of movement. Mutates `hole`. */
export function stepHole(hole: HoleBody, input: InputState, dt: number): void {
  const [dx, dz] = inputDirection(input);
  const top = holeSpeed(hole.r) * (hole.boost > 0 ? SPEED_BONUS : 1);
  hole.boost = Math.max(0, hole.boost - dt);
  hole.magnet = Math.max(0, hole.magnet - dt);
  const k = Math.min(1, 7 * dt);
  hole.vx += (dx * top - hole.vx) * k;
  hole.vz += (dz * top - hole.vz) * k;
  hole.x += hole.vx * dt;
  hole.z += hole.vz * dt;
  const limit = CITY_HALF - hole.r * 0.5;
  if (Math.abs(hole.x) > limit) {
    hole.x = Math.sign(hole.x) * limit;
    hole.vx = 0;
  }
  if (Math.abs(hole.z) > limit) {
    hole.z = Math.sign(hole.z) * limit;
    hole.vz = 0;
  }
}

/** true if the hole is wide enough for the object and the object is over it. */
export function canSwallow(hole: HoleBody, obj: CityObject): boolean {
  const size = KINDS[obj.kind].r;
  if (size > hole.r * 0.9) return false;
  const reach = hole.magnet > 0 ? hole.r + MAGNET_REACH : hole.r * 0.95 - size * 0.25;
  return Math.hypot(obj.x - hole.x, obj.z - hole.z) <= reach;
}

/** The hole grows by the object it swallowed. */
export function growBy(hole: HoleBody, area: number): void {
  hole.r = Math.sqrt(hole.r * hole.r + area);
}

/** true if `big` can swallow `small`: much wider and covering its middle. */
export function canSwallowHole(big: HoleBody, small: HoleBody): boolean {
  if (big.r < small.r * EAT_HOLE_RATIO) return false;
  return Math.hypot(big.x - small.x, big.z - small.z) <= big.r - small.r * 0.4;
}
