/**
 * «Чёрная дыра»: every player is a hole in the ground of a city. Swallow things
 * smaller than you to grow, swallow smaller holes, avoid bigger ones. The
 * biggest score after ROUND_SEC wins.
 */
import type {
  HoleBonusView,
  HolePhase,
  HoleResultRow,
  HoleView,
  ServerMessage,
} from '../../../../shared/src/messages.js';
import { DEFAULT_TRACK, type TrackId } from '../../../../shared/src/games/car/tracks.js';
import { CITY_HALF, KINDS, buildCity, type CityObject } from '../../../../shared/src/games/hole/city.js';
import {
  BONUS_PICKUP,
  HOLE_POINTS,
  MAGNET_REACH,
  applyBonus,
  RESPAWN_SEC,
  ROUND_SEC,
  START_RADIUS,
  canSwallow,
  canSwallowHole,
  createHole,
  growBy,
  stepHole,
  type HoleBody,
} from '../../../../shared/src/games/hole/rules.js';
import { BaseRoom, type PlayerSocket } from '../../rooms/BaseRoom.js';
import { BOT_FILL, pickBots, type Random } from '../car/bots.js';
import { HoleBot } from './holeBots.js';

const LOBBY_SEC = 4;
const COUNTDOWN_SEC = 3;
const RESULT_SEC = 10;
/** bonuses lying in the city at once */
export const BONUS_COUNT = 6;
/** a taken bonus is replaced somewhere else after this long, s */
const BONUS_RESPAWN_SEC = 5;

interface Player {
  id: string;
  nick: string;
  color: number;
  body: HoleBody;
  score: number;
  /** largest radius this round */
  best: number;
  /** seconds until a swallowed hole is back, 0 = in play */
  dead: number;
  socket: PlayerSocket | null;
  bot: HoleBot | null;
}

export interface HoleRoomOptions {
  bots?: boolean;
  random?: Random;
  /** a person's score at the end of a round, for the shared records */
  onScore?: (nick: string, score: number) => void;
}

export class HoleRoom extends BaseRoom {
  /** not a race: the field is only here because every room has one */
  readonly map: TrackId = DEFAULT_TRACK;
  readonly bots: boolean;
  private readonly random: Random;
  private readonly onScore: HoleRoomOptions['onScore'];
  private holes = new Map<string, Player>();
  private phase: HolePhase = 'lobby';
  private phaseTimer = 0;
  private seed = 1;
  private objects: CityObject[] = [];
  private eaten = new Uint8Array(0);
  /** swallowed objects in order, so each player gets only what is new to them */
  private eatLog: number[] = [];
  /** per player: how much of eatLog they have; missing = needs the full list */
  private sent = new Map<string, number>();
  private botSerial = 0;
  private bonuses: HoleBonusView[] = [];
  /** seconds until each missing bonus is placed again */
  private bonusTimers: number[] = [];
  private bonusSerial = 0;

  constructor(code: string, options: HoleRoomOptions = {}) {
    super(code, 'hole');
    this.bots = options.bots ?? false;
    this.random = options.random ?? Math.random;
    this.onScore = options.onScore;
    this.newCity();
  }

  get startsSoon(): boolean {
    return this.phase !== 'playing' || ROUND_SEC - this.phaseTimer > 45;
  }

  onPlayerJoin(p: PlayerSocket): void {
    const body = createHole();
    this.holes.set(p.id, {
      id: p.id, nick: p.nick, color: p.color, body, score: 0, best: START_RADIUS, dead: 0, socket: p, bot: null,
    });
    this.spawn(this.holes.get(p.id)!);
    this.sent.delete(p.id);
    if (this.phase === 'lobby') this.phaseTimer = 0;
    this.fillWithBots();
  }

  onPlayerLeave(p: PlayerSocket): void {
    this.holes.delete(p.id);
    this.sent.delete(p.id);
    this.fillWithBots();
  }

  private fillWithBots() {
    const people = [...this.holes.values()].filter((h) => !h.bot);
    const want = this.bots && people.length > 0 ? Math.max(0, BOT_FILL - people.length) : 0;
    const bots = [...this.holes.values()].filter((h) => h.bot);
    for (const extra of bots.slice(want)) this.holes.delete(extra.id);
    if (bots.length >= want) return;
    const taken = [...this.holes.values()].map((h) => ({ nick: h.nick, color: h.color }));
    for (const profile of pickBots(want - bots.length, taken, this.random)) {
      const id = `bot-${++this.botSerial}`;
      const bot: Player = {
        id, nick: profile.nick, color: profile.color, body: createHole(), score: 0, best: START_RADIUS, dead: 0,
        socket: null, bot: new HoleBot(this.random),
      };
      this.holes.set(id, bot);
      this.spawn(bot);
    }
  }

