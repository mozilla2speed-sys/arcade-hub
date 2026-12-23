/** Common protocol between client and server */
import type { CarId } from './games/car/cars.js';
import type { TrackId } from './games/car/tracks.js';
import type { ItemId } from './games/car/items.js';

/** car: Turbo Poyga races; hole: «Чёрная дыра»; sumo: «Сумо», cars on an arena */
export type GameId = 'car' | 'hole' | 'sumo';

export function isGameId(v: unknown): v is GameId {
  return v === 'car' || v === 'hole' || v === 'sumo';
}

export type RacePhase = 'lobby' | 'countdown' | 'racing' | 'finished';

export interface PlayerInfo {
  id: string;
  nick: string;
  car: CarId;
  /** index in CAR_COLORS */
  color: number;
}

// ---- Client → Server ----
export type ClientMessage =
  | {
      type: 'join';
      nick: string;
      code?: string;
      quick?: boolean;
      game: GameId;
      /** used when this join creates the room; otherwise the room's map applies */
      map?: TrackId;
      /** used when this join creates a room by code: fill it with bots (default true) */
      bots?: boolean;
      /** used when this join creates a room by code: power-ups on the road (default true) */
      weapons?: boolean;
      car?: CarId;
      color?: number;
    }
  | { type: 'input'; keys: InputState; seq: number }
  | { type: 'ping'; t: number }
  | { type: 'leave' }
  | { type: 'ready' }; // optional: skip lobby wait

export interface InputState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  brake: boolean;
  /** use the power-up: true on one input per press */
  fire?: boolean;
  /** «Чёрная дыра»: on-screen stick, world x and z, -1..1 (keys are used without it) */
  sx?: number;
  sy?: number;
}

// ---- Server → Client ----
export type ServerMessage =
  | {
      type: 'welcome';
      playerId: string;
      roomCode: string;
      game: GameId;
      map: TrackId;
      players: PlayerInfo[];
    }
  | { type: 'player_joined'; player: PlayerInfo }
  | { type: 'player_left'; playerId: string }
  | {
      type: 'state';
      tick: number;
      phase: RacePhase;
      countdown?: number;
      totalLaps: number;
      /** seconds left to finish, once somebody has finished */
      graceLeft?: number;
      /** seconds until the next race, while results are shown */
      nextRaceIn?: number;
      cars: CarState[];
      /** seq of the receiver's last input applied by the server (-1: none yet) */
      ack: number;
      /** power-ups are on in this room */
      weapons?: boolean;
      /** indices of pickupSpots() whose box is taken right now */
      boxesOff?: number[];
      /** rockets and mines on the track */
      shots?: ShotState[];
    }
  | { type: 'pong'; t: number }
  | { type: 'error'; message: string }
  | { type: 'room_full' }
  | { type: 'countdown'; seconds: number }
  | { type: 'race_result'; results: RaceResultRow[] }
  | {
      type: 'hole_state';
      tick: number;
      phase: HolePhase;
      countdown?: number;
      /** seconds left in the round while playing, until the next round when finished */
      timeLeft: number;
      /** the city of this round: buildCity(seed) */
      seed: number;
      holes: HoleView[];
      /** bonuses lying in the city */
      bonuses?: HoleBonusView[];
      /** objects swallowed since the last state sent to this player */
      eaten?: number[];
      /** every object swallowed so far: sent once, after joining or with a new city */
      eatenAll?: number[];
      ack: number;
    }
  | { type: 'hole_result'; results: HoleResultRow[] }
  | {
      type: 'sumo_state';
      tick: number;
      phase: SumoPhase;
      countdown?: number;
      /** seconds of the fight left; until the next round when finished */
      timeLeft: number;
      /** seconds since the fight began: gives the arena's size, see arenaRadius() */
      fightTime: number;
      cars: SumoCarView[];
      ack: number;
    }
  | { type: 'sumo_result'; results: SumoResultRow[] }
  /** something to show or hear once: an explosion, a saved hit */
  | { type: 'fx'; kind: 'boom' | 'shield'; x: number; z: number; target?: string };

/** GET /api/records: the best results of everybody, measured by the server */
export interface Leaderboard {
  /** best laps per track, fastest first */
  laps: Partial<Record<TrackId, LapRecord[]>>;
  /** best round scores in «Чёрная дыра», highest first */
  hole: HoleRecord[];
  /** true: kept in a database; false: only until the server restarts */
  stored: boolean;
}

export interface LapRecord {
  nick: string;
  seconds: number;
  car: CarId;
  /** when it was set, ms since 1970 */
  at: number;
}

export interface HoleRecord {
  nick: string;
  score: number;
  at: number;
}

/** Players who keep the default nick are not put in the shared table. */
export const DEFAULT_NICK = 'Гонщик';

export type SumoPhase = 'lobby' | 'countdown' | 'fight' | 'finished';

export interface SumoCarView {
  id: string;
  nick: string;
  car: CarId;
  color: number;
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  cooldown: number;
  dashing?: number;
  /** fell off this round, or joined in the middle of it */
  out?: boolean;
  /** rounds won in this room */
  wins: number;
  bot?: boolean;
}

export interface SumoResultRow {
  id: string;
  nick: string;
  place: number;
  wins: number;
  bot?: boolean;
}

export type HolePhase = 'lobby' | 'countdown' | 'playing' | 'finished';

export interface HoleView {
  id: string;
  nick: string;
  color: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  r: number;
  score: number;
  /** swallowed: back in a moment */
  dead?: boolean;
  bot?: boolean;
  /** seconds of bonuses left, present when above zero */
  boost?: number;
  magnet?: number;
}

export interface HoleBonusView {
  id: number;
  kind: 'magnet' | 'speed';
  x: number;
  z: number;
}

export interface HoleResultRow {
  id: string;
  nick: string;
  place: number;
  score: number;
  /** largest size reached, radius in m */
  size: number;
  bot?: boolean;
}

export interface ShotState {
  id: number;
  kind: 'rocket' | 'mine';
  x: number;
  z: number;
  heading: number;
  /** m/s, for drawing between states */
  v: number;
}

export interface CarState {
  id: string;
  x: number;
  z: number;
  heading: number;
  v: number;
  steer: number;
  progress: number;
  laps: number;
  best: number;
  /** current lap, seconds */
  lapTime: number;
  car: CarId;
  color: number;
  nick: string;
  finished: boolean;
  finishPlace: number; // 0 = still racing
  /** joined mid-race, will drive in the next one */
  waiting: boolean;
  /** driven by the server */
  bot?: boolean;
  /** power-up held (only in the owner's own state) */
  item?: ItemId;
  /** seconds left, present when above zero */
  boost?: number;
  shield?: number;
  stun?: number;
}

export interface RaceResultRow {
  id: string;
  nick: string;
  place: number;
  best: number;
  totalTime: number;
  /** false: did not cross the line before the race was closed */
  finished: boolean;
  bot?: boolean;
}

export const TICK_RATE = 20; // Hz
export const TICK_MS = 1000 / TICK_RATE;
export const MAX_PLAYERS_PER_ROOM = 8;
export const MAX_NICK_LEN = 14;
export const MAX_CODE_LEN = 20;
/** Time the others get after the first car crosses the line */
export const FINISH_GRACE_SEC = 30;
/** Hard limit, so a race where nobody finishes still ends */
export const MAX_RACE_SEC = 360;
