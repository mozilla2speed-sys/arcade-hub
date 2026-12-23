/**
 * The menu background for «Чёрная дыра»: a hole wanders round a city on its own,
 * swallowing what it can, and starts again in a new city when it has grown big.
 */
import * as THREE from 'three';
import { CAR_COLORS } from '../../../../shared/src/games/car/cars.js';
import { TICK_SEC } from '../../../../shared/src/games/car/prediction.js';
import { KINDS } from '../../../../shared/src/games/hole/city.js';
import { canSwallow, createHole, growBy, stepHole } from '../../../../shared/src/games/hole/rules.js';
import type { Theme } from '../../theme.js';
import { disposeTree } from '../../render/renderer.js';
import { createCityView } from './cityView.js';
import { buildHole } from './holeMesh.js';

/** Grown this big, the show starts over in a new city, m. */
const RESTART_RADIUS = 7;

export function createHolePreview(theme: Theme, color: number) {
  const scene = new THREE.Scene();
  const city = createCityView(scene, theme);
  scene.background = city.background;
  scene.fog = new THREE.Fog(city.background, 120, 360);
  const look = buildHole((CAR_COLORS[color] ?? CAR_COLORS[0]).hex);
  scene.add(look.group);

  let hole = createHole();
  let eaten = new Uint8Array(0);
  let aim: [number, number] = [1, 0];
  let think = 0;
  let acc = 0;
  let shown = 1.6;
  const prev = { x: 0, z: 0 };

  const restart = () => {
    city.setCity(1 + Math.floor(Math.random() * 1e9));
    eaten = new Uint8Array(city.objects().length);
    hole = createHole((Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80);
    shown = hole.r;
    Object.assign(prev, { x: hole.x, z: hole.z });
  };

  /** Head for the most points nearby that fit, like a calm bot. */
  const decide = () => {
    const objects = city.objects();
    let best = -1;
    let value = 0;
    for (let i = 0; i < objects.length; i++) {
      if (eaten[i]) continue;
      const o = objects[i];
      const info = KINDS[o.kind];
      if (info.r > hole.r * 0.9) continue;
      const d = Math.hypot(o.x - hole.x, o.z - hole.z);
      if (d > 40) continue;
      const v = Math.sqrt(info.points) / (d + 3);
      if (v > value) {
        value = v;
        best = i;
      }
    }
    const t = best >= 0 ? objects[best] : { x: 0, z: 0 };
    const dx = t.x - hole.x;
    const dz = t.z - hole.z;
    const len = Math.hypot(dx, dz) || 1;
    aim = [dx / len, dz / len];
  };

  const step = () => {
    think -= TICK_SEC;
    if (think <= 0) {
      think = 0.5;
      decide();
    }
    Object.assign(prev, { x: hole.x, z: hole.z });
    // a calm pace: this is scenery, not a round
    stepHole(hole, { up: false, down: false, left: false, right: false, brake: false, sx: aim[0] * 0.6, sy: aim[1] * 0.6 }, TICK_SEC);
    const objects = city.objects();
    for (let i = 0; i < objects.length; i++) {
      if (eaten[i] || !canSwallow(hole, objects[i])) continue;
      eaten[i] = 1;
      city.swallow(i, hole.x, hole.z);
      growBy(hole, KINDS[objects[i].kind].grow);
    }
    if (hole.r > RESTART_RADIUS) restart();
  };

  restart();

  return {
    scene,
    setColor(index: number) {
      (look.rim.material as THREE.MeshBasicMaterial).color.set((CAR_COLORS[index] ?? CAR_COLORS[0]).hex);
    },
    /** Advance by dt seconds; returns where the camera should look. */
    update(dt: number, camera: THREE.PerspectiveCamera) {
      acc += dt;
      while (acc >= TICK_SEC) {
        acc -= TICK_SEC;
        step();
      }
      const k = acc / TICK_SEC;
      const x = prev.x + (hole.x - prev.x) * k;
      const z = prev.z + (hole.z - prev.z) * k;
      shown += (hole.r - shown) * Math.min(1, 5 * dt);
      look.group.position.set(x, 0, z);
      look.setRadius(shown);
      city.frame(dt);
      const height = (innerWidth < innerHeight ? 30 : 22) + shown * 3;
      camera.position.set(x, height, z + height * 0.7);
      camera.lookAt(x, 0, z - 1);
    },
    dispose() {
      disposeTree(scene);
    },
  };
}
