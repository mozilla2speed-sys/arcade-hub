/**
 * A simple driver that follows the centre line. Used by tests to prove every
 * car can finish every map, by the menu background, and by the server's bots.
 */
import type { InputState } from '../../messages.js';
import type { CarSpec } from './cars.js';
import type { CarBody } from './physics.js';
import { pointAt, type Track } from './tracks.js';

export interface DriveStyle {
  /** metres to the left (+) or right (-) of the centre line to aim for */
  lane?: number;
  /** share of the safe speed to drive at, 1 = as fast as it can */
  pace?: number;
}

export function autopilot(car: CarBody, track: Track, spec: CarSpec, style: DriveStyle = {}): InputState {
  const lane = style.lane ?? 0;
  const pace = style.pace ?? 1;
  const ahead = pointAt(track, car.progress + 7 + Math.abs(car.v) * 0.35);
  const aimX = ahead.x + ahead.tz * lane;
  const aimZ = ahead.z - ahead.tx * lane;
  const want = Math.atan2(aimX - car.x, aimZ - car.z);
  const error = Math.atan2(Math.sin(want - car.heading), Math.cos(want - car.heading));

  // slow down for the sharpest bend ahead that can still be braked for
  const grip = spec.grip * track.grip;
  let limit = spec.vmax;
  for (let d = 4; d < 90; d += 4) {
    const a = pointAt(track, car.progress + d - 4);
    const b = pointAt(track, car.progress + d + 4);
    const bend = Math.acos(Math.max(-1, Math.min(1, a.tx * b.tx + a.tz * b.tz))) / 8;
    if (bend < 1e-3) continue;
    // a little faster than the grip alone allows: the steering assist scrubs the rest
    const corner = Math.sqrt((grip * 1.45) / bend);
    limit = Math.min(limit, Math.sqrt(corner * corner + 2 * spec.brake * 0.6 * Math.max(0, d - 6)));
  }
  limit *= pace;

  return {
    up: car.v < limit,
    down: car.v > limit + 2 && car.v > 6,
    left: error > 0.025,
    right: error < -0.025,
    brake: false,
  };
}
