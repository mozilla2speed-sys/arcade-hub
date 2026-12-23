/**
 * Records of all players. Always kept in memory; with DATABASE_URL also written
 * to PostgreSQL and read back at start, so they survive a restart or a deploy.
 * A database problem never stops the game: records then live in memory only.
 */
import pg from 'pg';
import type { Leaderboard } from '../../../shared/src/messages.js';
import { isCarId, type CarId } from '../../../shared/src/games/car/cars.js';
import { isTrackId, type TrackId } from '../../../shared/src/games/car/tracks.js';
import { Board, TOP, countsForRecords, nickKey } from './board.js';

type Log = (msg: string, err?: unknown) => void;

const SCHEMA = `
  create table if not exists lap_records (
    track text not null,
    nick_key text not null,
    nick text not null,
    car text not null,
    seconds real not null,
    at timestamptz not null default now(),
    primary key (track, nick_key)
  );
  create table if not exists hole_records (
    nick_key text primary key,
    nick text not null,
    score integer not null,
    at timestamptz not null default now()
  );
`;

/**
 * Connection settings from the URL. Hosted databases need TLS; their
 * certificates are often not in Node's list, so by default the connection is
 * encrypted without checking the certificate. DATABASE_SSL=verify checks it,
 * DATABASE_SSL=off (or a local database) turns TLS off.
 */
export function poolConfig(url: string, sslSetting = ''): pg.PoolConfig {
  const parsed = new URL(url);
  // the URL's own sslmode would override the choice below
  parsed.searchParams.delete('sslmode');
  const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  const ssl = sslSetting === 'off' || (local && sslSetting !== 'verify')
    ? false
    : { rejectUnauthorized: sslSetting === 'verify' };
  return { connectionString: parsed.toString(), ssl, max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 };
}

export class RecordBook {
  private board = new Board();
  private pool: pg.Pool | null = null;
  private failed = false;
  private pending = new Set<Promise<unknown>>();

  constructor(private readonly log: Log = () => {}) {}

  /** Connect, create the tables and load what is stored. Resolves even on failure. */
  async connect(url: string | undefined, sslSetting?: string): Promise<boolean> {
    if (!url) return false;
    try {
      this.pool = new pg.Pool(poolConfig(url, sslSetting));
      // an idle connection that breaks must not take the server down
      this.pool.on('error', (err) => this.log('records database error', err));
      await this.pool.query(SCHEMA);
      const laps = await this.pool.query(
        `select track, nick, car, seconds, extract(epoch from at) * 1000 as at from (
           select *, row_number() over (partition by track order by seconds, at) as n from lap_records
         ) best where n <= $1`,
        [TOP],
      );
      for (const r of laps.rows) {
        if (isTrackId(r.track) && isCarId(r.car)) this.board.addLap(r.track, r.nick, r.car, Number(r.seconds), Math.round(Number(r.at)));
      }
      const hole = await this.pool.query(
        `select nick, score, extract(epoch from at) * 1000 as at from hole_records order by score desc, at limit $1`,
        [TOP],
      );
      for (const r of hole.rows) this.board.addHole(r.nick, Number(r.score), Math.round(Number(r.at)));
      return true;
    } catch (err) {
      this.log('records database unavailable, keeping records in memory only', err);
      await this.pool?.end().catch(() => {});
      this.pool = null;
      this.failed = true;
      return false;
    }
  }

  get stored(): boolean {
    return this.pool !== null && !this.failed;
  }

  addLap(track: TrackId, nick: string, car: CarId, seconds: number) {
    if (!countsForRecords(nick) || !(seconds > 0)) return;
    this.board.addLap(track, nick, car, seconds);
    this.write(
      `insert into lap_records (track, nick_key, nick, car, seconds) values ($1, $2, $3, $4, $5)
       on conflict (track, nick_key) do update
         set nick = excluded.nick, car = excluded.car, seconds = excluded.seconds, at = now()
         where excluded.seconds < lap_records.seconds`,
      [track, nickKey(nick), nick.trim(), car, seconds],
    );
  }

  addHole(nick: string, score: number) {
    if (!countsForRecords(nick) || !(score > 0)) return;
    this.board.addHole(nick, score);
    this.write(
      `insert into hole_records (nick_key, nick, score) values ($1, $2, $3)
       on conflict (nick_key) do update
         set nick = excluded.nick, score = excluded.score, at = now()
         where excluded.score > hole_records.score`,
      [nickKey(nick), nick.trim(), Math.round(score)],
    );
  }

  snapshot(): Leaderboard {
    return this.board.snapshot(this.stored);
  }

  async close() {
    await this.settle();
    await this.pool?.end().catch(() => {});
    this.pool = null;
  }

  /** Writes in the background: a slow or broken database never delays a tick. */
  private write(sql: string, params: unknown[]) {
    if (!this.pool) return;
    const job = this.pool.query(sql, params).catch((err) => this.log('could not save a record', err));
    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
  }

  /** Wait for the writes in flight (tests, and a clean shutdown). */
  async settle() {
    await Promise.all(this.pending);
  }
}
