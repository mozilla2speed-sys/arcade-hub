/**
 * «Сумо»: up to eight cars on a round arena that shrinks. Push the others off;
 * the last car left wins the round. A new round starts right after.
 */
import type {
  ServerMessage,
  SumoCarView,
  SumoPhase,
  SumoResultRow,
} from '../../../../shared/src/messages.js';
import { getCar, type CarId } from '../../../../shared/src/games/car/cars.js';
import { DEFAULT_TRACK, type TrackId } from '../../../../shared/src/games/car/tracks.js';
import {
  FIGHT_SEC,
  MASS,
  arenaRadius,
  collideSumo,
  createSumoCar,
  isOut,
  startSpot,
  stepSumo,
  type SumoBody,
} from '../../../../shared/src/games/sumo/physics.js';
import { BaseRoom, type PlayerSocket } from '../../rooms/BaseRoom.js';
import { BOT_FILL, pickBots, type Random } from '../car/bots.js';
import { SumoBot } from './sumoBots.js';

const LOBBY_SEC = 4;
const COUNTDOWN_SEC = 3;
const RESULT_SEC = 7;

interface Fighter {
  id: string;
  nick: string;
  car: CarId;
  color: number;
  body: SumoBody;
  /** off the arena this round, or waiting for the next one */
  out: boolean;
  /** place this round, 0 while fighting or waiting */
  place: number;
  wins: number;
  socket: PlayerSocket | null;
  bot: SumoBot | null;
}

export interface SumoRoomOptions {
  bots?: boolean;
  random?: Random;
}

export class SumoRoom extends BaseRoom {
  /** not a race: the field is only here because every room has one */
  readonly map: TrackId = DEFAULT_TRACK;
  readonly bots: boolean;
  private readonly random: Random;
  private fighters = new Map<string, Fighter>();
  private phase: SumoPhase = 'lobby';
  private phaseTimer = 0;
  private botSerial = 0;

  constructor(code: string, options: SumoRoomOptions = {}) {
    super(code, 'sumo');
    this.bots = options.bots ?? false;
    this.random = options.random ?? Math.random;
  }

  get startsSoon(): boolean {
    return this.phase !== 'fight';
  }

  onPlayerJoin(p: PlayerSocket): void {
    const waiting = this.phase === 'fight' || this.phase === 'finished';
    this.fighters.set(p.id, {
      id: p.id, nick: p.nick, car: p.car, color: p.color, body: createSumoCar(),
      out: waiting, place: 0, wins: 0, socket: p, bot: null,
    });
    if (this.phase === 'lobby') this.phaseTimer = 0;
    if (!waiting) this.lineUp();
  }

  onPlayerLeave(p: PlayerSocket): void {
    this.fighters.delete(p.id);
    if (this.phase === 'lobby' || this.phase === 'countdown') this.lineUp();
  }

  /** Fill with bots and put everybody on the starting ring. */
  private lineUp() {
    const people = [...this.fighters.values()].filter((f) => !f.bot);
    const want = this.bots && people.length > 0 ? Math.max(0, BOT_FILL - people.length) : 0;
    const bots = [...this.fighters.values()].filter((f) => f.bot);
    for (const extra of bots.slice(want)) this.fighters.delete(extra.id);
    if (bots.length < want) {
      const taken = [...this.fighters.values()].map((f) => ({ nick: f.nick, color: f.color }));
      for (const profile of pickBots(want - bots.length, taken, this.random)) {
        const id = `bot-${++this.botSerial}`;
        this.fighters.set(id, {
          id, ...profile, body: createSumoCar(), out: false, place: 0, wins: 0,
          socket: null, bot: new SumoBot(this.random),
        });
      }
    }
    const all = [...this.fighters.values()];
    all.forEach((f, i) => {
      f.body = startSpot(i, all.length);
      f.out = false;
      f.place = 0;
    });
  }

  private enter(phase: SumoPhase) {
    this.phase = phase;
    this.phaseTimer = 0;
  }

