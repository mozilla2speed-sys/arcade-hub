import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { SumoRoom, type SumoRoomOptions } from '../server/src/games/sumo/SumoRoom.js';
import { InputQueue } from '../server/src/rooms/InputQueue.js';
import { RoomManager } from '../server/src/rooms/RoomManager.js';
import { BOT_FILL, seededRandom } from '../server/src/games/car/bots.js';
import type { PlayerSocket } from '../server/src/rooms/BaseRoom.js';
import { getCar } from '../shared/src/games/car/cars.js';
import {
  ARENA_END, ARENA_START, DASH_COOLDOWN, FIGHT_SEC, MASS, arenaRadius, collideSumo, createSumoCar, isOut, startSpot, stepSumo,
} from '../shared/src/games/sumo/physics.js';
import type { InputState, ServerMessage } from '../shared/src/messages.js';

const DT = 0.05;
const spec = getCar('sedan');
const keys = (patch: Partial<InputState> = {}): InputState => ({
  up: false, down: false, left: false, right: false, brake: false, ...patch,
});

function setup(options: SumoRoomOptions = {}) {
  const room = new SumoRoom('test', { random: seededRandom(3), ...options });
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
  const leave = (p: PlayerSocket) => {
    room.players.delete(p.id);
    room.onPlayerLeave(p);
  };
  const state = (p: PlayerSocket) => {
    const msg = room.getStateFor(p);
    if (msg.type !== 'sumo_state') throw new Error('not a sumo state');
    return msg;
  };
  const until = (phase: string, p: PlayerSocket) => {
    for (let i = 0; i < 3000 && state(p).phase !== phase; i++) room.onTick(DT);
    assert.equal(state(p).phase, phase);
  };
  const body = (p: PlayerSocket) => (room as any).fighters.get(p.id).body;
  const results = (p: PlayerSocket) => {
    const all = inbox.get(p.id)!.filter((m) => m.type === 'sumo_result');
    const last = all[all.length - 1];
    return last?.type === 'sumo_result' ? last.results : undefined;
  };
  return { room, join, leave, state, until, body, results };
}

test('driving: gas goes where the car points, a dash is quick and has to recharge', () => {
  const car = createSumoCar();
  for (let i = 0; i < 20; i++) stepSumo(car, keys({ up: true }), DT, spec);
  assert.ok(car.z > 3 && Math.abs(car.x) < 0.01);

  const v = car.vz;
  stepSumo(car, keys({ fire: true }), DT, spec);
  assert.ok(car.vz > v + 10);
  const after = car.vz;
  stepSumo(car, keys({ fire: true }), DT, spec);
  assert.ok(car.vz <= after, 'no second dash at once');
  for (let t = 0; t < DASH_COOLDOWN; t += DT) stepSumo(car, keys(), DT, spec);
  assert.equal(car.cooldown, 0);
});

test('the handbrake stops the car without reversing', () => {
  const car = createSumoCar();
  car.vz = 15;
  for (let i = 0; i < 40; i++) stepSumo(car, keys({ brake: true }), DT, spec);
  assert.ok(Math.abs(car.vz) < 1e-6, `${car.vz}`);
});

test('a hit moves the other car, a heavy car shoves a light one harder', () => {
  const push = (ma: number, mb: number, dashing = 0) => {
    const a = createSumoCar(0, 0);
    const b = createSumoCar(0, 3);
    Object.assign(a, { vz: 12, dashing });
    assert.ok(collideSumo(a, ma, b, mb));
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 3.19, 'no longer overlapping');
    return b.vz;
  };
  assert.ok(push(MASS.jeep, MASS.hatch) > push(MASS.hatch, MASS.jeep));
  assert.ok(push(1, 1, 0.2) > push(1, 1), 'a dash hits harder');
  assert.ok(!collideSumo(createSumoCar(0, 0), 1, createSumoCar(0, 10), 1));
});