  /** A fresh small hole as far as possible from the others. */
  private spawn(h: Player) {
    let best = { x: 0, z: 0 };
    let bestGap = -1;
    for (let i = 0; i < 16; i++) {
      const x = (this.random() * 2 - 1) * (CITY_HALF - 15);
      const z = (this.random() * 2 - 1) * (CITY_HALF - 15);
      let gap = Infinity;
      for (const o of this.holes.values()) {
        if (o === h || o.dead > 0) continue;
        gap = Math.min(gap, Math.hypot(o.body.x - x, o.body.z - z) - o.body.r);
      }
      if (gap > bestGap) {
        bestGap = gap;
        best = { x, z };
      }
    }
    h.body = createHole(best.x, best.z);
    h.dead = 0;
  }

  private newCity() {
    this.seed = 1 + Math.floor(this.random() * 1e9);
    this.objects = buildCity(this.seed);
    this.eaten = new Uint8Array(this.objects.length);
    this.eatLog = [];
    this.sent.clear();
    this.bonuses = [];
    this.bonusTimers = [];
    for (let i = 0; i < BONUS_COUNT; i++) this.placeBonus();
  }

  /** A bonus at a random spot, not right under a hole. */
  private placeBonus() {
    for (let tries = 0; tries < 10; tries++) {
      const x = (this.random() * 2 - 1) * (CITY_HALF - 10);
      const z = (this.random() * 2 - 1) * (CITY_HALF - 10);
      if ([...this.holes.values()].some((h) => Math.hypot(h.body.x - x, h.body.z - z) < h.body.r + 15)) continue;
      this.bonuses.push({ id: ++this.bonusSerial, kind: this.random() < 0.5 ? 'magnet' : 'speed', x: +x.toFixed(1), z: +z.toFixed(1) });
      return;
    }
    this.bonusTimers.push(1); // crowded: try again in a second
  }

  private updateBonuses(dt: number, alive: Player[]) {
    this.bonusTimers = this.bonusTimers.map((t) => t - dt);
    const due = this.bonusTimers.filter((t) => t <= 0).length;
    this.bonusTimers = this.bonusTimers.filter((t) => t > 0);
    for (let i = 0; i < due; i++) this.placeBonus();
    this.bonuses = this.bonuses.filter((b) => {
      const taker = alive.find((h) => Math.hypot(h.body.x - b.x, h.body.z - b.z) <= h.body.r + BONUS_PICKUP);
      if (!taker) return true;
      applyBonus(taker.body, b.kind);
      this.bonusTimers.push(BONUS_RESPAWN_SEC);
      return false;
    });
  }

  onTick(dt: number): void {
    this.phaseTimer += dt;
    const playing = this.phase === 'playing';
    for (const h of this.holes.values()) {
      if (h.socket && !playing) h.socket.inputs.drain();
    }

    if (this.phase === 'lobby') {
      if (this.phaseTimer >= LOBBY_SEC && [...this.holes.values()].some((h) => !h.bot)) {
        this.phase = 'countdown';
        this.phaseTimer = 0;
      }
      return;
    }
    if (this.phase === 'countdown') {
      if (this.phaseTimer >= COUNTDOWN_SEC) {
        this.phase = 'playing';
        this.phaseTimer = 0;
      }
      return;
    }
    if (this.phase === 'finished') {
      if (this.phaseTimer >= RESULT_SEC) this.newRound();
      return;
    }

    this.play(dt);
    if (this.phaseTimer >= ROUND_SEC) this.endRound();
  }

