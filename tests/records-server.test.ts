import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Board, TOP, countsForRecords } from '../server/src/records/board.js';
import { RecordBook, poolConfig } from '../server/src/records/RecordBook.js';
import { makeRoom } from './helpers.js';
import { HoleRoom } from '../server/src/games/hole/HoleRoom.js';
import { InputQueue } from '../server/src/rooms/InputQueue.js';
import { seededRandom } from '../server/src/games/car/bots.js';
import type { PlayerSocket } from '../server/src/rooms/BaseRoom.js';
import type { Leaderboard } from '../shared/src/messages.js';

test('board: one entry per nick, only better results replace it, top 10 kept', () => {
  const b = new Board();
  assert.ok(b.addLap('city', 'Ана', 'sedan', 40, 1));
  assert.ok(!b.addLap('city', ' ана ', 'sport', 41, 2), 'same nick, slower');
  assert.ok(b.addLap('city', 'АНА', 'sport', 39, 3), 'same nick, faster');
  assert.deepEqual(b.snapshot(false).laps.city, [{ nick: 'АНА', seconds: 39, car: 'sport', at: 3 }]);
  for (let i = 0; i < 15; i++) b.addLap('city', `p${i}`, 'jeep', 50 + i, 10 + i);
  const list = b.snapshot(false).laps.city!;
  assert.equal(list.length, TOP);
  assert.equal(list[0].nick, 'АНА');
  assert.ok(!b.addLap('city', 'slowpoke', 'jeep', 99), 'too slow for the table');

  assert.ok(b.addHole('Ана', 500));
  assert.ok(!b.addHole('ана', 400));
  assert.ok(b.addHole('Боб', 700));
  assert.deepEqual(b.snapshot(true).hole.map((r) => [r.nick, r.score]), [['Боб', 700], ['Ана', 500]]);
  assert.equal(b.snapshot(true).stored, true);
});

test('board: players without their own nick are not in the table', () => {
  assert.ok(!countsForRecords('Гонщик'));
  assert.ok(!countsForRecords('  '));
  assert.ok(countsForRecords('Гонщик2'));
  const b = new Board();
  assert.ok(!b.addHole('гонщик', 1000));
});

test('database settings: TLS for hosted databases, none for a local one', () => {
  const hosted = poolConfig('postgres://u:p@db.example.com:5432/x?sslmode=require');
  assert.deepEqual(hosted.ssl, { rejectUnauthorized: false });
  assert.ok(!String(hosted.connectionString).includes('sslmode'), 'the URL must not override it');
  assert.deepEqual(poolConfig('postgres://u:p@db.example.com/x', 'verify').ssl, { rejectUnauthorized: true });
  assert.equal(poolConfig('postgres://u:p@localhost/x').ssl, false);
  assert.equal(poolConfig('postgres://u:p@db.example.com/x', 'off').ssl, false);
});

test('a race reports the best laps of people, not of bots', (t) => {
  const laps: unknown[] = [];
  const r = makeRoom(t, 'city', { bots: true, random: seededRandom(1), onLap: (...a) => laps.push(a) });
  const a = r.join('Ана');
  r.runUntil('racing', a);
  for (let i = 0; i < 200; i++) r.tick();
  r.body(a).best = 41.234;
  r.body(a).laps = 3;
  r.tick();
  assert.equal(r.state(a).phase, 'finished');
  assert.deepEqual(laps, [['city', 'Ана', 'sedan', 41.23]]);
});

test('a round of «Чёрная дыра» reports people\'s scores', () => {
  const scores: [string, number][] = [];
  const room = new HoleRoom('t', { bots: true, random: seededRandom(2), onScore: (n, s) => scores.push([n, s]) });
  const p = {
    id: 'me', nick: 'Ана', car: 'sedan', color: 0, room: null, inputs: new InputQueue(),
    ws: { readyState: 1, send: () => {} },
  } as unknown as PlayerSocket;
  room.players.set('me', p);
  room.onPlayerJoin(p);
  (room as any).holes.get('me').score = 77;
  for (let i = 0; i < (4 + 3 + 121) * 20; i++) room.onTick(0.05);
  assert.deepEqual(scores, [['Ана', 77]]);
});

// Needs a PostgreSQL server: TEST_DATABASE_URL=postgres://... npm test
const dbUrl = process.env.TEST_DATABASE_URL;
test('records survive a restart when a database is set', { skip: !dbUrl && 'no TEST_DATABASE_URL' }, async () => {
  const first = new RecordBook();
  assert.ok(await first.connect(dbUrl));
  const nick = `test-${Date.now()}`;
  first.addLap('coast', nick, 'jeep', 44.5);
  first.addLap('coast', nick, 'jeep', 47); // slower: must not overwrite
  first.addHole(nick, 999_999);
  await first.close();

  const second = new RecordBook();
  assert.ok(await second.connect(dbUrl));
  const board = second.snapshot();
  assert.equal(board.stored, true);
  assert.equal(board.hole[0].nick, nick);
  const lap = board.laps.coast?.find((r) => r.nick === nick);
  assert.ok(lap && Math.abs(lap.seconds - 44.5) < 0.01, JSON.stringify(lap));
  await second.close();
});

test('with a broken database the server still runs and keeps records in memory', { timeout: 30_000 }, async (t) => {
  const port = 3931;
  const server = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none' },
    stdio: 'ignore',
  });
  t.after(() => void server.kill());
  let board: Leaderboard | null = null;
  for (let i = 0; i < 150 && !board; i++) {
    try {
      board = (await (await fetch(`http://127.0.0.1:${port}/api/records`)).json()) as Leaderboard;
    } catch {
      await sleep(100);
    }
  }
  assert.ok(board, 'the server answers');
  assert.equal(board.stored, false);
  assert.deepEqual(board.hole, []);
});
