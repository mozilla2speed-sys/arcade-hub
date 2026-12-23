/**
 * «Сумо» on the client: draws the arena and the cars, predicts the own car's
 * driving like the race does. Hits come from the server, so the own car is
 * corrected when somebody rams it; the correction is blended in.
 */
import * as THREE from 'three';
import type { NetClient } from '../../net.js';
import type { PlayerInfo, ServerMessage, SumoCarView, SumoPhase } from '../../../../shared/src/messages.js';
import { CAR_COLORS, getCar, type CarSpec } from '../../../../shared/src/games/car/cars.js';
import { R } from '../../../../shared/src/games/car/physics.js';
import { TICK_SEC, type PendingInput } from '../../../../shared/src/games/car/prediction.js';
import { arenaRadius, createSumoCar, stepSumo, topSpeed } from '../../../../shared/src/games/sumo/physics.js';
import type { Theme } from '../../theme.js';
import { buildCar, type CarModel } from '../../render/carModels.js';
import { makeLabel } from '../../render/label.js';
import { disposeTree, getRenderer } from '../../render/renderer.js';
import { bindControls } from '../car/controls.js';
import { hideResults, resetHud, setText, showBanner, showOverlay } from '../car/hud.js';
import { RemoteMotion, ServerClock } from '../car/remoteMotion.js';
import { sfx, startEngine, stopEngine, updateEngine } from '../car/sound.js';
import { createArenaView } from './arenaView.js';
import { resetSumoBoard, showSumoResults, updateSumoBoard } from './sumoHud.js';

interface Pose {
  x: number;
  z: number;
  heading: number;
}

interface CarSprite {
  model: CarModel;
  motion: RemoteMotion;
  view: SumoCarView;
  /** in the air after leaving the arena: speed downwards, and sideways as it left */
  falling: { vy: number; vx: number; vz: number } | null;
  /** nothing to draw: fell into the water, or waits for the next round */
  gone: boolean;
}

/** a sudden change of the own car's speed that driving cannot explain, m/s */
const HIT_SPEED = 4;

