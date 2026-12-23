/**
 * «Чёрная дыра» on the client: draws the city and the holes, predicts the own
 * hole's movement like the race predicts the own car, and shows the round.
 */
import * as THREE from 'three';
import type { NetClient } from '../../net.js';
import type { HoleBonusView, HoleView, InputState, PlayerInfo, ServerMessage, HolePhase } from '../../../../shared/src/messages.js';
import { CAR_COLORS } from '../../../../shared/src/games/car/cars.js';
import { TICK_SEC, type PendingInput } from '../../../../shared/src/games/car/prediction.js';
import { createHole, stepHole, type HoleBody } from '../../../../shared/src/games/hole/rules.js';
import type { Theme } from '../../theme.js';
import { disposeTree, getRenderer } from '../../render/renderer.js';
import { RemoteMotion, ServerClock } from '../car/remoteMotion.js';
import { sfx } from '../car/sound.js';
import { hideResults, setText, showOverlay } from '../car/hud.js';
import { createCityView } from './cityView.js';
import { bindHoleControls } from './holeControls.js';
import { showHoleResults, updateHoleBoard } from './holeHud.js';
import { buildHole, discGeometry, holeMaterial, rimGeometry } from './holeMesh.js';
import { recordHoleScore } from '../../records.js';
import { attachBonusRings, createBonusView } from './bonusView.js';

interface HoleSprite {
  group: THREE.Group;
  rim: THREE.Mesh;
  setRadius(r: number): void;
  rings: ReturnType<typeof attachBonusRings>;
  fx: { boost: number; magnet: number };
  label: THREE.Sprite;
  motion: RemoteMotion;
  r: number;
  view: HoleView;
}

const paint = (i: number) => (CAR_COLORS[i] ?? CAR_COLORS[0]).hex;