  private play(dt: number) {
    const all = [...this.holes.values()];
    const alive = all.filter((h) => h.dead === 0);

    for (const h of all) {
      if (h.dead > 0) {
        h.dead = Math.max(0, h.dead - dt);
        if (h.dead === 0) this.spawn(h);
        continue;
      }
      if (h.bot) {
        const others = alive.filter((o) => o !== h).map((o) => o.body);
        stepHole(h.body, h.bot.drive(h.body, others, this.objects, this.eaten, this.bonuses), dt);
      } else {
        for (const keys of h.socket!.inputs.next()) stepHole(h.body, keys, dt);
      }
    }

    this.updateBonuses(dt, alive);

    // swallow city objects
    for (const h of alive) {
      const reach = h.body.r + (h.body.magnet > 0 ? MAGNET_REACH : 0) + 1;
      for (let i = 0; i < this.objects.length; i++) {
        if (this.eaten[i]) continue;
        const obj = this.objects[i];
        if (Math.abs(obj.x - h.body.x) > reach || Math.abs(obj.z - h.body.z) > reach) continue;
        if (!canSwallow(h.body, obj)) continue;
        this.eaten[i] = 1;
        this.eatLog.push(i);
        const info = KINDS[obj.kind];
        growBy(h.body, info.grow);
        h.score += info.points;
      }
      h.best = Math.max(h.best, h.body.r);
    }

    // swallow each other: the biggest first
    alive.sort((a, b) => b.body.r - a.body.r);
    for (const big of alive) {
      if (big.dead > 0) continue;
      for (const small of alive) {
        if (small === big || small.dead > 0 || !canSwallowHole(big.body, small.body)) continue;
        growBy(big.body, small.body.r * small.body.r * 0.5);
        big.score += HOLE_POINTS + Math.round(small.body.r * 10);
        big.best = Math.max(big.best, big.body.r);
        small.dead = RESPAWN_SEC;
        small.body.vx = small.body.vz = 0;
      }
    }
  }

  private endRound() {
    this.phase = 'finished';
    this.phaseTimer = 0;
    const results: HoleResultRow[] = [...this.holes.values()]
      .sort((a, b) => b.score - a.score)
      .map((h, i) => ({
        id: h.id,
        nick: h.nick,
        place: i + 1,
        score: h.score,
        size: +h.best.toFixed(1),
        ...(h.bot ? { bot: true } : {}),
      }));
    this.broadcast({ type: 'hole_result', results });
    for (const h of this.holes.values()) if (!h.bot && h.score > 0) this.onScore?.(h.nick, h.score);
  }

  private newRound() {
    this.phase = 'lobby';
    this.phaseTimer = 0;
    this.newCity();
    for (const h of this.holes.values()) {
      h.score = 0;
      h.best = START_RADIUS;
      if (h.bot) h.bot = new HoleBot(this.random);
    }
    for (const h of this.holes.values()) h.dead = 1; // spread out without seeing each other
    for (const h of this.holes.values()) this.spawn(h);
  }

  getStateFor(p: PlayerSocket): ServerMessage {
    const holes: HoleView[] = [];
    for (const h of this.holes.values()) {
      const b = h.body;
      holes.push({
        id: h.id,
        nick: h.nick,
        color: h.color,
        x: +b.x.toFixed(2),
        z: +b.z.toFixed(2),
        vx: +b.vx.toFixed(2),
        vz: +b.vz.toFixed(2),
        r: +b.r.toFixed(3),
        score: h.score,
        ...(h.dead > 0 ? { dead: true } : {}),
        ...(h.bot ? { bot: true } : {}),
        ...(b.boost > 0 ? { boost: +b.boost.toFixed(2) } : {}),
        ...(b.magnet > 0 ? { magnet: +b.magnet.toFixed(2) } : {}),
      });
    }
    const had = this.sent.get(p.id);
    this.sent.set(p.id, this.eatLog.length);
    const timeLeft =
      this.phase === 'playing'
        ? Math.max(0, Math.ceil(ROUND_SEC - this.phaseTimer))
        : this.phase === 'finished'
          ? Math.max(0, Math.ceil(RESULT_SEC - this.phaseTimer))
          : ROUND_SEC;
    return {
      type: 'hole_state',
      tick: this.tickCount,
      phase: this.phase,
      countdown: this.phase === 'countdown' ? Math.max(1, Math.ceil(COUNTDOWN_SEC - this.phaseTimer)) : undefined,
      timeLeft,
      seed: this.seed,
      holes,
      bonuses: this.bonuses,
      ...(had === undefined ? { eatenAll: [...this.eatLog] } : had < this.eatLog.length ? { eaten: this.eatLog.slice(had) } : {}),
      ack: p.inputs.ack,
    };
  }
}
