import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom } from './helpers.js';
import { Arsenal, ROCKET_LIFE_SEC } from '../server/src/games/car/weapons.js';
import { BOT_FILL, seededRandom } from '../server/src/games/car/bots.js';
import { parseClientMessage } from '../server/src/rooms/protocol.js';
import { createCar, hitCar, placeOnGrid, stepCar, type CarBody } from '../shared/src/games/car/physics.js';
import { BOX_RESPAWN_SEC, STUN_SEC, pickupSpots, rollItem } from '../shared/src/games/car/items.js';
import { reconcile } from '../shared/src/games/car/prediction.js';
import { TRACKS, getTrack, pointAt } from '../shared/src/games/car/tracks.js';
import { getCar } from '../shared/src/games/car/cars.js';
import { autopilot } from '../shared/src/games/car/autopilot.js';
import { MAX_RACE_SEC, type CarState, type InputState } from '../shared/src/messages.js';

const track = getTrack('ring');
const spec = getCar('sedan');
const DT = 0.05;
const gas = (patch: Partial<InputState> = {}): InputState => ({
  up: true, down: false, left: false, right: false, brake: false, ...patch,
});

/** A car `metres` past the start line, on the centre line, at `speed`. */
function carAt(metres: number, speed = 0): CarBody {
  const car = createCar();
  const p = pointAt(track, metres);
  Object.assign(car, { x: p.x, z: p.z, progress: metres, heading: Math.atan2(p.tx, p.tz), v: speed });
  return car;
}

test('nitro: used once, makes the car faster for a while', () => {
  const plain = carAt(20, 20);
  const boosted = carAt(20, 20);
  boosted.item = 'nitro';
  // both steer round the ring and hold the gas, only one fires
  const drive = (car: CarBody, fire = false) => {
    const keys = autopilot(car, track, spec);
    stepCar(car, { ...keys, up: true, down: false, fire }, DT, track, spec);
  };
  drive(plain);
  drive(boosted, true);
  assert.equal(boosted.item, null);
  assert.ok(boosted.boost > 0);
  for (let i = 0; i < 30; i++) {
    drive(plain);
    drive(boosted, true);
  }
  assert.ok(boosted.v > plain.v + 4, `${boosted.v} vs ${plain.v}`);
  for (let i = 0; i < 15; i++) drive(boosted, true);
  assert.equal(boosted.boost, 0, 'nitro runs out');
});

test('a hit spins the car out; a shield takes the hit instead', () => {
  const car = carAt(20, 40);
  assert.ok(hitCar(car));
  assert.equal(car.stun, STUN_SEC);
  assert.ok(car.v < 15);
  car.item = 'rocket';
  const v = car.v;
  stepCar(car, gas({ fire: true }), DT, track, spec);
  assert.ok(car.v < v, 'gas does nothing while spinning');
  assert.equal(car.item, 'rocket', 'nor can it fire');

  const safe = carAt(20, 40);
  safe.item = 'shield';
  stepCar(safe, gas({ fire: true }), DT, track, spec);
  assert.ok(safe.shield > 0);
  assert.equal(hitCar(safe), false);
  assert.equal(safe.shield, 0);
  assert.equal(safe.stun, 0);
  assert.ok(safe.v > 35);
});

test('prediction takes power-ups from the server state', () => {
  const body = createCar();
  const server = {
    id: 'a', x: 1, z: 2, heading: 0, v: 10, steer: 0, progress: 5, laps: 0, best: 0, lapTime: 0,
    car: 'sedan', color: 0, nick: 'a', finished: false, finishPlace: 0, waiting: false,
    item: 'nitro', shield: 3, stun: 0.5,
  } as CarState;
  reconcile(body, server, track, spec, 'lobby', -1, []);
  assert.deepEqual([body.item, body.boost, body.shield, body.stun], ['nitro', 0, 3, 0.5]);
});

test('boxes: driving through one gives an item, it comes back later', () => {
  const arsenal = new Arsenal(track, seededRandom(3));
  const spot = arsenal.spots[1];
  const car = { id: 'a', body: carAt(0) };
  Object.assign(car.body, { x: spot.x, z: spot.z });
  arsenal.update(DT, [car], () => {});
  assert.ok(car.body.item);
  assert.deepEqual(arsenal.boxesOff(), [1]);

  const other = { id: 'b', body: carAt(0) };
  Object.assign(other.body, { x: spot.x, z: spot.z });
  for (let t = 0; t < BOX_RESPAWN_SEC - 0.2; t += DT) arsenal.update(DT, [other], () => {});
  assert.equal(other.body.item, null, 'a taken box gives nothing');
  for (let t = 0; t < 0.5; t += DT) arsenal.update(DT, [other], () => {});
  assert.ok(other.body.item, 'the box is back');
});

