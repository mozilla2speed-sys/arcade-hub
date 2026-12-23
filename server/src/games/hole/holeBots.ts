/**
 * Computer players for «Чёрная дыра»: run from bigger holes, hunt smaller ones,
 * otherwise go for the best food nearby.
 */
import type { HoleBonusView, InputState } from '../../../../shared/src/messages.js';
import { KINDS, type CityObject } from '../../../../shared/src/games/hole/city.js';
import { EAT_HOLE_RATIO, type HoleBody } from '../../../../shared/src/games/hole/rules.js';
import { TICK_SEC } from '../../../../shared/src/games/car/prediction.js';

const THINK_SEC = 0.4;

export class HoleBot {
  private think = 0;
  private dir: [number, number] = [0, 0];
  /** 0..1: how well it picks targets */
  readonly skill: number;

  constructor(private readonly rand: () => number) {
    this.skill = rand();
  }

  drive(me: HoleBody, others: HoleBody[], objects: CityObject[], eaten: Uint8Array, bonuses: HoleBonusView[] = []): InputState {
    this.think -= TICK_SEC;
    if (this.think <= 0) {
      // slower thinkers react later
      this.think = THINK_SEC * (1.6 - this.skill) * (0.7 + this.rand() * 0.6);
      this.dir = this.decide(me, others, objects, eaten, bonuses);
    }
    return { up: false, down: false, left: false, right: false, brake: false, sx: this.dir[0], sy: this.dir[1] };
  }

  private decide(
    me: HoleBody,
    others: HoleBody[],
    objects: CityObject[],
    eaten: Uint8Array,
    bonuses: HoleBonusView[],
  ): [number, number] {
    // 1. danger: a hole that could swallow this one, close by
    let fleeX = 0;
    let fleeZ = 0;
    for (const o of others) {
      if (o.r < me.r * EAT_HOLE_RATIO) continue;
      const d = Math.hypot(me.x - o.x, me.z - o.z);
      if (d > o.r * 2.5 + 12) continue;
      fleeX += (me.x - o.x) / (d + 0.1);
      fleeZ += (me.z - o.z) / (d + 0.1);
    }
    if (fleeX || fleeZ) return unit(fleeX, fleeZ);

    // 2. prey: a hole small enough to swallow
    let best: [number, number] | null = null;
    let bestValue = 0;
    for (const o of others) {
      if (me.r < o.r * EAT_HOLE_RATIO) continue;
      const d = Math.hypot(o.x - me.x, o.z - me.z);
      if (d > 30) continue;
      const value = 60 / (d + 5);
      if (value > bestValue) {
        bestValue = value;
        best = [o.x - me.x, o.z - me.z];
      }
    }

    // a bonus close by is worth a detour
    for (const b of bonuses) {
      const d = Math.hypot(b.x - me.x, b.z - me.z);
      if (d > 35) continue;
      const value = (12 + me.r * 3) / (d + 3);
      if (value > bestValue) {
        bestValue = value;
        best = [b.x - me.x, b.z - me.z];
      }
    }

    // 3. food: the most points for the distance, among what fits
    const look = 25 + me.r * 4;
    for (let i = 0; i < objects.length; i++) {
      if (eaten[i]) continue;
      const obj = objects[i];
      const info = KINDS[obj.kind];
      if (info.r > me.r * 0.9) continue;
      const dx = obj.x - me.x;
      const dz = obj.z - me.z;
      if (Math.abs(dx) > look || Math.abs(dz) > look) continue;
      // weaker bots value things more evenly, so they pick worse targets
      const value = Math.pow(info.points, 0.3 + this.skill * 0.7) / (Math.hypot(dx, dz) + 3);
      if (value > bestValue) {
        bestValue = value;
        best = [dx, dz];
      }
    }
    if (best) return unit(best[0], best[1]);
    // nothing near: wander towards the middle of the city
    return unit(-me.x + (this.rand() - 0.5) * 80, -me.z + (this.rand() - 0.5) * 80);
  }
}

function unit(x: number, z: number): [number, number] {
  const len = Math.hypot(x, z) || 1;
  return [x / len, z / len];
}
