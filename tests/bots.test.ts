import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom } from './helpers.js';
import { BOT_FILL, seededRandom } from '../server/src/games/car/bots.js';
import { RoomManager } from '../server/src/rooms/RoomManager.js';
import { parseClientMessage } from '../server/src/rooms/protocol.js';
import { TRACKS, getTrack } from '../shared/src/games/car/tracks.js';
import { getCar } from '../shared/src/games/car/cars.js';
import { autopilot } from '../shared/src/games/car/autopilot.js';
import { MAX_PLAYERS_PER_ROOM, MAX_RACE_SEC, type ServerMessage } from '../shared/src/messages.js';
import type { PlayerSocket } from '../server/src/rooms/BaseRoom.js';

const withBots = (seed = 1) => ({ bots: true, random: seededRandom(seed) });

test('bots fill the grid up to BOT_FILL cars and make room for people', (t) => {
  const r = makeRoom(t, 'city', withBots());
  const a = r.join('a');
  let cars = r.state(a).cars;
  assert.equal(cars.length, BOT_FILL);
  assert.equal(cars.filter((c) => c.bot).length, BOT_FILL - 1);

  const people = [a];
  for (let i = 0; i < MAX_PLAYERS_PER_ROOM - 1; i++) people.push(r.join(`p${i}`));
  cars = r.state(a).cars;
  assert.equal(cars.length, MAX_PLAYERS_PER_ROOM);
  assert.equal(cars.filter((c) => c.bot).length, 0);

  for (const p of people.slice(1)) r.leave(p);
  assert.equal(r.state(a).cars.length, BOT_FILL, 'bots come back when people leave');
  // the grid has no gaps or overlaps
  const spots = new Set(r.state(a).cars.map((c) => `${c.x},${c.z}`));
  assert.equal(spots.size, BOT_FILL);
});

test('rooms without bots stay without them', (t) => {
  const r = makeRoom(t);
  const a = r.join('a');
  assert.equal(r.state(a).cars.length, 1);
});

for (const track of TRACKS) {
  test(`${track.id}: bots race a whole race and none of them gets stuck`, (t) => {
    const r = makeRoom(t, track.id, withBots(7));
    const me = r.join('me');
    r.runUntil('racing', me);
    const spec = getCar('sedan');
    let seq = 0;
    for (let i = 0; i < MAX_RACE_SEC * 20 && r.state(me).phase === 'racing'; i++) {
      me.inputs.push(seq++, autopilot(r.body(me), track, spec, { pace: 0.85 }));
      r.tick();
    }
    const results = r.results(me);
    assert.ok(results, 'the race ended');
    assert.equal(results.length, BOT_FILL);
    assert.ok(results.find((x) => x.id === 'me')!.finished);
    const race = getTrack(track.id).length * track.laps;
    for (const row of results.filter((x) => x.bot)) {
      const body = (r.room as any).cars.get(row.id).body;
      assert.ok(body.progress > race * 0.75, `${row.nick} made ${Math.round(body.progress)} of ${race} m`);
    }
  });
}

test('the race ends as soon as every person has finished', (t) => {
  const r = makeRoom(t, 'city', withBots());
  const a = r.join('a');
  r.runUntil('racing', a);
  r.tick();
  r.body(a).laps = getTrack('city').laps;
  r.tick();
  assert.equal(r.state(a).phase, 'finished');
  const results = r.results(a)!;
  assert.equal(results[0].id, 'a');
  assert.equal(results[0].place, 1);
  assert.ok(results.slice(1).every((x) => x.bot && !x.finished));
});

test('the race resets when only bots are left in it', (t) => {
  const r = makeRoom(t, 'city', withBots());
  const a = r.join('a');
  r.runUntil('racing', a);
  const late = r.join('late');
  r.leave(a);
  r.tick();
  assert.equal(r.state(late).phase, 'lobby');
});

test('quick rooms have bots, a friends room can turn them off', (t) => {
  const manager = new RoomManager();
  const players: PlayerSocket[] = [];
  t.after(() => players.forEach((p) => manager.disconnect(p)));
  const join = (opts: object) => {
    const ws = { readyState: 1, send: (_s: string) => {} };
    const p = manager.createPlayer(ws as never);
    players.push(p);
    manager.handleMessage(p, JSON.stringify({ type: 'join', nick: 'a', game: 'car', ...opts }));
    const msg = p.room!.getStateFor(p) as Extract<ServerMessage, { type: 'state' }>;
    return msg.cars.filter((c) => c.bot).length;
  };
  assert.equal(join({ quick: true }), BOT_FILL - 1);
  assert.equal(join({ code: 'withbots' }), BOT_FILL - 1);
  assert.equal(join({ code: 'nobots', bots: false }), 0);
});

test('protocol: bots must be a boolean', () => {
  assert.equal(parseClientMessage('{"type":"join","game":"car","bots":"yes"}'), null);
  const msg = parseClientMessage('{"type":"join","game":"car","bots":false}');
  assert.equal(msg?.type === 'join' && msg.bots, false);
});
