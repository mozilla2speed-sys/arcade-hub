/**
 * What power-ups look like: boxes on the road, rockets, mines, explosions, and the
 * nitro flame, shield bubble and spin of a hit car. Pure drawing: the server
 * decides everything (see server/src/games/car/weapons.ts).
 */
import * as THREE from 'three';
import type { ShotState } from '../../../../shared/src/messages.js';
import { STUN_SEC, pickupSpots } from '../../../../shared/src/games/car/items.js';
import type { Track } from '../../../../shared/src/games/car/tracks.js';
import type { Theme } from '../../theme.js';
import type { CarModel } from '../../render/carModels.js';

interface ShotView {
  mesh: THREE.Object3D;
  state: ShotState;
}

interface Boom {
  mesh: THREE.Mesh;
  age: number;
  life: number;
  grow: number;
}

export function createWeaponsView(scene: THREE.Scene, track: Track, theme: Theme) {
  const night = theme === 'night';
  const root = new THREE.Group();
  scene.add(root);

  // ---- boxes ----
  const boxGeo = new THREE.BoxGeometry(1.4, 1.4, 1.4);
  const boxMat = new THREE.MeshStandardMaterial({
    color: night ? 0x29e6ff : 0x7a5cff,
    emissive: night ? 0x29e6ff : 0x5a3cff,
    emissiveIntensity: night ? 1.2 : 0.45,
    transparent: true,
    opacity: 0.85,
    roughness: 0.3,
  });
  const markMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const boxes = pickupSpots(track).map((spot, i) => {
    const box = new THREE.Group();
    box.add(new THREE.Mesh(boxGeo, boxMat));
    // a bright band on every side, readable from far away
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.3, 1.46), markMat);
    box.add(band);
    box.position.set(spot.x, 1.3, spot.z);
    box.rotation.y = i;
    root.add(box);
    return box;
  });

  // ---- shots ----
  const rocketBody = new THREE.CylinderGeometry(0.26, 0.26, 1.7, 8).rotateX(Math.PI / 2);
  const rocketMat = new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.4 });
  const glowGeo = new THREE.SphereGeometry(0.55, 10, 8);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffa02a });
  const mineGeo = new THREE.CylinderGeometry(0.75, 0.9, 0.35, 12);
  const mineMat = new THREE.MeshStandardMaterial({ color: 0x24262e, roughness: 0.6 });
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
  const shots = new Map<number, ShotView>();

  const makeShot = (s: ShotState): THREE.Object3D => {
    const g = new THREE.Group();
    if (s.kind === 'rocket') {
      g.add(new THREE.Mesh(rocketBody, rocketMat));
      const flame = new THREE.Mesh(glowGeo, glowMat);
      flame.position.z = -1.05;
      g.add(flame);
      g.position.y = 1;
    } else {
      g.add(new THREE.Mesh(mineGeo, mineMat));
      const light = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), lightMat);
      light.position.y = 0.25;
      light.name = 'light';
      g.add(light);
      g.position.y = 0.18;
    }
    root.add(g);
    return g;
  };

  // ---- explosions ----
  const boomGeo = new THREE.SphereGeometry(1, 16, 12);
  const booms: Boom[] = [];

  let time = 0;

  return {
    /** Latest state from the server. */
    state(boxesOff: number[], list: ShotState[]) {
      const off = new Set(boxesOff);
      boxes.forEach((b, i) => (b.visible = !off.has(i)));
      const seen = new Set<number>();
      for (const s of list) {
        seen.add(s.id);
        const view = shots.get(s.id);
        if (view) {
          view.state = s;
          // small corrections are blended in frame(); a jump is taken as is
          if (Math.hypot(view.mesh.position.x - s.x, view.mesh.position.z - s.z) > 6) {
            view.mesh.position.x = s.x;
            view.mesh.position.z = s.z;
          }
        } else {
          const mesh = makeShot(s);
          mesh.position.x = s.x;
          mesh.position.z = s.z;
          shots.set(s.id, { mesh, state: s });
        }
      }
      for (const [id, view] of shots) {
        if (seen.has(id)) continue;
        root.remove(view.mesh);
        shots.delete(id);
      }
    },

    /** An explosion (or a shield taking the hit) at a point. */
    boom(kind: 'boom' | 'shield', x: number, z: number) {
      const mat = new THREE.MeshBasicMaterial({
        color: kind === 'boom' ? 0xff8a1a : 0x29e6ff,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(boomGeo, mat);
      mesh.position.set(x, 1, z);
      root.add(mesh);
      booms.push({ mesh, age: 0, life: kind === 'boom' ? 0.55 : 0.4, grow: kind === 'boom' ? 6 : 4 });
    },

    frame(dt: number) {
      time += dt;
      boxes.forEach((b, i) => {
        b.rotation.y += dt * 1.6;
        b.position.y = 1.3 + Math.sin(time * 3 + i) * 0.15;
      });
      for (const { mesh, state } of shots.values()) {
        if (state.kind === 'rocket') {
          // between states the rocket keeps flying the way it was going
          state.x += Math.sin(state.heading) * state.v * dt;
          state.z += Math.cos(state.heading) * state.v * dt;
          const k = 1 - Math.exp(-20 * dt);
          mesh.position.x += (state.x - mesh.position.x) * k;
          mesh.position.z += (state.z - mesh.position.z) * k;
          mesh.rotation.y = state.heading;
        } else {
          const light = mesh.getObjectByName('light');
          if (light) light.visible = Math.sin(time * 10) > 0;
        }
      }
      for (let i = booms.length - 1; i >= 0; i--) {
        const b = booms[i];
        b.age += dt;
        const k = b.age / b.life;
        b.mesh.scale.setScalar(0.6 + k * b.grow);
        (b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
        if (k >= 1) {
          root.remove(b.mesh);
          (b.mesh.material as THREE.Material).dispose();
          booms.splice(i, 1);
        }
      }
    },
  };
}

export interface Effects {
  boost: number;
  shield: number;
  stun: number;
}

/** Nitro flame, shield bubble and spin-out for one car model. */
export function attachEffects(model: CarModel) {
  const flame = new THREE.Mesh(
    new THREE.ConeGeometry(0.32, 1.6, 10).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x5ad8ff, transparent: true, opacity: 0.85, depthWrite: false }),
  );
  flame.position.set(0, 0.55, -2.9);
  flame.visible = false;
  model.car.add(flame);

  const bubble = new THREE.Mesh(
    new THREE.SphereGeometry(2.7, 20, 14),
    new THREE.MeshBasicMaterial({ color: 0x29e6ff, transparent: true, opacity: 0.22, depthWrite: false }),
  );
  bubble.position.y = 0.9;
  bubble.scale.set(0.8, 0.6, 1);
  bubble.visible = false;
  model.car.add(bubble);

  let flicker = 0;
  return {
    /** Call after the shell's lean is set for this frame. */
    update(fx: Effects, dt: number) {
      flicker += dt * 30;
      flame.visible = fx.boost > 0;
      if (flame.visible) flame.scale.set(1, 1, 0.8 + Math.abs(Math.sin(flicker)) * 0.5);
      bubble.visible = fx.shield > 0;
      // the last two seconds the shield blinks, so its end is no surprise
      if (bubble.visible && fx.shield < 2) bubble.visible = Math.sin(flicker * 0.5) > -0.3;
      if (fx.stun > 0) {
        const k = 1 - fx.stun / STUN_SEC;
        model.shell.rotation.y = k * Math.PI * 2;
        model.shell.position.y = Math.sin(k * Math.PI) * 1.2;
      } else {
        model.shell.rotation.y = 0;
        model.shell.position.y = 0;
      }
    },
  };
}
