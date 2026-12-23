import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { HoleRoom } from '../server/src/games/hole/HoleRoom.js';
import { InputQueue } from '../server/src/rooms/InputQueue.js';
import { RoomManager } from '../server/src/rooms/RoomManager.js';
import { parseClientMessage } from '../server/src/rooms/protocol.js';
import { BOT_FILL, seededRandom } from '../server/src/games/car/bots.js';
import type { PlayerSocket } from '../server/src/rooms/BaseRoom.js';
import { CITY_HALF, KINDS, buildCity } from '../shared/src/games/hole/city.js';
import {
  ROUND_SEC,
  START_RADIUS,
  canSwallow,
  canSwallowHole,
  createHole,
  growBy,
  holeSpeed,
  stepHole,
} from '../shared/src/games/hole/rules.js';
import type { InputState, ServerMessage } from '../shared/src/messages.js';

const DT = 0.05;
const keys = (patch: Partial<InputState> = {}): InputState => ({
  up: false, down: false, left: false, right: false, brake: false, ...patch,
});

test('the city is the same for the same seed and stays inside its walls', () => {
  const a = buildCity(42);
  assert.deepEqual(a, buildCity(42));
  assert.notDeepEqual(a, buildCity(43));
  assert.ok(a.length > 300, `${a.length} objects`);
  for (const kind of Object.keys(KINDS)) assert.ok(a.some((o) => o.kind === kind), kind);
  for (const o of a) assert.ok(Math.abs(o.x) < CITY_HALF && Math.abs(o.z) < CITY_HALF);
});

test('a hole moves with the stick or the keys and stays in the city', () => {
  const h = createHole();
  for (let i = 0; i < 20; i++) stepHole(h, keys({ sx: 1, sy: 0 }), DT);
  assert.ok(h.x > 5 && Math.abs(h.z) < 0.01);
  const k = createHole();
  for (let i = 0; i < 20; i++) stepHole(k, keys({ up: true }), DT);
  assert.ok(k.z < -5, 'up is north, towards -z');
  for (let i = 0; i < 2000; i++) stepHole(h, keys({ sx: 1, sy: 1 }), DT);
  assert.ok(h.x <= CITY_HALF && h.z <= CITY_HALF);
  assert.ok(holeSpeed(10) < holeSpeed(START_RADIUS), 'big holes are slower');
});

test('only what fits falls in, and the hole grows', () => {
  const h = createHole();
  const person = { kind: 'person' as const, x: 0.3, z: 0, turn: 0, tint: 0 };
  const car = { kind: 'car' as const, x: 0, z: 0, turn: 0, tint: 0 };
  const far = { ...person, x: 5 };
  assert.ok(canSwallow(h, person));
  assert.ok(!canSwallow(h, car), 'a car is wider than a new hole');
  assert.ok(!canSwallow(h, far));
  growBy(h, 10);
  assert.ok(h.r > 3);
  assert.ok(canSwallow(h, car));
});

test('a much bigger hole swallows a smaller one that it covers', () => {
  const big = createHole(0, 0);
  const small = createHole(1, 0);
  assert.ok(!canSwallowHole(big, small), 'equal holes cannot');
  growBy(big, 20);
  assert.ok(canSwallowHole(big, small));
  small.x = 20;
  assert.ok(!canSwallowHole(big, small));
});

function makeHoleRoom(t: TestContext, bots = false) {
  const room = new HoleRoom('test', { bots, random: seededRandom(4) });
  const inbox = new Map<string, ServerMessage[]>();
  const join = (id: string) => {
    inbox.set(id, []);
    const p = {
      id, nick: id, car: 'sedan', color: 0, room: null, inputs: new InputQueue(),
      ws: { readyState: 1, send: (s: string) => inbox.get(id)!.push(JSON.parse(s)) },
    } as unknown as PlayerSocket;
    room.players.set(id, p);
    room.onPlayerJoin(p);
    return p;
  };
  const state = (p: PlayerSocket) => {
    const msg = room.getStateFor(p);
    if (msg.type !== 'hole_state') throw new Error('not a hole state');
    return msg;
  };
  const until = (phase: string, p: PlayerSocket) => {
    for (let i = 0; i < 5000 && (room as any).phase !== phase; i++) room.onTick(DT);
    assert.equal(state(p).phase, phase);
  };
  void t;
  return { room, join, state, until, inbox };
}

test('a round: lobby, countdown, play, results by score, then a new city', (t) => {
  const r = makeHoleRoom(t);
  const a = r.join('a');
  const b = r.join('b');
  const seed = r.state(a).seed;
  r.until('playing', a);
  // a swallows everything it is put on
  const holes = (r.room as any).holes;
  const objects = buildCity(seed);
  const target = objects.findIndex((o) => o.kind === 'person');
  Object.assign(holes.get('a').body, { x: objects[target].x, z: objects[target].z });
  r.room.onTick(DT);
  assert.ok(holes.get('a').score > 0);
  assert.equal(holes.get('b').score, 0);
  for (let i = 0; i < ROUND_SEC / DT; i++) r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'finished');
  const result = r.inbox.get('b')!.find((m) => m.type === 'hole_result');
  assert.ok(result && result.type === 'hole_result');
  assert.deepEqual(result.results.map((x) => x.id), ['a', 'b']);
  r.until('lobby', a);
  assert.notEqual(r.state(b).seed, seed);
  assert.equal(holes.get('a').score, 0);
});