test('the arena shrinks, and everybody starts well inside it', () => {
  assert.equal(arenaRadius(0), ARENA_START);
  assert.equal(arenaRadius(FIGHT_SEC), ARENA_END);
  assert.ok(arenaRadius(30) < ARENA_START && arenaRadius(30) > ARENA_END);
  const spots = Array.from({ length: 8 }, (_, i) => startSpot(i, 8));
  spots.forEach((a, i) => {
    assert.ok(!isOut(a, ARENA_START - 5));
    // facing the middle
    assert.ok(Math.hypot(a.x + Math.sin(a.heading), a.z + Math.cos(a.heading)) < Math.hypot(a.x, a.z));
    for (const b of spots.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 5);
  });
});

test('one player without bots waits for somebody to fight', () => {
  const r = setup();
  const a = r.join('a');
  for (let i = 0; i < 400; i++) r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'lobby');
  r.join('b');
  r.until('fight', a);
});

test('the last car on the arena wins, places follow the order of falling', () => {
  const r = setup();
  const [a, b, c] = ['a', 'b', 'c'].map(r.join);
  r.until('fight', a);
  Object.assign(r.body(b), { x: 100, z: 0 });
  r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'fight');
  assert.equal(r.state(a).cars.find((x) => x.id === 'b')!.out, true);
  const late = r.join('late');
  Object.assign(r.body(a), { x: 0, z: 100 });
  r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'finished');
  assert.deepEqual(r.results(c)!.map((x) => [x.id, x.place, x.wins]), [['c', 1, 1], ['a', 2, 0], ['b', 3, 0]]);
  r.until('fight', late);
  assert.ok(r.state(late).cars.every((x) => !x.out), 'everybody is back, the late one too');
  assert.equal(r.state(late).cars.find((x) => x.id === 'c')!.wins, 1, 'wins are kept');
});

test('two cars falling together is a draw', () => {
  const r = setup();
  const [a, b] = ['a', 'b'].map(r.join);
  r.until('fight', a);
  Object.assign(r.body(a), { x: 100, z: 0 });
  Object.assign(r.body(b), { x: -100, z: 0 });
  r.room.onTick(DT);
  assert.deepEqual(r.results(a)!.map((x) => [x.place, x.wins]), [[1, 0], [1, 0]]);
});

test('a fight ends when time runs out or the opponent leaves', () => {
  const r = setup();
  const [a, b] = ['a', 'b'].map(r.join);
  r.until('fight', a);
  Object.assign(r.body(a), { x: 1, z: 0 });
  Object.assign(r.body(b), { x: 6, z: 0 });
  for (let i = 0; i < (FIGHT_SEC + 0.2) / DT; i++) r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'finished');
  assert.equal(r.results(a)![0].id, 'a', 'closest to the middle holds the arena');

  r.until('fight', a);
  r.leave(b);
  r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'finished');
  r.until('lobby', a);
  for (let i = 0; i < 400; i++) r.room.onTick(DT);
  assert.equal(r.state(a).phase, 'lobby', 'alone again: waits');
});

test('bots fill the arena and rounds have a winner', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const r = setup({ bots: true, random: seededRandom(seed * 101) });
    const a = r.join('a');
    assert.equal(r.state(a).cars.length, BOT_FILL);
    r.until('fight', a);
    r.until('finished', a);
    const rows = r.results(a)!;
    assert.equal(rows.length, BOT_FILL);
    assert.equal(rows[0].place, 1);
  }
});

test('«Сумо» has its own rooms', (t: TestContext) => {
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
  const sumo = join({ game: 'sumo', quick: true });
  assert.ok(race.type === 'welcome' && sumo.type === 'welcome');
  assert.equal(sumo.game, 'sumo');
  assert.notEqual(sumo.roomCode, race.roomCode);
  assert.equal(join({ game: 'hole', code: sumo.roomCode }).type, 'error');
});