  onTick(dt: number): void {
    this.phaseTimer += dt;
    for (const f of this.fighters.values()) {
      if (f.socket && (this.phase !== 'fight' || f.out)) f.socket.inputs.drain();
    }

    if (this.phase === 'lobby') {
      // one car alone has nobody to push: wait for a second
      if (this.phaseTimer >= LOBBY_SEC && this.fighters.size > 1) {
        this.lineUp();
        this.enter('countdown');
      }
    } else if (this.phase === 'countdown') {
      if (this.fighters.size < 2) this.enter('lobby');
      else if (this.phaseTimer >= COUNTDOWN_SEC) this.enter('fight');
    } else if (this.phase === 'finished') {
      if (this.phaseTimer >= RESULT_SEC) {
        this.lineUp();
        this.enter('lobby');
      }
    } else {
      this.fight(dt);
    }
  }

  private fight(dt: number) {
    const alive = [...this.fighters.values()].filter((f) => !f.out);
    const radius = arenaRadius(this.phaseTimer);
    for (const f of alive) {
      const spec = getCar(f.car);
      if (f.bot) {
        const others = alive.filter((o) => o !== f).map((o) => o.body);
        stepSumo(f.body, f.bot.drive(f.body, others, radius), dt, spec);
      } else {
        for (const keys of f.socket!.inputs.next()) stepSumo(f.body, keys, dt, spec);
      }
    }
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        collideSumo(alive[i].body, MASS[alive[i].car], alive[j].body, MASS[alive[j].car]);
      }
    }

    // cars that fell on the same tick share a place
    const fallen = alive.filter((f) => isOut(f.body, radius));
    for (const f of fallen) {
      f.out = true;
      f.place = alive.length - fallen.length + 1;
    }
    const standing = alive.filter((f) => !f.out);
    if (standing.length <= 1 || this.phaseTimer >= FIGHT_SEC) this.endRound(standing);
  }

  private endRound(standing: Fighter[]) {
    // time ran out: whoever is closest to the middle holds the arena
    standing.sort((a, b) => Math.hypot(a.body.x, a.body.z) - Math.hypot(b.body.x, b.body.z));
    standing.forEach((f, i) => (f.place = i + 1));
    // nobody left standing (the last two fell together) is a draw: no win counted
    if (standing[0]) standing[0].wins++;

    this.enter('finished');
    const results: SumoResultRow[] = [...this.fighters.values()]
      .filter((f) => f.place > 0)
      .sort((a, b) => a.place - b.place)
      .map((f) => ({ id: f.id, nick: f.nick, place: f.place, wins: f.wins, ...(f.bot ? { bot: true } : {}) }));
    this.broadcast({ type: 'sumo_result', results });
  }

  getStateFor(p: PlayerSocket): ServerMessage {
    const cars: SumoCarView[] = [...this.fighters.values()].map((f) => ({
      id: f.id,
      nick: f.nick,
      car: f.car,
      color: f.color,
      x: +f.body.x.toFixed(2),
      z: +f.body.z.toFixed(2),
      heading: +f.body.heading.toFixed(3),
      vx: +f.body.vx.toFixed(2),
      vz: +f.body.vz.toFixed(2),
      cooldown: +f.body.cooldown.toFixed(2),
      ...(f.body.dashing > 0 ? { dashing: +f.body.dashing.toFixed(2) } : {}),
      ...(f.out ? { out: true } : {}),
      wins: f.wins,
      ...(f.bot ? { bot: true } : {}),
    }));
    const total = this.phase === 'finished' ? RESULT_SEC : FIGHT_SEC;
    const running = this.phase === 'fight' || this.phase === 'finished';
    return {
      type: 'sumo_state',
      tick: this.tickCount,
      phase: this.phase,
      countdown: this.phase === 'countdown' ? Math.max(1, Math.ceil(COUNTDOWN_SEC - this.phaseTimer)) : undefined,
      timeLeft: running ? Math.max(0, Math.ceil(total - this.phaseTimer)) : FIGHT_SEC,
      fightTime: this.phase === 'fight' ? +this.phaseTimer.toFixed(2) : 0,
      cars,
      ack: p.inputs.ack,
    };
  }
}
