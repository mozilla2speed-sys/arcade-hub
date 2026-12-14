/**
 * Computer drivers that fill a race when there are few people. They drive with
 * the shared autopilot, so the server moves them with the same physics as
 * everybody else, and clients draw them like any other remote car.
 */
import type { InputState } from '../../../../shared/src/messages.js';
import { CARS, CAR_COLORS, type CarId, type CarSpec } from '../../../../shared/src/games/car/cars.js';
import { autopilot } from '../../../../shared/src/games/car/autopilot.js';
import type { CarBody } from '../../../../shared/src/games/car/physics.js';
import { pointAt, type Track } from '../../../../shared/src/games/car/tracks.js';
import { TICK_SEC } from '../../../../shared/src/games/car/prediction.js';

/** A race with bots has at least this many cars, people included. */
export const BOT_FILL = 6;

export const BOT_NAMES = [
  'Шустрик', 'Турбо-Бобр', 'Ракета', 'Молния', 'Дрифт-Кот', 'Вираж', 'Фара', 'Педаль',
];

/** How far a bot looks for a car to go around, m */
const OVERTAKE_LOOK = 16;
const STUCK_AFTER_SEC = 1.5;
const REVERSE_SEC = 1.1;

export type Random = () => number;

export interface BotProfile {
  nick: string;
  car: CarId;
  color: number;
}

/** Names, cars and colours for `count` bots, avoiding colours people already took. */
export function pickBots(count: number, taken: { nick: string; color: number }[], rand: Random): BotProfile[] {
  const names = BOT_NAMES.filter((n) => !taken.some((t) => t.nick === n));
  const used = taken.map((t) => t.color);
  const out: BotProfile[] = [];
  for (let i = 0; i < count; i++) {
    const free = CAR_COLORS.map((_, k) => k).filter((k) => !used.includes(k));
    const color = free.length ? free[Math.floor(rand() * free.length)] : Math.floor(rand() * CAR_COLORS.length);
    used.push(color);
    const name = names.splice(Math.floor(rand() * names.length), 1)[0] ?? `Бот ${i + 1}`;
    out.push({ nick: name, car: CARS[Math.floor(rand() * CARS.length)].id, color });
  }
  return out;
}

export class BotDriver {
  /** 0 = slowest bot, 1 = strongest */
  readonly skill: number;
  private lane: number;
  private laneTarget: number;
  private laneTimer = 0;
  private mood = 0;
  private moodTimer = 0;
  private stuckFor = 0;
  private reverseFor = 0;
  /** seconds the current power-up has been held */
  private holding = 0;
  /** how long this bot thinks before using a power-up */
  private readonly patience: number;

  constructor(private readonly rand: Random, skill = rand()) {
    this.skill = skill;
    this.lane = this.laneTarget = (rand() - 0.5) * 4;
    this.patience = 0.4 + rand() * 1.2;
  }

  /**
   * Keys for one tick.
   * `others`: every other car in the race.
   * `gap`: metres this bot is ahead (+) of the best person still racing, or 0 if unknown.
   */
  drive(car: CarBody, track: Track, spec: CarSpec, others: CarBody[], gap: number): InputState {
    if (this.reverseFor > 0) {
      this.reverseFor -= TICK_SEC;
      const turn = this.steerTowardsRoad(car, track);
      // reversing turns the nose the other way round
      return { up: false, down: true, left: turn < 0, right: turn > 0, brake: false };
    }
    if (Math.abs(car.v) < 1.2 && car.progress > 0) {
      this.stuckFor += TICK_SEC;
      if (this.stuckFor > STUCK_AFTER_SEC) {
        this.stuckFor = 0;
        this.reverseFor = REVERSE_SEC;
      }
    } else {
      this.stuckFor = 0;
    }

    this.wander(track);
    this.avoid(car, track, others);
    this.lane += (this.laneTarget - this.lane) * Math.min(1, 2.5 * TICK_SEC);

    const keys = autopilot(car, track, spec, { lane: this.lane, pace: this.pace(gap) });
    keys.fire = this.wantsToFire(car, track, others);
    return keys;
  }

  /** Use the power-up when it is likely to help: true for a single tick. */
  private wantsToFire(car: CarBody, track: Track, others: CarBody[]): boolean {
    if (!car.item) {
      this.holding = 0;
      return false;
    }
    this.holding += TICK_SEC;
    if (this.holding < this.patience) return false;
    const gaps = others.filter((o) => !o.finished).map((o) => o.progress - car.progress);
    let use = false;
    switch (car.item) {
      case 'nitro': {
        // on a straight, where the extra speed is not wasted on braking
        const a = pointAt(track, car.progress + 10);
        const b = pointAt(track, car.progress + 70);
        use = a.tx * b.tx + a.tz * b.tz > 0.93 && car.v > 12;
        break;
      }
      case 'rocket':
        use = gaps.some((g) => g > 6 && g < 90);
        break;
      case 'mine':
        use = gaps.some((g) => g < -4 && g > -45) || this.holding > 8;
        break;
      case 'shield':
        use = true;
        break;
    }
    // hold off a little longer now and then, so bots are not perfectly predictable
    return use && this.rand() < 0.5;
  }

  /** Share of full speed: weaker bots are slower, and bots wait for or chase people. */
  private pace(gap: number): number {
    let pace = 0.84 + 0.12 * this.skill + this.mood;
    // rubber band: keep the race close, without letting bots outrun their car
    if (gap > 30) pace -= Math.min(0.18, (gap - 30) / 600);
    else if (gap < -50) pace += Math.min(0.06, (-gap - 50) / 1500);
    return Math.min(1, Math.max(0.66, pace));
  }

  /** Small changes of lane and pace now and then, so bots do not drive in a line. */
  private wander(track: Track) {
    this.moodTimer -= TICK_SEC;
    if (this.moodTimer <= 0) {
      this.moodTimer = 3 + this.rand() * 4;
      this.mood = (this.rand() - 0.5) * 0.04;
    }
    this.laneTimer -= TICK_SEC;
    if (this.laneTimer <= 0) {
      this.laneTimer = 4 + this.rand() * 5;
      this.laneTarget = (this.rand() - 0.5) * track.halfWidth;
    }
  }

  /** Move over to pass a car just ahead in the same lane. */
  private avoid(car: CarBody, track: Track, others: CarBody[]) {
    const limit = track.halfWidth * 0.55;
    for (const o of others) {
      const ahead = o.progress - car.progress;
      if (ahead <= 2 || ahead > OVERTAKE_LOOK || o.finished) continue;
      const side = lateral(track, o);
      if (Math.abs(side - this.lane) > 2.6) continue;
      // pass on the side with more room
      this.laneTarget = side > 0 ? Math.max(-limit, side - 3.5) : Math.min(limit, side + 3.5);
      this.laneTimer = 2;
      return;
    }
  }

  /** Signed steering towards the direction of the road (+ = left). */
  private steerTowardsRoad(car: CarBody, track: Track) {
    const p = pointAt(track, car.progress + 4);
    const want = Math.atan2(p.x - car.x, p.z - car.z);
    return Math.atan2(Math.sin(want - car.heading), Math.cos(want - car.heading));
  }
}

/** Metres to the left (+) of the centre line, as the autopilot's `lane` counts them. */
function lateral(track: Track, car: CarBody) {
  const p = pointAt(track, car.progress);
  return (car.x - p.x) * p.tz - (car.z - p.z) * p.tx;
}

/** Small repeatable random generator (for tests and per-room variety). */
export function seededRandom(seed: number): Random {
  let s = seed % 2147483647 || 1;
  if (s < 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