test('each player gets the full list of swallowed things once, then only what is new', (t) => {
  const r = makeHoleRoom(t);
  const a = r.join('a');
  r.until('playing', a);
  const objects = buildCity(r.state(a).seed);
  assert.deepEqual(r.state(a).eatenAll, undefined, 'a already had the (empty) list');
  const i = objects.findIndex((o) => o.kind === 'cone');
  const hole = (r.room as any).holes.get('a').body;
  Object.assign(hole, { x: objects[i].x, z: objects[i].z });
  r.room.onTick(DT);
  assert.ok(r.state(a).eaten?.includes(i));
  assert.equal(r.state(a).eaten, undefined, 'nothing new the next time');
  const late = r.join('late');
  assert.ok(r.state(late).eatenAll?.includes(i));
  assert.equal(r.state(late).eatenAll, undefined);
});

test('a swallowed hole comes back small after a moment', (t) => {
  const r = makeHoleRoom(t);
  const a = r.join('a');
  r.join('b');
  r.until('playing', a);
  const holes = (r.room as any).holes;
  const big = holes.get('a');
  const small = holes.get('b');
  growBy(big.body, 40);
  Object.assign(small.body, { x: big.body.x + 0.5, z: big.body.z });
  r.room.onTick(DT);
  assert.ok(big.score >= 50);
  assert.ok(r.state(a).holes.find((h) => h.id === 'b')!.dead);
  for (let i = 0; i < 60; i++) r.room.onTick(DT);
  const back = r.state(a).holes.find((h) => h.id === 'b')!;
  assert.equal(back.dead, undefined);
  assert.equal(back.r, START_RADIUS);
});

test('bots fill the city and grow during a round', (t) => {
  const r = makeHoleRoom(t, true);
  const a = r.join('a');
  assert.equal(r.state(a).holes.length, BOT_FILL);
  r.until('playing', a);
  for (let i = 0; i < 60 / DT; i++) r.room.onTick(DT);
  const bots = r.state(a).holes.filter((h) => h.bot);
  assert.ok(bots.every((h) => h.score > 0), bots.map((h) => h.score).join(' '));
  assert.ok(Math.max(...bots.map((h) => h.r)) > 4);
});

test('rooms for the two games do not mix', (t) => {
  const manager = new RoomManager();
  const players: PlayerSocket[] = [];
  t.after(() => players.forEach((p) => manager.disconnect(p)));
  const join = (opts: object) => {
    const inbox: ServerMessage[] = [];
    const p = manager.createPlayer({ readyState: 1, send: (s: string) => inbox.push(JSON.parse(s)) } as never);
    players.push(p);
    manager.handleMessage(p, JSON.stringify({ type: 'join', nick: 'a', ...opts }));
    return inbox[0];
  };
  const race = join({ game: 'car', quick: true });
  const hole = join({ game: 'hole', quick: true });
  assert.ok(race.type === 'welcome' && hole.type === 'welcome');
  assert.equal(hole.game, 'hole');
  assert.notEqual(race.roomCode, hole.roomCode);
  const again = join({ game: 'hole', quick: true });
  assert.ok(again.type === 'welcome' && again.roomCode === hole.roomCode);
  const wrong = join({ game: 'car', code: hole.roomCode });
  assert.equal(wrong.type, 'error');
});

test('protocol: the stick is two numbers from -1 to 1', () => {
  const ok = parseClientMessage('{"type":"input","seq":1,"keys":{"sx":0.5,"sy":-1}}');
  assert.ok(ok?.type === 'input' && ok.keys.sx === 0.5 && ok.keys.sy === -1);
  const bad = parseClientMessage('{"type":"input","seq":1,"keys":{"sx":5,"sy":"x"}}');
  assert.ok(bad?.type === 'input' && bad.keys.sx === undefined && bad.keys.sy === undefined);
});

test('bonuses: speed makes the hole faster for a while, a magnet reaches further', async () => {
  const { applyBonus, MAGNET_REACH } = await import('../shared/src/games/hole/rules.js');
  const plain = createHole();
  const fast = createHole();
  applyBonus(fast, 'speed');
  for (let i = 0; i < 20; i++) {
    stepHole(plain, keys({ sx: 1, sy: 0 }), DT);
    stepHole(fast, keys({ sx: 1, sy: 0 }), DT);
  }
  assert.ok(fast.x > plain.x * 1.3, `${fast.x} vs ${plain.x}`);
  for (let i = 0; i < 100; i++) stepHole(fast, keys(), DT);
  assert.equal(fast.boost, 0, 'it runs out');

  const h = createHole();
  const person = { kind: 'person' as const, x: h.r + MAGNET_REACH - 1, z: 0, turn: 0, tint: 0 };
  assert.ok(!canSwallow(h, person));
  applyBonus(h, 'magnet');
  assert.ok(canSwallow(h, person));
  const car = { kind: 'car' as const, x: 3, z: 0, turn: 0, tint: 0 };
  assert.ok(!canSwallow(h, car), 'a magnet does not make big things fit');
});

test('bonuses lie in the city, a hole that drives over one takes it, a new one appears later', (t) => {
  const r = makeHoleRoom(t);
  const a = r.join('a');
  r.until('playing', a);
  const bonuses = r.state(a).bonuses!;
  assert.equal(bonuses.length, 6);
  const b = bonuses[0];
  const hole = (r.room as any).holes.get('a').body;
  Object.assign(hole, { x: b.x, z: b.z });
  r.room.onTick(DT);
  const me = r.state(a).holes.find((h) => h.id === 'a')!;
  assert.ok(b.kind === 'magnet' ? me.magnet! > 0 : me.boost! > 0);
  assert.equal(r.state(a).bonuses!.length, 5);
  Object.assign(hole, { x: 0, z: 0 });
  for (let i = 0; i < 6 / DT; i++) r.room.onTick(DT);
  assert.equal(r.state(a).bonuses!.length, 6);
});
