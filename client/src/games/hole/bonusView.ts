/** Bonuses of «Чёрная дыра» on the map, and how a hole looks while one is on. */
import * as THREE from 'three';
import type { HoleBonusView } from '../../../../shared/src/messages.js';
import { MAGNET_REACH } from '../../../../shared/src/games/hole/rules.js';

const COLORS = { magnet: 0xff3da5, speed: 0x29d6ff } as const;

/** A little picture of the bonus, drawn once per kind. */
function icon(kind: HoleBonusView['kind']) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = '#ffffff';
  g.lineWidth = 18;
  if (kind === 'magnet') {
    // a horseshoe magnet: an arc with two legs
    g.beginPath();
    g.moveTo(34, 30);
    g.lineTo(34, 66);
    g.arc(64, 66, 30, Math.PI, 0, true);
    g.lineTo(94, 30);
    g.stroke();
    g.strokeStyle = '#ff3da5';
    for (const x of [34, 94]) {
      g.beginPath();
      g.moveTo(x, 20);
      g.lineTo(x, 34);
      g.stroke();
    }
  } else {
    // two chevrons: fast forward
    for (const x of [30, 64]) {
      g.beginPath();
      g.moveTo(x, 34);
      g.lineTo(x + 30, 64);
      g.lineTo(x, 94);
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createBonusView(scene: THREE.Scene) {
  const root = new THREE.Group();
  scene.add(root);
  const orbGeo = new THREE.SphereGeometry(1.1, 16, 12);
  const ringGeo = new THREE.TorusGeometry(1.7, 0.12, 8, 32);
  const materials = {
    magnet: new THREE.MeshBasicMaterial({ color: COLORS.magnet, transparent: true, opacity: 0.85 }),
    speed: new THREE.MeshBasicMaterial({ color: COLORS.speed, transparent: true, opacity: 0.85 }),
  };
  const icons = {
    magnet: new THREE.SpriteMaterial({ map: icon('magnet'), depthTest: false }),
    speed: new THREE.SpriteMaterial({ map: icon('speed'), depthTest: false }),
  };
  const shown = new Map<number, THREE.Group>();
  let time = 0;

  return {
    state(list: HoleBonusView[]) {
      const seen = new Set<number>();
      for (const b of list) {
        seen.add(b.id);
        if (shown.has(b.id)) continue;
        const g = new THREE.Group();
        g.add(new THREE.Mesh(orbGeo, materials[b.kind]));
        const ring = new THREE.Mesh(ringGeo, materials[b.kind]);
        ring.name = 'ring';
        g.add(ring);
        const sprite = new THREE.Sprite(icons[b.kind]);
        sprite.scale.set(2.4, 2.4, 1);
        sprite.position.y = 2.6;
        sprite.renderOrder = 6;
        g.add(sprite);
        g.position.set(b.x, 1.4, b.z);
        root.add(g);
        shown.set(b.id, g);
      }
      for (const [id, g] of shown) {
        if (seen.has(id)) continue;
        root.remove(g);
        shown.delete(id);
      }
    },
    frame(dt: number) {
      time += dt;
      for (const [id, g] of shown) {
        g.position.y = 1.4 + Math.sin(time * 3 + id) * 0.3;
        const ring = g.getObjectByName('ring')!;
        ring.rotation.x = time * 2;
        ring.rotation.y = time * 1.3;
      }
    },
  };
}

/** Rings round a hole while a bonus is on: the magnet's reach, a glow for speed. */
export function attachBonusRings(group: THREE.Group) {
  const reach = new THREE.Mesh(
    new THREE.RingGeometry(0.94, 1, 64).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: COLORS.magnet, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  reach.position.y = 0.06;
  reach.renderOrder = 2;
  const glow = new THREE.Mesh(
    new THREE.RingGeometry(1.14, 1.45, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: COLORS.speed, transparent: true, opacity: 0.8, depthWrite: false }),
  );
  glow.position.y = 0.06;
  glow.renderOrder = 2;
  group.add(reach, glow);
  let time = 0;
  return (r: number, magnet: number, boost: number, dt: number) => {
    time += dt;
    reach.visible = magnet > 0 && (magnet > 2 || Math.sin(time * 12) > 0);
    // pulses inwards: things are pulled in
    const pulse = 1 - ((time * 0.8) % 1) * 0.15;
    reach.scale.setScalar((r + MAGNET_REACH) * pulse);
    glow.visible = boost > 0 && (boost > 1.5 || Math.sin(time * 12) > 0);
    glow.scale.setScalar(r);
  };
}
