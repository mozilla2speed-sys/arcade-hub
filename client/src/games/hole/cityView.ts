/**
 * Draws the city of «Чёрная дыра» and animates swallowed things falling in.
 * Every kind of object is a few instanced meshes; a swallowed object is shrunk to
 * nothing, so the whole city costs a few dozen draw calls.
 */
import * as THREE from 'three';
import {
  CITY_HALF,
  KINDS,
  ROAD_WIDTH,
  buildCity,
  roadLines,
  type CityObject,
  type ObjectKind,
} from '../../../../shared/src/games/hole/city.js';
import type { Theme } from '../../theme.js';
import { lowPower } from '../../render/renderer.js';

interface Part {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  /** colour per object from its tint, or null for the material's own */
  colors: number[] | null;
}

const SHIRTS = [0xe0262f, 0x1769e0, 0xffc928, 0x18a058, 0xff3da5, 0xffffff, 0x8b3dff];
const CARS = [0xe0262f, 0x1769e0, 0xf2f4f7, 0x24262e, 0xffc928, 0x18a058, 0xff8a00];
const HOUSES = [0xf0e2c4, 0xd9a88a, 0xbfd7ea, 0xf4f6f8, 0xc9e4b4];
const TOWERS = [0x9aa3b5, 0x7d8aa5, 0xb7c4d6, 0x6d7b94];

function parts(kind: ObjectKind, night: boolean): Part[] {
  const std = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
  switch (kind) {
    case 'cone':
      return [{ geo: new THREE.ConeGeometry(0.3, 0.8, 8).translate(0, 0.4, 0), mat: std(0xff7a1a), colors: null }];
    case 'hydrant':
      return [{ geo: new THREE.CylinderGeometry(0.2, 0.26, 0.85, 8).translate(0, 0.42, 0), mat: std(0xd8282f), colors: null }];
    case 'person':
      return [
        { geo: new THREE.CylinderGeometry(0.22, 0.28, 1.2, 7).translate(0, 0.6, 0), mat: std(0xffffff), colors: SHIRTS },
        { geo: new THREE.SphereGeometry(0.22, 8, 6).translate(0, 1.45, 0), mat: std(0xe8b48c), colors: null },
      ];
    case 'bench':
      return [
        { geo: new THREE.BoxGeometry(1.7, 0.12, 0.55).translate(0, 0.45, 0), mat: std(0x9a6a3c), colors: null },
        { geo: new THREE.BoxGeometry(1.7, 0.5, 0.1).translate(0, 0.75, -0.25), mat: std(0x9a6a3c), colors: null },
      ];
    case 'tree':
      return [
        { geo: new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6).translate(0, 1.1, 0), mat: std(0x6b4527), colors: null },
        { geo: new THREE.IcosahedronGeometry(1.4, 0).translate(0, 3.2, 0), mat: std(night ? 0x1f5b66 : 0x2f8a3a, { flatShading: true }), colors: null },
      ];
    case 'car':
      return [
        { geo: new THREE.BoxGeometry(1.8, 0.7, 3.6).translate(0, 0.55, 0), mat: std(0xffffff, { roughness: 0.5 }), colors: CARS },
        { geo: new THREE.BoxGeometry(1.55, 0.6, 1.8).translate(0, 1.2, -0.2), mat: std(0x1a2230, { roughness: 0.3 }), colors: null },
      ];
    case 'kiosk':
      return [
        { geo: new THREE.BoxGeometry(3, 2.6, 3).translate(0, 1.3, 0), mat: std(0xffffff), colors: HOUSES },
        { geo: new THREE.BoxGeometry(3.6, 0.35, 3.6).translate(0, 2.75, 0), mat: std(0xe0262f), colors: null },
      ];
    case 'bus':
      return [
        { geo: new THREE.BoxGeometry(2.5, 2.6, 7.5).translate(0, 1.6, 0), mat: std(0xffc928, { roughness: 0.5 }), colors: null },
        { geo: new THREE.BoxGeometry(2.56, 0.8, 7.2).translate(0, 2.2, 0), mat: std(0x1a2230, { roughness: 0.3 }), colors: null },
      ];
    case 'house':
      return [
        { geo: new THREE.BoxGeometry(7, 6, 7).translate(0, 3, 0), mat: std(0xffffff), colors: HOUSES },
        { geo: new THREE.ConeGeometry(5.6, 3.2, 4).rotateY(Math.PI / 4).translate(0, 7.6, 0), mat: std(night ? 0x7a2f6c : 0xb5473a), colors: null },
      ];
    case 'tower':
      return [
        {
          geo: new THREE.BoxGeometry(12, 26, 12).translate(0, 13, 0),
          mat: std(0xffffff, { map: windows(false), emissiveMap: night ? windows(true) : null, emissive: night ? 0xffffff : 0x000000 }),
          colors: night ? [0x2b2160, 0x221c4a] : TOWERS,
        },
      ];
  }
}

