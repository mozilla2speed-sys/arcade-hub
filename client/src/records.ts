/**
 * Personal records, kept on this device: best lap per track and best score in
 * «Чёрная дыра». Nothing is sent anywhere.
 */
import type { TrackId } from '../../shared/src/games/car/tracks.js';

const KEY = 'turbo_records';

export interface Records {
  /** best lap per track, seconds */
  laps: Partial<Record<TrackId, number>>;
  /** best score in one round of «Чёрная дыра» */
  hole: number;
}

const empty = (): Records => ({ laps: {}, hole: 0 });

/** Read what is stored, ignoring anything malformed. */
export function parseRecords(raw: string | null): Records {
  const out = empty();
  try {
    const data = JSON.parse(raw ?? '{}') as Partial<Records>;
    for (const [track, lap] of Object.entries(data.laps ?? {})) {
      if (typeof lap === 'number' && Number.isFinite(lap) && lap > 0) out.laps[track as TrackId] = lap;
    }
    if (typeof data.hole === 'number' && Number.isFinite(data.hole) && data.hole > 0) out.hole = data.hole;
  } catch {
    /* broken storage: start over */
  }
  return out;
}

export function loadRecords(): Records {
  try {
    return parseRecords(localStorage.getItem(KEY));
  } catch {
    return empty(); // private mode
  }
}

function store(records: Records) {
  try {
    localStorage.setItem(KEY, JSON.stringify(records));
  } catch {
    /* private mode: records last until the page closes */
  }
}

/** Records a lap; true when it beats the previous best on this track. */
export function recordLap(track: TrackId, seconds: number): boolean {
  if (!(seconds > 0)) return false;
  const records = loadRecords();
  const old = records.laps[track];
  if (old !== undefined && old <= seconds) return false;
  records.laps[track] = seconds;
  store(records);
  return old !== undefined;
}

/** Records a round's score; true when it beats the previous best. */
export function recordHoleScore(score: number): boolean {
  if (!(score > 0)) return false;
  const records = loadRecords();
  if (records.hole >= score) return false;
  const beaten = records.hole > 0;
  records.hole = score;
  store(records);
  return beaten;
}
