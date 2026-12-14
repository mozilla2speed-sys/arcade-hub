/**
 * Power-ups: boxes on the road give an item, the fire key uses it.
 * What changes a car's own motion (nitro, shield, being hit) lives in the shared
 * physics, so the client predicts it exactly. Rockets and mines exist only on the
 * server (server/src/games/car/weapons.ts) and reach clients in the state.
 */
import { pointAt, type Track } from './tracks.js';

export type ItemId = 'nitro' | 'rocket' | 'mine' | 'shield';

export const ITEMS: readonly { id: ItemId; name: string; about: string }[] = [
  { id: 'nitro', name: 'Нитро', about: 'Мощный разгон' },
  { id: 'rocket', name: 'Ракета', about: 'Летит в соперника впереди' },
  { id: 'mine', name: 'Мина', about: 'Остаётся на дороге позади' },
  { id: 'shield', name: 'Щит', about: 'Спасает от одного удара' },
];

export function isItemId(v: unknown): v is ItemId {
  return ITEMS.some((i) => i.id === v);
}

export function itemName(id: ItemId): string {
  return ITEMS.find((i) => i.id === id)?.name ?? id;
}

/** seconds of nitro */
export const BOOST_SEC = 2.2;
/** nitro: extra pull, m/s², and higher top speed */
export const BOOST_ACCEL = 16;
export const BOOST_VMAX = 1.3;
/** seconds a shield lasts */
export const SHIELD_SEC = 8;
/** seconds a hit car is out of control */
export const STUN_SEC = 1.1;
/** speed kept when hit */
export const HIT_KEEP_SPEED = 0.35;

/** A box picked up on this distance from its centre, m */
export const PICKUP_RADIUS = 2.4;
/** seconds until a taken box is back */
export const BOX_RESPAWN_SEC = 3.5;

export interface BoxSpot {
  x: number;
  z: number;
}

/** Rows of three boxes across the road, spread along the lap. */
export function pickupSpots(track: Track): BoxSpot[] {
  const rows = Math.max(2, Math.round(track.length / 280));
  const spots: BoxSpot[] = [];
  for (let r = 0; r < rows; r++) {
    // the first row comes well after the start, so the grid does not grab them all at once
    const s = 110 + (r * (track.length - 40)) / rows;
    const p = pointAt(track, s);
    for (const side of [-0.5, 0, 0.5]) {
      const off = side * track.halfWidth;
      spots.push({ x: p.x + p.tz * off, z: p.z - p.tx * off });
    }
  }
  return spots;
}

/**
 * Which item a box gives. `behind` is 0 for the leader and 1 for the last car:
 * the leader mostly gets defence, the back of the field gets attack and speed.
 */
export function rollItem(behind: number, rand: () => number): ItemId {
  const b = Math.min(1, Math.max(0, behind));
  const weights: [ItemId, number][] = [
    ['nitro', 15 + 30 * b],
    ['rocket', 10 + 30 * b],
    ['mine', 40 - 35 * b],
    ['shield', 35 - 25 * b],
  ];
  let pick = rand() * weights.reduce((sum, [, w]) => sum + w, 0);
  for (const [id, w] of weights) {
    pick -= w;
    if (pick < 0) return id;
  }
  return 'nitro';
}
