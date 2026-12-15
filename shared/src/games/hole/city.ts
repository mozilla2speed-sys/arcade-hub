/**
 * The city of "Чёрная дыра". Server and clients build the same city from a seed,
 * so only the seed and the numbers of swallowed objects travel over the network.
 */

/** The city is a square from -HALF to +HALF on both axes, m. */
export const CITY_HALF = 130;
/** Roads run along x and z every BLOCK metres. */
export const BLOCK = 52;
export const ROAD_WIDTH = 12;

export type ObjectKind =
  | 'cone'
  | 'person'
  | 'hydrant'
  | 'bench'
  | 'tree'
  | 'car'
  | 'kiosk'
  | 'bus'
  | 'house'
  | 'tower';

export interface KindInfo {
  /** footprint radius, m: a hole needs to be wider to swallow it */
  r: number;
  /** height, m (drawing only) */
  h: number;
  points: number;
  /** added to the hole's radius squared */
  grow: number;
}

export const KINDS: Record<ObjectKind, KindInfo> = {
  cone: { r: 0.35, h: 0.8, points: 1, grow: 0.22 },
  person: { r: 0.4, h: 1.8, points: 2, grow: 0.28 },
  hydrant: { r: 0.4, h: 0.9, points: 1, grow: 0.22 },
  bench: { r: 0.9, h: 0.9, points: 3, grow: 0.5 },
  tree: { r: 1.1, h: 5, points: 4, grow: 0.7 },
  car: { r: 1.7, h: 1.5, points: 8, grow: 1.3 },
  kiosk: { r: 2.3, h: 3, points: 12, grow: 2.2 },
  bus: { r: 3.2, h: 3.2, points: 20, grow: 4 },
  house: { r: 5.2, h: 8, points: 40, grow: 9 },
  tower: { r: 8.5, h: 26, points: 100, grow: 22 },
};

export interface CityObject {
  kind: ObjectKind;
  x: number;
  z: number;
  /** rotation around the vertical axis */
  turn: number;
  /** 0..1, picks a colour variant */
  tint: number;
}

export function seededRandom(seed: number): () => number {
  let s = Math.abs(Math.floor(seed)) % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** Centre lines of the roads, on both axes. */
export function roadLines(): number[] {
  const lines: number[] = [];
  for (let c = -CITY_HALF + BLOCK / 2; c <= CITY_HALF; c += BLOCK) lines.push(c);
  return lines;
}

/** The whole city for one round. Same seed, same city. */
export function buildCity(seed: number): CityObject[] {
  const rand = seededRandom(seed);
  const out: CityObject[] = [];
  const add = (kind: ObjectKind, x: number, z: number, turn = rand() * Math.PI * 2) => {
    if (Math.abs(x) > CITY_HALF - 2 || Math.abs(z) > CITY_HALF - 2) return;
    out.push({ kind, x, z, turn, tint: rand() });
  };
  const roads = roadLines();
  const half = ROAD_WIDTH / 2;

  // ---- traffic and street furniture along every road ----
  for (const c of roads) {
    for (let t = -CITY_HALF + 4; t < CITY_HALF - 4; t += 7) {
      if (roads.some((r) => Math.abs(r - t) < half + 2)) continue; // keep crossings clear
      const roll = rand();
      const lane = (rand() < 0.5 ? -1 : 1) * 2.6;
      if (roll < 0.22) {
        add('car', c + lane, t, lane > 0 ? 0 : Math.PI);
        add('car', t, c + lane, lane > 0 ? Math.PI / 2 : -Math.PI / 2);
      } else if (roll < 0.27) {
        add('bus', c + lane, t, lane > 0 ? 0 : Math.PI);
      } else if (roll < 0.32) {
        add('bus', t, c + lane, lane > 0 ? Math.PI / 2 : -Math.PI / 2);
      }
      // pavements on both sides
      for (const side of [-1, 1]) {
        const edge = c + side * (half + 1.2);
        const p = rand();
        if (p < 0.18) add('person', edge, t + rand() * 4);
        else if (p < 0.26) add('cone', edge, t);
        else if (p < 0.31) add('hydrant', edge, t);
        const q = rand();
        if (q < 0.16) add('person', t + rand() * 4, edge);
        else if (q < 0.22) add('cone', t, edge);
        else if (q < 0.26) add('hydrant', t, edge);
      }
    }
  }

  // ---- blocks between the roads ----
  for (let i = 0; i < roads.length - 1; i++) {
    for (let j = 0; j < roads.length - 1; j++) {
      const x0 = roads[i] + half + 2;
      const x1 = roads[i + 1] - half - 2;
      const z0 = roads[j] + half + 2;
      const z1 = roads[j + 1] - half - 2;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const size = x1 - x0;
      const type = rand();
      // the middle of the city is downtown, the edges are greener
      const central = Math.hypot(cx, cz) < CITY_HALF * 0.5;
      if (type < (central ? 0.45 : 0.1)) {
        // downtown: a tower with kiosks around it
        add('tower', cx, cz, 0);
        for (const [dx, dz] of [[-1, -1], [1, 1], [-1, 1], [1, -1]]) {
          add('kiosk', cx + dx * (size / 2 - 3), cz + dz * (size / 2 - 3), 0);
        }
      } else if (type < 0.7) {
        // houses with gardens
        const q = size / 4;
        for (const [dx, dz] of [[-1, -1], [1, 1], [-1, 1], [1, -1]]) {
          add('house', cx + dx * q, cz + dz * q, Math.floor(rand() * 4) * (Math.PI / 2));
        }
        for (let k = 0; k < 6; k++) add('tree', x0 + rand() * size, z0 + rand() * size);
        add('car', cx + (rand() - 0.5) * 4, cz + (rand() - 0.5) * 4);
      } else {
        // park: trees, benches, people walking
        for (let k = 0; k < 14; k++) add('tree', x0 + 2 + rand() * (size - 4), z0 + 2 + rand() * (size - 4));
        for (let k = 0; k < 6; k++) add('bench', x0 + 3 + rand() * (size - 6), z0 + 3 + rand() * (size - 6));
        for (let k = 0; k < 10; k++) add('person', x0 + rand() * size, z0 + rand() * size);
        add('kiosk', cx, cz, 0);
      }
    }
  }
  return out;
}
