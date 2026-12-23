import {
  type ServerMessage,
  type CarState,
  type RacePhase,
  type RaceResultRow,
  FINISH_GRACE_SEC,
  MAX_RACE_SEC,
} from '../../../../shared/src/messages.js';
import {
  type CarBody,
  createCar,
  stepCar,
  resolveCollision,
  placeOnGrid,
} from '../../../../shared/src/games/car/physics.js';
import { getCar, type CarId } from '../../../../shared/src/games/car/cars.js';
import {
  DEFAULT_TRACK,
  getTrack,
  type Track,
  type TrackId,
} from '../../../../shared/src/games/car/tracks.js';
import { TICK_SEC, canDrive } from '../../../../shared/src/games/car/prediction.js';
import { BaseRoom, type PlayerSocket } from '../../rooms/BaseRoom.js';
import { BOT_FILL, BotDriver, pickBots, type Random } from './bots.js';
import { Arsenal } from './weapons.js';

/** A car in the room: a person's, or a bot's (no socket). */
interface Racer {
  id: string;
  nick: string;
  car: CarId;
  color: number;
  body: CarBody;
  /** joined mid-race: stays parked until the next one */
  waiting: boolean;
  socket: PlayerSocket | null;
  bot: BotDriver | null;
}

export interface CarRoomOptions {
  /** fill the grid with computer drivers up to BOT_FILL cars */
  bots?: boolean;
  /** boxes with power-ups on the road */
  weapons?: boolean;
  /** random numbers for the bots and boxes; tests pass a seeded one */
  random?: Random;
  /** a person's best lap of a race, for the shared records */
  onLap?: (track: TrackId, nick: string, car: CarId, seconds: number) => void;
}

const byProgress = (a: Racer, b: Racer) => b.body.progress - a.body.progress;

const LOBBY_WAIT_MS = 4000;
const COUNTDOWN_SEC = 3;
const RESULT_SHOW_MS = 12000;

export class CarRoom extends BaseRoom {
  private cars = new Map<string, Racer>();
  readonly bots: boolean;
  private readonly random: Random;
  /** null: a clean race without power-ups */
  private readonly arsenal: Arsenal | null;
  private readonly onLap: CarRoomOptions['onLap'];
  private botSerial = 0;
  private phase: RacePhase = 'lobby';
  private countdown = 0;
  private phaseTimer = 0; // seconds accumulator
  private nextPlace = 1;
  /** phaseTimer value when the first car finished */
  private firstFinishAt: number | null = null;
  /** ids of cars that did not cross the line in time */
  private dnf = new Set<string>();
  private results: RaceResultRow[] = [];
  private lobbyStableMs = 0;
  /**
   * The room's own clock, ms: advances exactly one tick per tick, so lap times do
   * not depend on how evenly the server's timers fire.
   */
  private clockMs = 0;
  readonly map: TrackId;
  private readonly track: Track;

  constructor(code: string, map: TrackId = DEFAULT_TRACK, options: CarRoomOptions = {}) {
    super(code, 'car');
    this.map = map;
    this.track = getTrack(map);
    this.bots = options.bots ?? false;
    this.random = options.random ?? Math.random;
    this.arsenal = options.weapons ? new Arsenal(this.track, this.random) : null;
    this.onLap = options.onLap;
  }

  get startsSoon(): boolean {
    // after the results the next race is only seconds away
    return this.phase !== 'racing';
  }

  onPlayerJoin(p: PlayerSocket): void {
    const body = createCar();
    placeOnGrid(body, this.track, this.cars.size);
    const waiting = this.phase === 'racing' || this.phase === 'finished';
    this.cars.set(p.id, {
      id: p.id, nick: p.nick, car: p.car, color: p.color, body, waiting, socket: p, bot: null,
    });

    if (this.phase === 'lobby') this.lobbyStableMs = 0;
    if (!waiting) this.regrid();
  }

  onPlayerLeave(p: PlayerSocket): void {
    this.cars.delete(p.id);
    if (this.phase === 'lobby' || this.phase === 'countdown') this.regrid();
  }

  /** Line everybody up for the start, with as many bots as the race needs. */
  private regrid() {
    this.fillWithBots();
    const people = [...this.cars.values()].filter((c) => !c.bot);
    const bots = [...this.cars.values()].filter((c) => c.bot);
    // people start behind a couple of bots, so there is somebody to overtake
    const order = [...bots.slice(0, 2), ...people, ...bots.slice(2)];
    order.forEach((cp, i) => {
      cp.waiting = false;
      placeOnGrid(cp.body, this.track, i);
    });
  }

