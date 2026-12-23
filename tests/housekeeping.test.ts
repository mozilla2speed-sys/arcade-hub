import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AFK_TIMEOUT_MS, JOIN_TIMEOUT_MS, RoomManager } from '../server/src/rooms/RoomManager.js';
import { makeRoom } from './helpers.js';
import { getTrack, pointAt } from '../shared/src/games/car/tracks.js';
import type { ServerMessage } from '../shared/src/messages.js';

function fakeSocket() {
  const sent: ServerMessage[] = [];
  const ws = {
    readyState: 1,
    closedWith: 0,
    send: (s: string) => sent.push(JSON.parse(s)),
    close(code: number) {
      this.closedWith = code;
    },
  };
  return { ws, sent };
}

test('a connection that never joins is closed, a player in a game only after long silence', (t) => {
  const manager = new RoomManager();
  const start = Date.now();
  const idle = fakeSocket();
  const playing = fakeSocket();
  const a = manager.createPlayer(idle.ws as never);
  const b = manager.createPlayer(playing.ws as never);
  t.after(() => [a, b].forEach((p) => manager.disconnect(p)));
  manager.handleMessage(b, JSON.stringify({ type: 'join', nick: 'b', game: 'car', code: 'idle-test', bots: false }));

  assert.equal(manager.closeIdle(start + JOIN_TIMEOUT_MS - 1000), 0);
  assert.equal(manager.closeIdle(start + JOIN_TIMEOUT_MS + 1000), 1);
  assert.equal(idle.ws.closedWith, 4000);
  assert.equal(playing.ws.closedWith, 0, 'a player in a game is not rushed');
  assert.ok(idle.sent.some((m) => m.type === 'error'), 'the reason is sent first');
  assert.equal(manager.closeIdle(start + JOIN_TIMEOUT_MS + 2000), 0, 'reported once');

  // input keeps the player in; silence does not
  b.lastSeen = start + AFK_TIMEOUT_MS;
  assert.equal(manager.closeIdle(start + AFK_TIMEOUT_MS + 1000), 0);
  assert.equal(manager.closeIdle(start + 2 * AFK_TIMEOUT_MS + 1000), 1);
  assert.equal(playing.ws.closedWith, 4000);
});

test('stats count people in each game, not bots', (t) => {
  const manager = new RoomManager();
  const players = [1, 2, 3].map(() => manager.createPlayer(fakeSocket().ws as never));
  t.after(() => players.forEach((p) => manager.disconnect(p)));
  manager.handleMessage(players[0], JSON.stringify({ type: 'join', nick: 'a', game: 'car', quick: true }));
  manager.handleMessage(players[1], JSON.stringify({ type: 'join', nick: 'b', game: 'hole', quick: true }));
  manager.handleMessage(players[2], JSON.stringify({ type: 'join', nick: 'c', game: 'hole', quick: true }));
  const stats = manager.getStats();
  assert.deepEqual(stats.games, { car: { rooms: 1, players: 1 }, hole: { rooms: 1, players: 2 }, sumo: { rooms: 0, players: 0 } });
});

test('lap times come from the room clock, not from the computer clock', (t) => {
  const r = makeRoom(t, 'city');
  const a = r.join('a');
  r.runUntil('racing', a);
  // three seconds of racing on the room clock alone
  for (let i = 0; i < 60; i++) r.room.onTick(0.05);
  const track = getTrack('city');
  const body = r.body(a);
  const p = pointAt(track, track.length - 3);
  Object.assign(body, { x: p.x, z: p.z, progress: track.length - 3, heading: Math.atan2(p.tx, p.tz), v: 30 });
  // Date.now does not move during these ticks: only the room's ticks do
  for (let i = 0; i < 10; i++) {
    a.inputs.push(100 + i, { up: true, down: false, left: false, right: false, brake: false });
    r.room.onTick(0.05);
  }
  const me = r.state(a).cars.find((c) => c.id === 'a')!;
  assert.equal(me.laps, 1);
  assert.ok(me.best >= 3 && me.best < 4, `lap time ${me.best}`);
});
