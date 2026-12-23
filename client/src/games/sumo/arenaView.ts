/** The arena of «Сумо»: a round platform over water that gets smaller. */
import * as THREE from 'three';
import type { Theme } from '../../theme.js';
import { lowPower } from '../../render/renderer.js';

const WATER_Y = -14;

/** Top of the platform, drawn once: rings to judge distance, a striped edge. */
function topTexture(night: boolean) {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const mid = size / 2;
  const disc = (r: number, color: string) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(mid, mid, r * mid, 0, Math.PI * 2);
    g.fill();
  };
  // stripes round the edge, then the floor over them
  const stripes = night ? ['#29e6ff', '#ff3da5'] : ['#ffffff', '#e0262f'];
  for (let i = 0; i < 48; i++) {
    g.fillStyle = stripes[i % 2];
    g.beginPath();
    g.moveTo(mid, mid);
    g.arc(mid, mid, mid, (i / 48) * Math.PI * 2, ((i + 1) / 48) * Math.PI * 2);
    g.fill();
  }
  disc(0.93, night ? '#25213d' : '#e9c98f');
  disc(0.62, night ? '#7a5cff' : '#c9a366');
  disc(0.605, night ? '#2c2750' : '#f2d7a4');
  disc(0.2, night ? '#29e6ff' : '#c9a366');
  disc(0.185, night ? '#25213d' : '#e9c98f');
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function createArenaView(scene: THREE.Scene, theme: Theme) {
  const night = theme === 'night';
  const background = new THREE.Color(night ? 0x0c0824 : 0x8fd8ff);
  scene.background = background;
  scene.fog = new THREE.Fog(background, 90, 320);

  scene.add(new THREE.HemisphereLight(night ? 0xaaa6ff : 0xeaf6ff, night ? 0x3a2470 : 0x9a8a60, night ? 2 : 1.8));
  const sun = new THREE.DirectionalLight(night ? 0xc9d4ff : 0xfff2d0, night ? 1.4 : 2.2);
  sun.position.set(30, 60, 20);
  sun.castShadow = !lowPower;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -36, right: 36, top: 36, bottom: -36, near: 10, far: 130 });
  sun.shadow.bias = -0.0004;
  scene.add(sun);

  const platform = new THREE.Group();
  const top = new THREE.Mesh(
    new THREE.CircleGeometry(1, 72).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: topTexture(night), roughness: 0.9 }),
  );
  top.receiveShadow = true;
  const side = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 0.8, 5, 72, 1, true).translate(0, -2.5, 0),
    new THREE.MeshStandardMaterial({ color: night ? 0x3a2f7a : 0xa67c45, roughness: 1 }),
  );
  platform.add(top, side);
  scene.add(platform);

  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: night ? 0x1a1450 : 0x2a9fd6, roughness: 0.3 }),
  );
  water.position.y = WATER_Y;
  scene.add(water);

  const splashes: { mesh: THREE.Mesh; age: number }[] = [];
  const splashGeo = new THREE.TorusGeometry(1, 0.18, 6, 24).rotateX(Math.PI / 2);

  return {
    waterY: WATER_Y,
    setRadius(r: number) {
      platform.scale.set(r, 1, r);
    },
    splash(x: number, z: number) {
      const mesh = new THREE.Mesh(splashGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }));
      mesh.position.set(x, WATER_Y + 0.3, z);
      scene.add(mesh);
      splashes.push({ mesh, age: 0 });
    },
    frame(dt: number) {
      for (let i = splashes.length - 1; i >= 0; i--) {
        const s = splashes[i];
        s.age += dt;
        s.mesh.scale.setScalar(1 + s.age * 7);
        (s.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - s.age);
        if (s.age < 1) continue;
        scene.remove(s.mesh);
        (s.mesh.material as THREE.Material).dispose();
        splashes.splice(i, 1);
      }
    },
  };
}
