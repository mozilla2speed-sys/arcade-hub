/**
 * «Сумо»: cars on a round arena that shrinks; whoever leaves it is out, the last
 * one left wins. Movement is shared by server and client (prediction of the own
 * car); collisions and who falls out are decided by the server.
 */
import type { InputState } from '../../messages.js';
import type { CarId, CarSpec } from '../car/cars.js';

/** Arena radius at the start, m. */
export const ARENA_START = 32;
/** Arena radius at the end, m. */
export const ARENA_END = 8;
/** The arena starts shrinking after this, s. */
export const SHRINK_AFTER = 12;
/** ...and reaches its smallest size here, s. */
export const SHRINK_DONE = 45;
/** A round with several cars still in ends anyway, s. */
export const FIGHT_SEC = 60;
/** Car body as a circle, m. */
export const CAR_RADIUS = 1.6;

/** Push power of each car: heavier cars shove lighter ones. */
export const MASS: Record<CarId, number> = { sedan: 1, sport: 0.95, hatch: 0.92, jeep: 1.15 };

export const DASH_SPEED = 17;
export const DASH_SEC = 0.35;
export const DASH_COOLDOWN = 2.5;
const TURN_RATE = 2.7;
const GRIP = 5;

export interface SumoBody {
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  /** seconds until the next dash */
  cooldown: number;
  /** seconds left of the current dash: it hits harder */
  dashing: number;
}

export function createSumoCar(x = 0, z = 0, heading = 0): SumoBody {
  return { x, z, heading, vx: 0, vz: 0, cooldown: 0, dashing: 0 };
}

/** Arena radius at a moment of the fight. */
export function arenaRadius(fightSec: number): number {
  if (fightSec <= SHRINK_AFTER) return ARENA_START;
  const k = Math.min(1, (fightSec - SHRINK_AFTER) / (SHRINK_DONE - SHRINK_AFTER));
  return ARENA_START + (ARENA_END - ARENA_START) * k;
}

/** Top speed on the arena: a share of the car's race speed, m/s. */
export const topSpeed = (spec: CarSpec) => spec.vmax * 0.42;

/** One step of driving. Mutates `car`. */
export function stepSumo(car: SumoBody, input: InputState, dt: number, spec: CarSpec): void {
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  let forward = car.vx * fx + car.vz * fz;
  let sideX = car.vx - fx * forward;
  let sideZ = car.vz - fz * forward;

  const top = topSpeed(spec);
  if (input.up) forward += spec.accel * 1.3 * (1 - Math.max(0, forward) / top) * dt;
  if (input.down) forward -= (forward > 0.5 ? spec.brake : spec.accel) * dt;
  // the handbrake stops the car, it never reverses
  if (input.brake && !input.down) forward -= Math.sign(forward) * Math.min(Math.abs(forward), 26 * dt);
  if (!input.up && !input.down) forward -= Math.sign(forward) * Math.min(Math.abs(forward), 4 * dt);
  // tyres kill sideways sliding: a hit car slides, then grips again
  const grip = Math.exp(-GRIP * dt);
  sideX *= grip;
  sideZ *= grip;

  const dir = (input.left ? 1 : 0) - (input.right ? 1 : 0);
  // turning needs some speed, and reversing turns the other way
  car.heading += dir * TURN_RATE * dt * Math.min(1, Math.abs(forward) / 3 + 0.25) * (forward < -0.5 ? -1 : 1);

  car.cooldown = Math.max(0, car.cooldown - dt);
  car.dashing = Math.max(0, car.dashing - dt);
  if (input.fire && car.cooldown === 0) {
    forward = Math.max(forward, 0) + DASH_SPEED;
    car.dashing = DASH_SEC;
    car.cooldown = DASH_COOLDOWN;
  }

  const nx = Math.sin(car.heading);
  const nz = Math.cos(car.heading);
  car.vx = nx * forward + sideX;
  car.vz = nz * forward + sideZ;
  car.x += car.vx * dt;
  car.z += car.vz * dt;
}

/**
 * Two cars touching: an impulse along the line between them, shared by mass,
 * and a harder shove from a car in the middle of a dash. Mutates both.
 */
export function collideSumo(a: SumoBody, ma: number, b: SumoBody, mb: number): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  if (dist >= CAR_RADIUS * 2 || dist < 1e-6) return false;
  const nx = dx / dist;
  const nz = dz / dist;
  // push apart, the lighter car moves more
  const overlap = CAR_RADIUS * 2 - dist;
  a.x -= nx * overlap * (mb / (ma + mb));
  a.z -= nz * overlap * (mb / (ma + mb));
  b.x += nx * overlap * (ma / (ma + mb));
  b.z += nz * overlap * (ma / (ma + mb));

  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (closing <= 0) return true;
  // bouncy, so a hit sends the other car flying
  let impulse = (1.7 * closing) / (1 / ma + 1 / mb);
  if (a.dashing > 0 || b.dashing > 0) impulse *= 1.35;
  a.vx -= (impulse / ma) * nx;
  a.vz -= (impulse / ma) * nz;
  b.vx += (impulse / mb) * nx;
  b.vz += (impulse / mb) * nz;
  return true;
}

/** true once the car's middle is past the edge of the arena. */
export function isOut(car: SumoBody, radius: number): boolean {
  return Math.hypot(car.x, car.z) > radius;
}

/** Starting spots: a ring facing the middle. */
export function startSpot(index: number, count: number): SumoBody {
  const a = (index / Math.max(1, count)) * Math.PI * 2;
  const r = ARENA_START * 0.6;
  return createSumoCar(Math.sin(a) * r, Math.cos(a) * r, a + Math.PI);
}