  private fillWithBots() {
    const people = [...this.cars.values()].filter((c) => !c.bot);
    const want = this.bots && people.length > 0 ? Math.max(0, BOT_FILL - people.length) : 0;
    const bots = [...this.cars.values()].filter((c) => c.bot);
    for (const extra of bots.slice(want)) this.cars.delete(extra.id);
    if (bots.length >= want) return;

    const taken = [...this.cars.values()].map((c) => ({ nick: c.nick, color: c.color }));
    for (const profile of pickBots(want - bots.length, taken, this.random)) {
      const id = `bot-${++this.botSerial}`;
      this.cars.set(id, {
        id, ...profile, body: createCar(), waiting: false, socket: null, bot: new BotDriver(this.random),
      });
    }
  }

  onTick(dt: number): void {
    this.clockMs += dt * 1000;
    const now = this.clockMs;
    this.phaseTimer += dt;

    // Cars that cannot move accept their inputs at once, so none pile up before the start
    for (const cp of this.cars.values()) {
      if (cp.socket && !canDrive(this.phase, cp.waiting)) cp.socket.inputs.drain();
    }

    if (this.phase === 'lobby') {
      this.lobbyStableMs += dt * 1000;
      // Start countdown when at least 1 player and lobby settled
      if (this.cars.size >= 1 && this.lobbyStableMs >= LOBBY_WAIT_MS) {
        this.beginCountdown();
      }
      return;
    }

    if (this.phase === 'countdown') {
      const left = Math.ceil(COUNTDOWN_SEC - this.phaseTimer);
      this.countdown = Math.max(0, left);
      if (this.phaseTimer >= COUNTDOWN_SEC) {
        this.beginRace(now);
      }
      return;
    }

    if (this.phase === 'finished') {
      if (this.phaseTimer >= RESULT_SHOW_MS / 1000) {
        this.resetToLobby();
      }
      return;
    }

    // racing
    const list = [...this.cars.values()].filter((cp) => canDrive(this.phase, cp.waiting));
    const people = list.filter((cp) => !cp.bot);
    // Everyone who started has left: free the room for those waiting
    if (people.length === 0) {
      this.resetToLobby();
      return;
    }

    const leader = Math.max(...people.filter((c) => !c.body.finished).map((c) => c.body.progress));
    for (const cp of list) {
      // stepCar ignores the keys of a finished car and lets it coast
      const spec = getCar(cp.car);
      if (cp.bot) {
        const others = list.filter((o) => o !== cp).map((o) => o.body);
        const gap = Number.isFinite(leader) ? cp.body.progress - leader : 0;
        stepCar(cp.body, cp.bot.drive(cp.body, this.track, spec, others, gap), dt, this.track, spec, now);
        this.arsenal?.launch(cp, list);
        continue;
      }
      // usually one step; see InputQueue for late inputs
      for (const keys of cp.socket!.inputs.next()) {
        stepCar(cp.body, keys, dt, this.track, spec, now);
        this.arsenal?.launch(cp, list);
      }
    }

    this.arsenal?.update(dt, list, (kind, x, z, target) => {
      this.broadcast({ type: 'fx', kind, x: +x.toFixed(1), z: +z.toFixed(1), target });
    });

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        resolveCollision(list[i].body, list[j].body);
        resolveCollision(list[j].body, list[i].body);
      }
    }

    // Cars that crossed the line on the same tick: the one further ahead wins
    const arrived = list
      .filter((cp) => !cp.body.finished && cp.body.laps >= this.track.laps)
      .sort(byProgress);
    for (const cp of arrived) {
      this.finishCar(cp, now);
      cp.body.v *= 0.5;
      this.firstFinishAt ??= this.phaseTimer;
    }

    // bots never hold a race open: once every person is home, the rest are ranked
    const allDone = people.every((c) => c.body.finished);
    const graceOver =
      this.firstFinishAt !== null && this.phaseTimer - this.firstFinishAt >= FINISH_GRACE_SEC;

    if (allDone || graceOver || this.phaseTimer >= MAX_RACE_SEC) {
      // Everyone still on track is ranked by distance covered
      for (const cp of list.filter((c) => !c.body.finished).sort(byProgress)) {
        this.dnf.add(cp.id);
        this.finishCar(cp, now);
      }
      this.endRace();
    }
  }

  private finishCar(cp: Racer, now: number) {
    cp.body.finished = true;
    cp.body.finishPlace = this.nextPlace++;
    cp.body.totalTime = (now - cp.body.raceStart) / 1000;
  }

  private beginCountdown() {
    this.phase = 'countdown';
    this.phaseTimer = 0;
    this.countdown = COUNTDOWN_SEC;
    this.regrid();
    for (const cp of this.cars.values()) {
      cp.body.v = 0;
      cp.body.steer = 0;
    }
  }

  private beginRace(now: number) {
    this.phase = 'racing';
    this.phaseTimer = 0;
    this.nextPlace = 1;
    this.firstFinishAt = null;
    this.dnf.clear();
    this.results = [];
    for (const cp of this.cars.values()) {
      cp.body.raceStart = now;
      cp.body.lapStart = now;
      cp.body.laps = 0;
      cp.body.finished = false;
      cp.body.finishPlace = 0;
      cp.body.best = 0;
      cp.body.v = 0;
      // a fresh driver each race: new strength, nothing left over from the last one
      if (cp.bot) cp.bot = new BotDriver(this.random);
    }
    this.arsenal?.reset();
  }

  private endRace() {
    this.phase = 'finished';
    this.phaseTimer = 0;
    this.results = [...this.cars.values()]
      .filter((cp) => !cp.waiting)
      .map((cp) => ({
        id: cp.id,
        nick: cp.nick,
        place: cp.body.finishPlace || 99,
        best: +cp.body.best.toFixed(1),
        totalTime: +cp.body.totalTime.toFixed(1),
        finished: !this.dnf.has(cp.id),
        ...(cp.bot ? { bot: true } : {}),
      }))
      .sort((a, b) => a.place - b.place);

    this.broadcast({ type: 'race_result', results: this.results });
    for (const cp of this.cars.values()) {
      if (cp.socket && !cp.waiting && cp.body.best > 0) this.onLap?.(this.map, cp.nick, cp.car, +cp.body.best.toFixed(2));
    }
  }

  private resetToLobby() {
    this.arsenal?.reset();
    this.phase = 'lobby';
    this.phaseTimer = 0;
    this.lobbyStableMs = 0;
    this.nextPlace = 1;
    this.results = [];
    this.regrid();
  }

  getStateFor(p: PlayerSocket): ServerMessage {
    const cars: CarState[] = [];
    for (const [id, cp] of this.cars) {
      const b = cp.body;
      // Others must not see a car freeze while it waits for late input: show it
      // where it is heading. Its owner gets the exact state for prediction.
      const ahead =
        id !== p.id && cp.socket && canDrive(this.phase, cp.waiting)
          ? b.v * TICK_SEC * Math.min(cp.socket.inputs.waitingTicks, 4)
          : 0;
      cars.push({
        id,
        x: +(b.x + Math.sin(b.heading) * ahead).toFixed(2),
        z: +(b.z + Math.cos(b.heading) * ahead).toFixed(2),
        heading: +b.heading.toFixed(3),
        v: +b.v.toFixed(2),
        steer: +b.steer.toFixed(3),
        progress: +b.progress.toFixed(2),
        laps: b.laps,
        best: +b.best.toFixed(1),
        lapTime:
          this.phase === 'racing' && !cp.waiting && !b.finished
            ? +((this.clockMs - b.lapStart) / 1000).toFixed(1)
            : 0,
        car: cp.car,
        color: cp.color,
        nick: cp.nick,
        finished: b.finished,
        finishPlace: b.finishPlace,
        waiting: cp.waiting,
        ...(cp.bot ? { bot: true } : {}),
        ...(id === p.id && b.item ? { item: b.item } : {}),
        ...(b.boost > 0 ? { boost: +b.boost.toFixed(2) } : {}),
        ...(b.shield > 0 ? { shield: +b.shield.toFixed(2) } : {}),
        ...(b.stun > 0 ? { stun: +b.stun.toFixed(2) } : {}),
      });
    }
    return {
      type: 'state',
      tick: this.tickCount,
      phase: this.phase,
      countdown: this.phase === 'countdown' ? this.countdown : undefined,
      totalLaps: this.track.laps,
      graceLeft:
        this.phase === 'racing' && this.firstFinishAt !== null
          ? Math.max(0, Math.ceil(FINISH_GRACE_SEC - (this.phaseTimer - this.firstFinishAt)))
          : undefined,
      nextRaceIn:
        this.phase === 'finished'
          ? Math.max(0, Math.ceil(RESULT_SHOW_MS / 1000 - this.phaseTimer))
          : undefined,
      cars,
      ack: p.inputs.ack,
      ...(this.arsenal
        ? { weapons: true, boxesOff: this.arsenal.boxesOff(), shots: this.arsenal.shotStates() }
        : {}),
    };
  }
}
