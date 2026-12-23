import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRecords, parseRecords, recordHoleScore, recordLap } from '../client/src/records.js';

function fakeStorage() {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

test('records: broken or strange storage is ignored', () => {
  assert.deepEqual(parseRecords(null), { laps: {}, hole: 0 });
  assert.deepEqual(parseRecords('not json'), { laps: {}, hole: 0 });
  assert.deepEqual(parseRecords('{"laps":{"city":-1,"valley":"x","coast":41.5},"hole":"big"}'), {
    laps: { coast: 41.5 },
    hole: 0,
  });
});

test('records: only a better lap or score replaces the old one', (t) => {
  fakeStorage();
  t.after(() => delete (globalThis as { localStorage?: unknown }).localStorage);
  assert.equal(recordLap('city', 40), false, 'the first lap is saved quietly');
  assert.equal(recordLap('city', 41), false);
  assert.equal(recordLap('city', 39.5), true);
  assert.equal(recordLap('valley', 0), false);
  assert.deepEqual(loadRecords().laps, { city: 39.5 });

  assert.equal(recordHoleScore(300), false);
  assert.equal(recordHoleScore(200), false);
  assert.equal(recordHoleScore(301), true);
  assert.equal(loadRecords().hole, 301);
});
