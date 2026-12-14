/**
 * Power-ups on the server: boxes along the road, rockets and mines.
 * Nitro and shield change only their owner's car, so the shared physics does
 * them (see shared/src/games/car/items.ts); everything that flies or lies on the
 * road is simulated here and sent to clients in the state.
 */
import type { ShotState } from '../../../../shared/src/messages.js';
import { hitCar, type CarBody } from '../../../../shared/src/games/car/physics.js';
import {
  BOX_RESPAWN_SEC,
  PICKUP_RADIUS,
  pickupSpots,
  rollItem,
  type BoxSpot,
} from '../../../../shared/src/games/car/items.js';
import type { Track } from '../../../../shared/src/games/car/tracks.js';

export const ROCKET_SPEED = 72;
export const ROCKET_LIFE_SEC = 3;
/** rad/s a rocket can turn towards its target */
const ROCKET_TURN = 2.6;
/** how far ahead a rocket looks for a target, m */
export const ROCKET_RANGE = 200;
export const MINE_LIFE_SEC = 30;
const HIT_RADIUS = 2.6;
/** a car cannot hit itself with what it just launched */
const OWNER_SAFE_SEC = 1.5;

export interface ArmedCar {
  id: string;
  body: CarBody;
}

interface Shot {
  id: number;
  kind: 'rocket' | 'mine';
  owner: string;
  target: string | null;
  x: number;
  z: number;
  heading: number;
  v: number;
  age: number;
}

export type FxListener = (kind: 'boom' | 'shield', x: number, z: number, target?: string) => void;

export class Arsenal {
  readonly spots: BoxSpot[];
  /** seconds until each box is back, 0 = on the road */
  private boxes: number[];
  private shots: Shot[] = [];
  private serial = 0;

  constructor(
    track: Track,
    private readonly rand: () => number,
  ) {
    this.spots = pickupSpots(track);
    this.boxes = this.spots.map(() => 0);
  }

  reset() {
    this.boxes.fill(0);
    this.shots = [];
  }

  /** Launch what a car fired on its last physics step. */
  launch(owner: ArmedCar, cars: ArmedCar[]) {
    const kind = owner.body.used;
    if (kind !== 'rocket' && kind !== 'mine') return;
    const b = owner.body;
    const dir = kind === 'rocket' ? 3.5 : -3.5;
    const shot: Shot = {
      id: ++this.serial,
      kind,
      owner: owner.id,
      target: null,
      x: b.x + Math.sin(b.heading) * dir,
      z: b.z + Math.cos(b.heading) * dir,
      heading: b.heading,
      v: kind === 'rocket' ? Math.max(ROCKET_SPEED, b.v + 25) : 0,
      age: 0,
    };
    if (kind === 'rocket') {
      // the nearest car ahead on the road
      let best = ROCKET_RANGE;
      for (const c of cars) {
        const ahead = c.body.progress - b.progress;
        if (c.id === owner.id || c.body.finished || ahead <= 0 || ahead >= best) continue;
        best = ahead;
        shot.target = c.id;
      }
    }
    this.shots.push(shot);
  }

  /**
   * One tick: boxes come back, cars pick them up, rockets fly, everything that
   * touches a car goes off.
   */
  update(dt: number, cars: ArmedCar[], fx: FxListener) {
    for (let i = 0; i < this.boxes.length; i++) this.boxes[i] = Math.max(0, this.boxes[i] - dt);
    this.pickUp(cars);

    const byId = new Map(cars.map((c) => [c.id, c]));
    const kept: Shot[] = [];
    for (const s of this.shots) {
      s.age += dt;
      if (s.kind === 'rocket') this.fly(s, byId.get(s.target ?? ''), dt);
      const life = s.kind === 'rocket' ? ROCKET_LIFE_SEC : MINE_LIFE_SEC;
      const victim = cars.find(
        (c) =>
          !c.body.finished &&
          (c.id !== s.owner || s.age > OWNER_SAFE_SEC) &&
          Math.hypot(c.body.x - s.x, c.body.z - s.z) < HIT_RADIUS,
      );
      if (victim) {
        const hurt = hitCar(victim.body);
        fx(hurt ? 'boom' : 'shield', s.x, s.z, victim.id);
        continue;
      }
      if (s.age < life) kept.push(s);
      else if (s.kind === 'rocket') fx('boom', s.x, s.z);
    }
    this.shots = kept;
  }

  private pickUp(cars: ArmedCar[]) {
    const order = [...cars].filter((c) => !c.body.finished).sort((a, b) => b.body.progress - a.body.progress);
    for (const [rank, c] of order.entries()) {
      if (c.body.item || c.body.stun > 0) continue;
      for (let i = 0; i < this.spots.length; i++) {
        if (this.boxes[i] > 0) continue;
        const spot = this.spots[i];
        if (Math.hypot(c.body.x - spot.x, c.body.z - spot.z) > PICKUP_RADIUS) continue;
        this.boxes[i] = BOX_RESPAWN_SEC;
        c.body.item = rollItem(order.length > 1 ? rank / (order.length - 1) : 1, this.rand);
        break;
      }
    }
  }

  private fly(s: Shot, target: ArmedCar | undefined, dt: number) {
    if (target && !target.body.finished) {
      const want = Math.atan2(target.body.x - s.x, target.body.z - s.z);
      const diff = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading));
      s.heading += Math.max(-ROCKET_TURN * dt, Math.min(ROCKET_TURN * dt, diff));
    }
    s.x += Math.sin(s.heading) * s.v * dt;
    s.z += Math.cos(s.heading) * s.v * dt;
  }

  /** Indices of boxes that are taken. */
  boxesOff(): number[] {
    const off: number[] = [];
    this.boxes.forEach((t, i) => t > 0 && off.push(i));
    return off;
  }

  shotStates(): ShotState[] {
    return this.shots.map((s) => ({
      id: s.id,
      kind: s.kind,
      x: +s.x.toFixed(2),
      z: +s.z.toFixed(2),
      heading: +s.heading.toFixed(3),
      v: +s.v.toFixed(1),
    }));
  }

}