const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class SumoGame {
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 700);
  private renderer = getRenderer();
  private arena: ReturnType<typeof createArenaView>;
  private cars = new Map<string, CarSprite>();
  private controls = bindControls();
  private serverClock = new ServerClock();
  private button = document.getElementById('itemBtn')!;

  private spec: CarSpec;
  private pred = createSumoCar();
  private prev: Pose = { x: 0, z: 0, heading: 0 };
  /** visual-only offset that hides server corrections, decays to zero */
  private smooth: Pose = { x: 0, z: 0, heading: 0 };
  private view: Pose = { x: 0, z: 0, heading: 0 };
  private placed = false;
  private out = false;
  private pending: PendingInput[] = [];
  private seq = 0;
  private tickAcc = 0;
  private throttle = false;

  private phase: SumoPhase = 'lobby';
  private countdownShown = 0;
  private goUntil = 0;
  private fightTime = 0;
  private radius = arenaRadius(0);
  private camHeading = 0;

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
    this.arena = createArenaView(this.scene, theme);
    this.spec = getCar(players.find((p) => p.id === myId)?.car ?? 'sedan');
    resetHud();
    resetSumoBoard();
    this.button.hidden = false;
    addEventListener('resize', this.onResize);
    this.onResize();
  }

  start() {
    startEngine();
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    this.controls.destroy();
    stopEngine();
    resetHud();
    disposeTree(this.scene);
  }

  handleServer(msg: ServerMessage) {
    if (msg.type === 'sumo_result') {
      showOverlay('');
      showBanner('');
      showSumoResults(msg.results, this.myId);
      if (msg.results.some((r) => r.id === this.myId && r.place === 1)) sfx.finish();
      return;
    }
    if (msg.type !== 'sumo_state') return;

    this.updatePhase(msg.phase, msg.countdown, msg.cars.length);
    this.serverClock.observe(msg.tick, performance.now());
    // the arena keeps its last size while the results are shown
    if (msg.phase === 'fight') this.fightTime = msg.fightTime;
    else if (msg.phase !== 'finished') this.fightTime = 0;

    for (const c of msg.cars) {
      const sprite = this.cars.get(c.id) ?? this.spawn(c);
      this.updateOut(sprite, c);
      sprite.view = c;
      if (c.id === this.myId) this.applyOwn(c, msg.ack);
      else if (!c.out) {
        const forward = c.vx * Math.sin(c.heading) + c.vz * Math.cos(c.heading);
        sprite.motion.push(msg.tick, { x: c.x, z: c.z, heading: c.heading, v: forward, steer: 0 });
      }
    }
    // every state lists all the cars there are
    for (const id of this.cars.keys()) if (!msg.cars.some((c) => c.id === id)) this.remove(id);

    setText('hudPlace', `${msg.cars.filter((c) => !c.out).length} / ${msg.cars.length}`);
    setText('hudLap', String(msg.cars.find((c) => c.id === this.myId)?.wins ?? 0));
    const left = msg.phase === 'finished' ? 0 : msg.timeLeft;
    setText('hudTime', `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    setText('nextRace', msg.phase === 'finished' ? `Следующий раунд через ${msg.timeLeft} с` : '');
    updateSumoBoard(msg.cars, this.myId, this.roomCode);
  }

  private updatePhase(phase: SumoPhase, countdown: number | undefined, cars: number) {
    const before = this.phase;
    this.phase = phase;
    if (phase === 'lobby') {
      hideResults();
      showOverlay('Сумо', cars > 1 ? 'раунд скоро начнётся' : 'ждём соперника: позовите друга по ссылке');
    } else if (phase === 'countdown' && countdown) {
      if (countdown !== this.countdownShown) sfx.countdown();
      this.countdownShown = countdown;
      showOverlay(String(countdown));
    } else if (phase === 'fight' && before === 'countdown') {
      sfx.go();
      this.goUntil = performance.now() + 900;
      showOverlay('БОЙ!');
    }
    if (phase !== 'countdown') this.countdownShown = 0;
  }

  /** Notice cars leaving the arena, and coming back for the next round. */
  private updateOut(s: CarSprite, now: SumoCarView) {
    if (now.out && !s.view.out) {
      s.falling = { vy: 0, vx: now.vx, vz: now.vz };
      if (now.id === this.myId) sfx.boom(0.7);
    } else if (!now.out && s.view.out) {
      s.falling = null;
      s.gone = false;
      s.motion = new RemoteMotion();
      s.model.car.position.y = 0;
      s.model.shell.rotation.set(0, 0, 0);
      if (now.id === this.myId) this.placed = false;
    }
  }

  private applyOwn(c: SumoCarView, ack: number) {
    const before = { ...this.pred };
    const { x, z, heading, vx, vz, cooldown } = c;
    Object.assign(this.pred, { x, z, heading, vx, vz, cooldown, dashing: c.dashing ?? 0 });
    this.pending = this.pending.filter((p) => p.seq > ack);
    this.out = c.out === true;
    if (this.phase === 'fight' && !this.out) {
      for (const p of this.pending) stepSumo(this.pred, p.keys, TICK_SEC, this.spec);
      if (this.placed && Math.hypot(before.vx - this.pred.vx, before.vz - this.pred.vz) > HIT_SPEED) sfx.bump();
    }

    const d = {
      x: before.x - this.pred.x,
      z: before.z - this.pred.z,
      heading: angleDiff(before.heading, this.pred.heading),
    };
    if (!this.placed || Math.hypot(d.x, d.z) > 8) {
      this.prev = { x: this.pred.x, z: this.pred.z, heading: this.pred.heading };
      this.smooth = { x: 0, z: 0, heading: 0 };
      this.camHeading = this.pred.heading;
      this.placed = true;
      return;
    }
    for (const k of ['x', 'z', 'heading'] as const) {
      // move the interpolation start with the correction, and show it gradually
      this.prev[k] -= d[k];
      this.smooth[k] += d[k];
    }
  }

  private tick() {
    const keys = this.controls.read();
    this.throttle = keys.up;
    const input: PendingInput = { seq: this.seq++, keys };
    this.net.send({ type: 'input', keys, seq: input.seq });
    this.pending.push(input);
    if (this.pending.length > 40) this.pending.shift();
    this.prev = { x: this.pred.x, z: this.pred.z, heading: this.pred.heading };
    if (!this.placed || this.phase !== 'fight' || this.out) return;
    const { cooldown } = this.pred;
    stepSumo(this.pred, keys, TICK_SEC, this.spec);
    if (this.pred.cooldown > cooldown) sfx.nitro();
  }

  private spawn(c: SumoCarView): CarSprite {
    const model = buildCar(c.car, (CAR_COLORS[c.color] ?? CAR_COLORS[0]).hex);
    if (c.id !== this.myId) model.car.add(makeLabel(c.nick));
    model.car.position.set(c.x, 0, c.z);
    this.scene.add(model.car);
    const sprite: CarSprite = { model, motion: new RemoteMotion(), view: c, falling: null, gone: c.out === true };
    this.cars.set(c.id, sprite);
    return sprite;
  }

  private remove(id: string) {
    const s = this.cars.get(id);
    if (!s) return;
    this.scene.remove(s.model.car);
    disposeTree(s.model.car);
    this.cars.delete(id);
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
    for (const k of ['x', 'z', 'heading'] as const) this.smooth[k] *= decay;
    this.view = {
      x: this.prev.x + (this.pred.x - this.prev.x) * alpha + this.smooth.x,
      z: this.prev.z + (this.pred.z - this.prev.z) * alpha + this.smooth.z,
      heading: this.prev.heading + angleDiff(this.pred.heading, this.prev.heading) * alpha + this.smooth.heading,
    };

    // between states the arena keeps shrinking at its own pace
    if (this.phase === 'fight') this.fightTime += dt;
    this.radius = arenaRadius(this.fightTime);
    this.arena.setRadius(this.radius);
    this.arena.frame(dt);

    const renderTime = this.serverClock.renderTime(performance.now());
    for (const [id, s] of this.cars) this.drawCar(id, s, renderTime, dt);

    this.followCamera(dt);
    this.renderer.render(this.scene, this.camera);
    this.updateHud();
  };

  private drawCar(id: string, s: CarSprite, renderTime: number, dt: number) {
    const { car, shell, wheels } = s.model;
    const mine = id === this.myId;
    car.visible = !s.gone && (mine ? this.placed : !s.motion.empty || s.falling !== null);
    if (s.falling) {
      const f = s.falling;
      f.vy -= 22 * dt;
      car.position.x += f.vx * dt;
      car.position.z += f.vz * dt;
      car.position.y += f.vy * dt;
      shell.rotation.x += dt * 2.5;
      if (car.position.y < this.arena.waterY) {
        this.arena.splash(car.position.x, car.position.z);
        s.falling = null;
        s.gone = true;
      }
      return;
    }
    if (!car.visible) return;
    const at = mine ? this.view : s.motion.at(renderTime);
    car.position.set(at.x, 0, at.z);
    car.rotation.y = at.heading;
    const forward = s.view.vx * Math.sin(at.heading) + s.view.vz * Math.cos(at.heading);
    for (const w of wheels) w.spin.rotation.x += (forward / R) * dt;
    s.model.tailMat.emissiveIntensity = s.view.dashing ? 5 : 0.6;
  }

  private followCamera(dt: number) {
    const tall = this.camera.aspect < 1;
    if (this.out || !this.placed) {
      // out of the round: watch the whole arena from above
      const h = tall ? 62 : 40;
      this.camera.position.lerp(new THREE.Vector3(0, h, h * 0.75), 1 - Math.exp(-2.5 * dt));
      this.camera.lookAt(0, 0, 0);
      return;
    }
    // turns a little slower than the car, so a spin does not whip the view round
    this.camHeading += angleDiff(this.view.heading, this.camHeading) * (1 - Math.exp(-5 * dt));
    const back = tall ? 14 : 12;
    const fx = Math.sin(this.camHeading);
    const fz = Math.cos(this.camHeading);
    const target = new THREE.Vector3(this.view.x - fx * back, tall ? 11 : 8.5, this.view.z - fz * back);
    this.camera.position.lerp(target, 1 - Math.exp(-9 * dt));
    this.camera.lookAt(this.view.x + fx * 5, 0, this.view.z + fz * 5);
  }

  private updateHud() {
    const fighting = this.phase === 'fight' && !this.out;
    if (this.phase === 'fight' && performance.now() > this.goUntil) showOverlay('');
    if (this.phase === 'fight' && this.out) showBanner('Вы вне арены: ждите следующего раунда');
    else if (fighting && this.radius - Math.hypot(this.view.x, this.view.z) < 4) showBanner('Осторожно, край!');
    else showBanner('');

    const ready = this.pred.cooldown === 0;
    this.button.classList.toggle('empty', !fighting || !ready);
    setText('itemName', ready || !fighting ? 'Рывок' : `${this.pred.cooldown.toFixed(1)} с`);
    const speed = fighting ? Math.hypot(this.pred.vx, this.pred.vz) / topSpeed(this.spec) : 0;
    updateEngine(speed * 0.6, fighting && this.throttle, 0, 0);
  }

  private onResize = () => {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  };
}