export class HoleGame {
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 1200);
  private renderer = getRenderer();
  private city: ReturnType<typeof createCityView>;
  private bonuses: ReturnType<typeof createBonusView>;
  /** the latest bonuses on the map (also read by browser tests with ?debug=1) */
  bonusList: HoleBonusView[] = [];
  private holes = new Map<string, HoleSprite>();
  private discGeo = discGeometry();
  private rimGeo = rimGeometry();
  private discMat = holeMaterial();
  private controls = bindHoleControls();
  private serverClock = new ServerClock();

  private pred: HoleBody = createHole();
  private prev = { x: 0, z: 0 };
  private smooth = { x: 0, z: 0 };
  private view = { x: 0, z: 0 };
  private pending: PendingInput[] = [];
  private seq = 0;
  private tickAcc = 0;
  private placed = false;
  private dead = false;
  private phase: HolePhase = 'lobby';
  private countdownShown = 0;
  private goUntil = 0;
  private myScore = 0;
  private zoom = 30;

  private raf = 0;
  private playing = true;
  private clock = new THREE.Clock();

  constructor(
    private net: NetClient,
    private myId: string,
    private roomCode: string,
    players: PlayerInfo[],
    theme: Theme,
  ) {
    this.city = createCityView(this.scene, theme);
    this.bonuses = createBonusView(this.scene);
    this.scene.background = this.city.background;
    this.scene.fog = new THREE.Fog(this.city.background, 160, 420);
    for (const p of players) this.spawn({ id: p.id, nick: p.nick, color: p.color, x: 0, z: 0, vx: 0, vz: 0, r: 1.6, score: 0 });
    hideResults();
    addEventListener('resize', this.onResize);
    this.onResize();
  }

  start() {
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    this.controls.destroy();
    showOverlay('');
    hideResults();
    disposeTree(this.scene);
  }

  handleServer(msg: ServerMessage) {
    if (msg.type === 'player_left') {
      this.remove(msg.playerId);
    } else if (msg.type === 'hole_state') {
      this.city.setCity(msg.seed);
      this.bonusList = msg.bonuses ?? [];
      this.bonuses.state(this.bonusList);
      if (msg.eatenAll) this.city.hide(msg.eatenAll);
      this.updatePhase(msg.phase, msg.countdown);
      this.serverClock.observe(msg.tick, performance.now());
      for (const h of msg.holes) {
        if (h.id === this.myId) this.applyOwn(h, msg.ack);
        const sprite = this.holes.get(h.id) ?? this.spawn(h);
        sprite.view = h;
        // between states the timers run down here
        sprite.fx = { boost: h.boost ?? 0, magnet: h.magnet ?? 0 };
        sprite.motion.push(msg.tick, { x: h.x, z: h.z, heading: Math.atan2(h.vx, h.vz), v: Math.hypot(h.vx, h.vz), steer: 0 });
      }
      // bots and players who left disappear from the list
      for (const id of this.holes.keys()) if (!msg.holes.some((h) => h.id === id)) this.remove(id);
      if (msg.eaten) {
        for (const i of msg.eaten) {
          const into = this.nearestHole(this.city.objects()[i]);
          this.city.swallow(i, into.x, into.z);
          if (into.id === this.myId) sfx.gulp();
        }
      }
      const minutes = Math.floor(msg.timeLeft / 60);
      const clock = `${minutes}:${String(msg.timeLeft % 60).padStart(2, '0')}`;
      setText('holeTime', msg.phase === 'playing' ? clock : msg.phase === 'finished' ? 'финиш' : '2:00');
      setText('nextRace', msg.phase === 'finished' ? `Следующий раунд через ${msg.timeLeft} с` : '');
      updateHoleBoard(msg.holes, this.myId, this.roomCode);
    } else if (msg.type === 'hole_result') {
      showOverlay('');
      const mine = msg.results.find((r) => r.id === this.myId);
      const record = mine && recordHoleScore(mine.score);
      showHoleResults(msg.results, this.myId, record ? 'новый рекорд!' : '');
    }
  }

  private nearestHole(obj: { x: number; z: number } | undefined) {
    let best = { id: '', x: obj?.x ?? 0, z: obj?.z ?? 0 };
    let dist = Infinity;
    if (!obj) return best;
    for (const [id, h] of this.holes) {
      const x = id === this.myId ? this.view.x : h.group.position.x;
      const z = id === this.myId ? this.view.z : h.group.position.z;
      const d = Math.hypot(obj.x - x, obj.z - z) - h.r;
      if (d < dist) {
        dist = d;
        best = { id, x, z };
      }
    }
    return best;
  }

  private updatePhase(phase: HolePhase, countdown?: number) {
    const before = this.phase;
    this.phase = phase;
    if (phase === 'lobby') {
      hideResults();
      showOverlay('Чёрная дыра', 'раунд скоро начнётся');
    } else if (phase === 'countdown' && countdown) {
      hideResults();
      if (countdown !== this.countdownShown) sfx.countdown();
      this.countdownShown = countdown;
      showOverlay(String(countdown));
    } else if (phase === 'playing') {
      if (before === 'countdown') {
        sfx.go();
        this.goUntil = performance.now() + 900;
        showOverlay('ВПЕРЁД!');
      } else if (performance.now() > this.goUntil && !this.dead) {
        showOverlay('');
      }
    }
    if (phase !== 'countdown') this.countdownShown = 0;
  }

  private applyOwn(h: HoleView, ack: number) {
    const before = { x: this.pred.x, z: this.pred.z };
    const before2 = { boost: this.pred.boost, magnet: this.pred.magnet };
    Object.assign(this.pred, { x: h.x, z: h.z, vx: h.vx, vz: h.vz, r: h.r, boost: h.boost ?? 0, magnet: h.magnet ?? 0 });
    if (this.pred.boost > before2.boost + 0.5 || this.pred.magnet > before2.magnet + 0.5) sfx.pickup();
    this.pending = this.pending.filter((p) => p.seq > ack);
    const wasDead = this.dead;
    this.dead = h.dead === true;
    if (this.dead && !wasDead) {
      sfx.boom(1);
      showOverlay('Вас проглотили', 'сейчас вернётесь маленьким');
    } else if (!this.dead && wasDead) showOverlay('');
    if (this.phase === 'playing' && !this.dead) for (const p of this.pending) stepHole(this.pred, p.keys, TICK_SEC);
    this.myScore = h.score;

    const dx = before.x - this.pred.x;
    const dz = before.z - this.pred.z;
    this.prev.x -= dx;
    this.prev.z -= dz;
    if (!this.placed || Math.hypot(dx, dz) > 8) {
      this.prev = { x: this.pred.x, z: this.pred.z };
      this.smooth = { x: 0, z: 0 };
      this.placed = true;
    } else {
      this.smooth.x += dx;
      this.smooth.z += dz;
    }
  }

  private tick() {
    const keys: InputState = this.controls.read();
    const input: PendingInput = { seq: this.seq++, keys };
    this.net.send({ type: 'input', keys, seq: input.seq });
    this.pending.push(input);
    if (this.pending.length > 40) this.pending.shift();
    this.prev = { x: this.pred.x, z: this.pred.z };
    if (this.placed && this.phase === 'playing' && !this.dead) stepHole(this.pred, keys, TICK_SEC);
  }

  private spawn(h: HoleView): HoleSprite {
    const { group, rim, setRadius } = buildHole(paint(h.color), this.discGeo, this.rimGeo, this.discMat);
    const rings = attachBonusRings(group);
    const label = makeLabel(h.nick);
    group.add(label);
    group.position.set(h.x, 0, h.z);
    this.scene.add(group);
    const sprite: HoleSprite = {
      group, rim, setRadius, rings, label, motion: new RemoteMotion(), r: h.r, view: h,
      fx: { boost: h.boost ?? 0, magnet: h.magnet ?? 0 },
    };
    this.holes.set(h.id, sprite);
    return sprite;
  }

  private remove(id: string) {
    const h = this.holes.get(id);
    if (!h) return;
    this.scene.remove(h.group);
    (h.rim.material as THREE.Material).dispose();
    (h.label.material as THREE.SpriteMaterial).map?.dispose();
    (h.label.material as THREE.Material).dispose();
    this.holes.delete(id);
  }

  private loop = () => {
    if (!this.playing) return;
    this.raf = requestAnimationFrame(this.loop);
    const elapsed = this.clock.getDelta();
    const dt = Math.min(elapsed, 0.05) || 0.016;

    this.tickAcc += Math.min(elapsed, 0.25);
    while (this.tickAcc >= TICK_SEC) {
      this.tickAcc -= TICK_SEC;
      this.tick();
    }
    const alpha = this.tickAcc / TICK_SEC;
    const decay = Math.exp(-12 * dt);
    this.smooth.x *= decay;
    this.smooth.z *= decay;
    this.view = {
      x: this.prev.x + (this.pred.x - this.prev.x) * alpha + this.smooth.x,
      z: this.prev.z + (this.pred.z - this.prev.z) * alpha + this.smooth.z,
    };

    const renderTime = this.serverClock.renderTime(performance.now());
    for (const [id, h] of this.holes) {
      const mine = id === this.myId;
      const target = mine ? this.pred.r : h.view.r;
      // growing is shown smoothly, shrinking after being swallowed at once
      h.r = target < h.r - 1 ? target : h.r + (target - h.r) * Math.min(1, 6 * dt);
      if (mine) h.group.position.set(this.view.x, 0, this.view.z);
      else if (!h.motion.empty) {
        const at = h.motion.at(renderTime);
        h.group.position.set(at.x, 0, at.z);
      }
      h.group.visible = !h.view.dead && (mine ? this.placed : !h.motion.empty);
      h.setRadius(h.r);
      const fx = mine ? this.pred : h.fx;
      if (!mine) {
        h.fx.boost = Math.max(0, h.fx.boost - dt);
        h.fx.magnet = Math.max(0, h.fx.magnet - dt);
      }
      h.rings(h.r, fx.magnet, fx.boost, dt);
      h.label.position.set(0, 1.5 + h.r * 0.3, -h.r - 0.8);
      h.label.scale.set(4 + h.r * 0.4, 1 + h.r * 0.1, 1);
    }

    this.city.frame(dt);
    this.bonuses.frame(dt);
    const fx = [
      this.pred.magnet > 0 ? `Магнит ${Math.ceil(this.pred.magnet)} с` : '',
      this.pred.boost > 0 ? `Ускорение ${Math.ceil(this.pred.boost)} с` : '',
    ].filter(Boolean).join(' · ');
    setText('holeFx', fx);
    this.followCamera(dt);
    this.renderer.render(this.scene, this.camera);
    setText('holeScore', String(this.myScore));
  };

  private followCamera(dt: number) {
    const r = this.holes.get(this.myId)?.r ?? 1.6;
    // a bigger hole sees more of the city; a tall phone screen needs more height
    const want = (this.camera.aspect < 1 ? 34 : 26) + r * 3.2;
    this.zoom += (want - this.zoom) * Math.min(1, 2 * dt);
    this.camera.position.set(this.view.x, this.zoom, this.view.z + this.zoom * 0.62);
    this.camera.lookAt(this.view.x, 0, this.view.z - 2);
  }

  private onResize = () => {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  };
}

function makeLabel(text: string) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.font = '700 30px Rubik, system-ui, sans-serif';
  g.textAlign = 'center';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,.6)';
  g.strokeText(text, 128, 44);
  g.fillStyle = '#fff';
  g.fillText(text, 128, 44);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, fog: false }));
  s.renderOrder = 5;
  return s;
}
