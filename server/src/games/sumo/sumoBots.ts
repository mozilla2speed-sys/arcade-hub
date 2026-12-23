/** Computer drivers for «Сумо»: ram the nearest car, but keep off the edge. */
import type { InputState } from '../../../../shared/src/messages.js';
import type { SumoBody } from '../../../../shared/src/games/sumo/physics.js';
import { TICK_SEC } from '../../../../shared/src/games/car/prediction.js';

export class SumoBot {
  /** 0..1: how precisely it aims and how early it notices the edge */
  readonly skill: number;
  private aimNoise = 0;
  private noiseFor = 0;

  constructor(private readonly rand: () => number) {
    this.skill = rand();
  }

  drive(me: SumoBody, others: SumoBody[], radius: number): InputState {
    this.noiseFor -= TICK_SEC;
    if (this.noiseFor <= 0) {
      this.noiseFor = 0.6 + this.rand() * 0.8;
      this.aimNoise = (this.rand() - 0.5) * (1.4 - this.skill) * 0.7;
    }

    const fromMiddle = Math.hypot(me.x, me.z);
    const outward = fromMiddle > 0.1 ? (me.vx * me.x + me.vz * me.z) / fromMiddle : 0;
    // how soon the edge is reached at the current outward speed
    const room = radius - fromMiddle;
    const danger = room < 4 + (1 - this.skill) * 2 || (outward > 1 && room / outward < 0.9);

    let tx = 0;
    let tz = 0;
    let target: SumoBody | null = null;
    if (!danger) {
      let best = Infinity;
      for (const o of others) {
        // a car near the edge is the easiest to push off
        const score = Math.hypot(o.x - me.x, o.z - me.z) - (Math.hypot(o.x, o.z) / radius) * 6;
        if (score < best) {
          best = score;
          target = o;
        }
      }
      if (target) {
        // hit it a little on the side facing the middle, so it goes outwards
        const len = Math.hypot(target.x, target.z) || 1;
        tx = target.x - (target.x / len) * 0.8;
        tz = target.z - (target.z / len) * 0.8;
      }
    }

    const want = Math.atan2(tx - me.x, tz - me.z);
    const error = Math.atan2(Math.sin(want - me.heading), Math.cos(want - me.heading)) + this.aimNoise;
    const facing = Math.abs(error);
    const distance = target ? Math.hypot(target.x - me.x, target.z - me.z) : 0;
    return {
      up: danger ? facing < 1.8 : true,
      down: danger && facing > 2.2,
      left: error > 0.08,
      right: error < -0.08,
      brake: false,
      // a dash straight at the target, or straight back to safety
      fire: (target !== null && distance < 9 && facing < 0.25 + this.skill * 0.1) || (danger && facing < 0.4 && room < 3),
    };
  }
}