/** Rows of windows for towers; `lit` gives the night glow map. */
function windows(lit: boolean) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = lit ? '#000' : '#fff';
  g.fillRect(0, 0, 64, 128);
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 5; col++) {
      if (lit && (row * 7 + col * 3) % 5 < 2) continue;
      g.fillStyle = lit ? ((row + col) % 3 ? '#ffd27a' : '#29e6ff') : '#5b6b80';
      g.fillRect(5 + col * 12, 4 + row * 8, 7, 5);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Falling {
  index: number;
  age: number;
  toX: number;
  toZ: number;
}

const FALL_SEC = 0.45;

export function createCityView(scene: THREE.Scene, theme: Theme) {
  const night = theme === 'night';
  const root = new THREE.Group();
  scene.add(root);

  // ---- light ----
  root.add(new THREE.HemisphereLight(night ? 0xaaa6ff : 0xeaf6ff, night ? 0x3a2470 : 0x7aa060, night ? 2.4 : 1.9));
  const sun = new THREE.DirectionalLight(night ? 0xc9d4ff : 0xfff2d0, night ? 1.2 : 2.1);
  sun.position.set(40, 80, 30);
  root.add(sun);

  // ---- ground, roads and pavements ----
  const size = CITY_HALF * 2;
  const flat = (w: number, d: number, color: number, x: number, z: number, y: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color, roughness: 1 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    root.add(m);
    return m;
  };
  flat(size + 400, size + 400, night ? 0x0c0824 : 0x6fae5a, 0, 0, -0.05);
  flat(size, size, night ? 0x2c2466 : 0x7fbf64, 0, 0, -0.02);
  const roads = roadLines();
  for (const c of roads) {
    flat(ROAD_WIDTH + 4, size, night ? 0x4a4290 : 0xc9ccd4, c, 0, 0.0);
    flat(size, ROAD_WIDTH + 4, night ? 0x4a4290 : 0xc9ccd4, 0, c, 0.001);
  }
  for (const c of roads) {
    flat(ROAD_WIDTH, size, night ? 0x1c1838 : 0x4a505c, c, 0, 0.01);
    flat(size, ROAD_WIDTH, night ? 0x1c1838 : 0x4a505c, 0, c, 0.011);
  }
  // lane marks between crossings
  const dashes: THREE.Matrix4[] = [];
  for (const c of roads) {
    for (let t = -CITY_HALF + 3; t < CITY_HALF; t += 6) {
      if (roads.some((r) => Math.abs(r - t) < ROAD_WIDTH / 2 + 1)) continue;
      dashes.push(new THREE.Matrix4().makeTranslation(c, 0.02, t));
      dashes.push(new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(t, 0.021, c));
    }
  }
  const dash = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(0.25, 2.5).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: night ? 0x29e6ff : 0xffffff }),
    dashes.length,
  );
  dashes.forEach((m, i) => dash.setMatrixAt(i, m));
  root.add(dash);
  // a low wall round the city
  const wallMat = new THREE.MeshStandardMaterial({ color: night ? 0xff3da5 : 0xd8303a, emissive: night ? 0xff3da5 : 0, emissiveIntensity: night ? 0.6 : 0 });
  for (const [w, d, x, z] of [
    [size + 2, 1, 0, CITY_HALF + 0.5],
    [size + 2, 1, 0, -CITY_HALF - 0.5],
    [1, size + 2, CITY_HALF + 0.5, 0],
    [1, size + 2, -CITY_HALF - 0.5, 0],
  ]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 1, d), wallMat);
    wall.position.set(x, 0.5, z);
    root.add(wall);
  }

  // ---- city objects ----
  let objects: CityObject[] = [];
  let meshes: { kind: ObjectKind; mesh: THREE.InstancedMesh }[] = [];
  /** for every object: its slot in the instanced meshes of its kind */
  let slot: number[] = [];
  let gone = new Uint8Array(0);
  let falling: Falling[] = [];
  let seed = -1;
  const objectRoot = new THREE.Group();
  root.add(objectRoot);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const s = new THREE.Vector3();

  const place = (i: number, x: number, y: number, z: number, scale: number, tilt = 0) => {
    const o = objects[i];
    q.setFromEuler(e.set(tilt, o.turn, tilt * 0.6));
    const size = o.kind === 'tower' ? 0.8 + o.tint * 0.5 : 1;
    m4.compose(v.set(x, y, z), q, s.set(scale, scale * size, scale));
    for (const m of meshes) if (m.kind === o.kind) m.mesh.setMatrixAt(slot[i], m4);
  };

  const build = (newSeed: number) => {
    seed = newSeed;
    for (const m of meshes) {
      objectRoot.remove(m.mesh);
      m.mesh.dispose();
    }
    objectRoot.children.length = 0;
    objects = buildCity(newSeed);
    gone = new Uint8Array(objects.length);
    falling = [];
    meshes = [];
    const byKind = new Map<ObjectKind, number[]>();
    slot = objects.map((o, i) => {
      const list = byKind.get(o.kind) ?? [];
      byKind.set(o.kind, list);
      list.push(i);
      return list.length - 1;
    });
    const color = new THREE.Color();
    for (const [kind, list] of byKind) {
      for (const part of parts(kind, night)) {
        const mesh = new THREE.InstancedMesh(part.geo, part.mat, list.length);
        if (part.colors) {
          list.forEach((i, k) => mesh.setColorAt(k, color.set(part.colors![Math.floor(objects[i].tint * part.colors!.length)])));
        }
        mesh.castShadow = false;
        // after the holes: a hole clears the depth below it, so things falling in stay visible
        mesh.renderOrder = 3;
        objectRoot.add(mesh);
        meshes.push({ kind, mesh });
      }
    }
    objects.forEach((o, i) => place(i, o.x, 0, o.z, 1));
    for (const m of meshes) m.mesh.instanceMatrix.needsUpdate = true;
  };

  return {
    get seed() {
      return seed;
    },
    objects: () => objects,

    /** A new city for a new round (or the first one). */
    setCity(newSeed: number) {
      if (newSeed !== seed) build(newSeed);
    },

    /** Swallowed before this client saw it: just gone. */
    hide(list: number[]) {
      for (const i of list) {
        if (i < 0 || i >= objects.length || gone[i]) continue;
        gone[i] = 1;
        place(i, 0, -50, 0, 0);
      }
      for (const m of meshes) m.mesh.instanceMatrix.needsUpdate = true;
    },

    /** Swallowed now: falls into the hole at (x, z). */
    swallow(i: number, x: number, z: number) {
      if (i < 0 || i >= objects.length || gone[i]) return;
      gone[i] = 1;
      falling.push({ index: i, age: 0, toX: x, toZ: z });
    },

    frame(dt: number) {
      if (falling.length === 0) return;
      for (const f of falling) {
        f.age += dt;
        const o = objects[f.index];
        const k = Math.min(1, f.age / FALL_SEC);
        const h = KINDS[o.kind].h;
        if (k >= 1) place(f.index, 0, -50, 0, 0);
        else {
          place(f.index, o.x + (f.toX - o.x) * k * 0.8, -k * k * (h + 2), o.z + (f.toZ - o.z) * k * 0.8, 1 - k * 0.5, k * 0.9);
        }
      }
      falling = falling.filter((f) => f.age < FALL_SEC);
      for (const m of meshes) m.mesh.instanceMatrix.needsUpdate = true;
    },

    background: new THREE.Color(night ? 0x0c0824 : 0x8fd8ff),
    lowPower,
  };
}
