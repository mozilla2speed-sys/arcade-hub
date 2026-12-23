/**
 * The shared table of records, in memory. One entry per nick (case and spaces
 * ignored) in each table, and only the best TOP of them are kept.
 */
import {
  DEFAULT_NICK,
  type HoleRecord,
  type LapRecord,
  type Leaderboard,
} from '../../../shared/src/messages.js';
import type { CarId } from '../../../shared/src/games/car/cars.js';
import type { TrackId } from '../../../shared/src/games/car/tracks.js';

export const TOP = 10;

export const nickKey = (nick: string) => nick.trim().toLowerCase().replace(/\s+/g, ' ');

/** Only a real name goes in the table: not empty, not the default one. */
export function countsForRecords(nick: string): boolean {
  const key = nickKey(nick);
  return key !== '' && key !== nickKey(DEFAULT_NICK);
}

export class Board {
  private laps = new Map<TrackId, LapRecord[]>();
  private hole: HoleRecord[] = [];

  /** true if the lap made it into the table (new entry or a better time). */
  addLap(track: TrackId, nick: string, car: CarId, seconds: number, at = Date.now()): boolean {
    if (!countsForRecords(nick) || !(seconds > 0)) return false;
    const list = this.laps.get(track) ?? [];
    const key = nickKey(nick);
    const old = list.find((r) => nickKey(r.nick) === key);
    if (old && old.seconds <= seconds) return false;
    const next = list.filter((r) => r !== old);
    next.push({ nick: nick.trim(), seconds, car, at });
    next.sort((a, b) => a.seconds - b.seconds || a.at - b.at);
    const kept = next.slice(0, TOP);
    this.laps.set(track, kept);
    return kept.some((r) => nickKey(r.nick) === key && r.seconds === seconds);
  }

  addHole(nick: string, score: number, at = Date.now()): boolean {
    if (!countsForRecords(nick) || !(score > 0)) return false;
    const key = nickKey(nick);
    const old = this.hole.find((r) => nickKey(r.nick) === key);
    if (old && old.score >= score) return false;
    const next = this.hole.filter((r) => r !== old);
    next.push({ nick: nick.trim(), score, at });
    next.sort((a, b) => b.score - a.score || a.at - b.at);
    this.hole = next.slice(0, TOP);
    return this.hole.some((r) => nickKey(r.nick) === key && r.score === score);
  }

  snapshot(stored: boolean): Leaderboard {
    return { laps: Object.fromEntries(this.laps), hole: [...this.hole], stored };
  }
}