test('the leader gets defence, the last car gets attack', () => {
  const rand = seededRandom(9);
  const count = (behind: number) => {
    const n = { nitro: 0, rocket: 0, mine: 0, shield: 0 };
    for (let i = 0; i < 2000; i++) n[rollItem(behind, rand)]++;
    return n;
  };
  const first = count(0);
  const last = count(1);
  assert.ok(first.mine + first.shield > first.rocket + first.nitro);
  assert.ok(last.rocket + last.nitro > last.mine + last.shield);
  assert.ok(pickupSpots(track).length >= 6);
});

test('a rocket finds the car ahead and knocks it out', () => {
  const arsenal = new Arsenal(track, seededRandom(1));
  const shooter = { id: 'a', body: carAt(30, 30) };
  const target = { id: 'b', body: carAt(70, 30) };
  const aside = { id: 'c', body: carAt(10, 30) };
  const cars = [shooter, target, aside];
  shooter.body.used = 'rocket';
  arsenal.launch(shooter, cars);
  const booms: (string | undefined)[] = [];
  for (let t = 0; t < ROCKET_LIFE_SEC && booms.length === 0; t += DT) {
    for (const c of cars) stepCar(c.body, gas(), DT, track, spec);
    arsenal.update(DT, cars, (_kind, _x, _z, who) => booms.push(who));
  }
  assert.deepEqual(booms, ['b']);
  assert.ok(target.body.stun > 0);
  assert.equal(shooter.body.stun, 0);
  assert.equal(arsenal.shotStates().length, 0);
});

test('a mine stays behind and gets the next car, not the one that dropped it', () => {
  const arsenal = new Arsenal(track, seededRandom(1));
  const owner = { id: 'a', body: carAt(40, 0) };
  owner.body.used = 'mine';
  arsenal.launch(owner, [owner]);
  owner.body.used = null;
  const mine = arsenal.shotStates()[0];
  assert.equal(mine.kind, 'mine');
  // the owner backs straight onto it at once: nothing happens
  Object.assign(owner.body, { x: mine.x, z: mine.z });
  arsenal.update(DT, [owner], () => assert.fail('owner hit'));

  const next = { id: 'b', body: carAt(20, 25) };
  let hit = '';
  for (let t = 0; t < 3 && !hit; t += DT) {
    stepCar(next.body, gas(), DT, track, spec);
    Object.assign(owner.body, { x: 999, z: 999 });
    arsenal.update(DT, [owner, next], (_k, _x, _z, who) => (hit = who ?? ''));
  }
  assert.equal(hit, 'b');
  assert.ok(next.body.stun > 0);
});

test('state: power-ups only in rooms that have them, each player sees only their own item', (t) => {
  const plain = makeRoom(t);
  const p = plain.join('p');
  assert.equal(plain.state(p).weapons, undefined);
  assert.equal(plain.state(p).shots, undefined);

  const r = makeRoom(t, 'ring', { weapons: true, random: seededRandom(2) });
  const a = r.join('a');
  const b = r.join('b');
  r.body(a).item = 'rocket';
  const seen = r.state(a);
  assert.equal(seen.weapons, true);
  assert.deepEqual(seen.boxesOff, []);
  assert.equal(seen.cars.find((c) => c.id === 'a')!.item, 'rocket');
  assert.equal(r.state(b).cars.find((c) => c.id === 'a')!.item, undefined);
});

test('protocol: fire is a key, weapons a boolean', () => {
  const input = parseClientMessage('{"type":"input","seq":1,"keys":{"fire":true}}');
  assert.equal(input?.type === 'input' && input.keys.fire, true);
  assert.equal(parseClientMessage('{"type":"join","game":"car","weapons":1}'), null);
});

for (const tr of TRACKS) {
  test(`${tr.id}: a race with bots and weapons ends and nobody is stuck`, (t) => {
    const r = makeRoom(t, tr.id, { bots: true, weapons: true, random: seededRandom(5) });
    const me = r.join('me');
    r.runUntil('racing', me);
    let seq = 0;
    for (let i = 0; i < MAX_RACE_SEC * 20 && r.state(me).phase === 'racing'; i++) {
      const keys = autopilot(r.body(me), tr, spec, { pace: 0.85 });
      keys.fire = i % 30 === 0;
      me.inputs.push(seq++, keys);
      r.tick();
    }
    const results = r.results(me);
    assert.ok(results, 'the race ended');
    assert.equal(results.length, BOT_FILL);
    const race = tr.length * tr.laps;
    for (const row of results) {
      const body = (r.room as any).cars.get(row.id).body;
      assert.ok(body.progress > race * 0.6, `${row.nick} made ${Math.round(body.progress)} of ${race} m`);
    }
  });
}

test('placing on the grid clears power-ups', () => {
  const car = carAt(10, 10);
  Object.assign(car, { item: 'mine', boost: 1, shield: 2, stun: 0.3 });
  placeOnGrid(car, track, 0);
  assert.deepEqual([car.item, car.boost, car.shield, car.stun], [null, 0, 0, 0]);
});
