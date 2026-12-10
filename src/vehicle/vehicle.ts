import * as THREE from 'three';
import { RAPIER, GROUP_VEHICLE, type Physics } from '../physics/physics';
import { SURFACES, bumpNoise, type Surface, type SurfaceId } from '../physics/surfaces';
import type { DriveCommand } from '../core/input';
import type { DrivingTuning } from '../core/config';
import { torqueAt, type VehicleSpec } from './spec';
import { approach } from '../core/input';

export interface WheelState {
  local: THREE.Vector3; // ponto de fixação da suspensão (referencial do chassi, origem = CG)
  front: boolean;
  left: boolean;
  driven: boolean;
  grounded: boolean;
  compression: number;
  prevCompression: number;
  load: number;
  steer: number;
  spin: number; // ângulo visual (rad)
  spinRate: number;
  slipLat: number; // ângulo de deriva (rad)
  slipLong: number; // 0..1 patinação/travamento
  skid: number; // 0..1 intensidade de derrapagem (áudio/efeitos)
  surface: Surface;
  contact: THREE.Vector3;
  normal: THREE.Vector3;
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _mount = new THREE.Vector3();
const _wf = new THREE.Vector3();
const _gf = new THREE.Vector3();
const _gr = new THREE.Vector3();
const _r = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _imp = new THREE.Vector3();
const _app = new THREE.Vector3();

export class Vehicle {
  body!: RAPIER.RigidBody;
  colliderHandles = new Set<number>();
  wheels: WheelState[] = [];
  radius: number;

  // estado de condução (dados reais da simulação)
  steer = 0; // -1..1
  steerAngle = 0; // rad (média)
  gear = 1; // -1 = ré, 1..n
  rpm = 850;
  shiftTimer = 0;
  throttle = 0; // efetivo
  brake = 0; // efetivo
  handbrake = false;
  speed = 0; // m/s longitudinal
  speedAbs = 0;
  limiter = false;
  wheelspin = 0;
  escActive = 0;
  tcsActive = 0;
  load = 0; // carga do motor 0..1
  lateralG = 0;
  longG = 0;
  flipped = 0;
  distance = 0; // m percorridos
  lightsOn = false;
  private reverseHold = 0;
  private prevVel = new THREE.Vector3();

  // interpolação para render
  prevPos = new THREE.Vector3();
  prevQuat = new THREE.Quaternion();
  pos = new THREE.Vector3();
  quat = new THREE.Quaternion();
  up = new THREE.Vector3(0, 1, 0);
  forward = new THREE.Vector3(0, 0, 1);
  velocity = new THREE.Vector3();
  yawRate = 0;

  constructor(
    private physics: Physics,
    readonly spec: VehicleSpec,
    public tuning: DrivingTuning,
    public surfaceAt: (x: number, z: number) => SurfaceId,
    geom?: { radius: number; track: number; wheelbase: number },
  ) {
    this.radius = geom?.radius ?? spec.wheelRadius;
    const track = geom?.track ?? spec.track;
    const wb = geom?.wheelbase ?? spec.wheelbase;
    const a = wb * (1 - spec.frontWeight);
    const b = wb * spec.frontWeight;
    const mountY = this.radius + spec.suspension.restLength - 0.1 - spec.comHeight;
    const defs: [boolean, boolean][] = [[true, true], [true, false], [false, true], [false, false]];
    for (const [front, left] of defs) {
      const drive = spec.transmission.drive;
      this.wheels.push({
        local: new THREE.Vector3(left ? track / 2 : -track / 2, mountY, front ? a : -b),
        front, left,
        driven: drive === 'awd' || (drive === 'fwd' ? front : !front),
        grounded: false, compression: 0, prevCompression: 0, load: 0, steer: 0, spin: 0, spinRate: 0,
        slipLat: 0, slipLong: 0, skid: 0, surface: SURFACES.asphalt, contact: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0),
      });
    }
  }

  spawn(x: number, y: number, z: number, yaw: number) {
    const s = this.spec;
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    if (!this.body) {
      const desc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setRotation(q)
        .setCcdEnabled(true)
        .setLinearDamping(0.02)
        .setAngularDamping(0.25)
        .setAdditionalMassProperties(s.mass, { x: 0, y: 0, z: 0 }, { x: s.inertia[0], y: s.inertia[1], z: s.inertia[2] }, { x: 0, y: 0, z: 0, w: 1 });
      this.body = this.physics.world.createRigidBody(desc);
      const groundClear = 0.17;
      const [hx, hy, hz] = s.body.half;
      const lower = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(0, -s.comHeight + groundClear + hy, 0)
        .setDensity(0).setFriction(0.35).setRestitution(0.08)
        .setCollisionGroups(GROUP_VEHICLE)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(2500);
      const [cx, cy, cz] = s.body.cabinHalf;
      const [ox, oy, oz] = s.body.cabinOffset;
      const cabin = RAPIER.ColliderDesc.cuboid(cx, cy, cz)
        .setTranslation(ox, -s.comHeight + groundClear + 2 * hy + cy - 0.02 + (oy - 0.52), oz)
        .setDensity(0).setFriction(0.35).setRestitution(0.08)
        .setCollisionGroups(GROUP_VEHICLE)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(2500);
      this.colliderHandles.add(this.physics.world.createCollider(lower, this.body).handle);
      this.colliderHandles.add(this.physics.world.createCollider(cabin, this.body).handle);
    } else {
      this.body.setTranslation({ x, y, z }, true);
      this.body.setRotation(q, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    this.gear = 1;
    this.rpm = s.engine.idle;
    this.steer = 0;
    for (const w of this.wheels) { w.compression = w.prevCompression = 0.1; w.spinRate = 0; }
    this.readState();
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.prevVel.set(0, 0, 0);
  }

  private readState() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.pos.set(t.x, t.y, t.z);
    this.quat.set(r.x, r.y, r.z, r.w);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    this.forward.set(0, 0, 1).applyQuaternion(this.quat);
    const lv = this.body.linvel();
    this.velocity.set(lv.x, lv.y, lv.z);
  }

  /** Um passo de física (timestep fixo). */
  step(dt: number, cmd: DriveCommand) {
    const s = this.spec;
    const T = this.tuning;
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.readState();

    _q.copy(this.quat);
    _up.copy(this.up);
    _fwd.copy(this.forward);
    _right.set(-1, 0, 0).applyQuaternion(_q);
    const lv = this.body.linvel();
    const av = this.body.angvel();
    _v.set(lv.x, lv.y, lv.z);
    _w.set(av.x, av.y, av.z);
    const vLongBody = _v.dot(_fwd);
    const vLatBody = _v.dot(_right);
    this.speed = vLongBody;
    this.speedAbs = Math.abs(vLongBody);
    this.yawRate = _w.dot(_up);
    this.distance += _v.length() * dt;

    // acelerações (para câmera/HUD)
    _imp.copy(_v).sub(this.prevVel).divideScalar(dt);
    this.longG = THREE.MathUtils.lerp(this.longG, _imp.dot(_fwd) / 9.81, 0.08);
    this.lateralG = THREE.MathUtils.lerp(this.lateralG, _imp.dot(_right) / 9.81, 0.08);
    this.prevVel.copy(_v);

    // ---------- câmbio automático e mapeamento de pedais ----------
    let accel = cmd.throttle;
    let brake = cmd.brake;
    if (this.gear >= 1) {
      if (cmd.brake > 0.2 && cmd.throttle < 0.05 && vLongBody < 0.6) {
        this.reverseHold += dt;
        if (this.reverseHold > 0.22 && vLongBody < 0.3) { this.gear = -1; this.reverseHold = 0; }
      } else this.reverseHold = 0;
    } else {
      accel = cmd.brake;
      brake = cmd.throttle;
      if (cmd.throttle > 0.2 && vLongBody > -0.6) { this.gear = 1; accel = cmd.throttle; brake = 0; }
    }
    this.handbrake = cmd.handbrake;

    // ---------- direção progressiva ----------
    const v = this.speedAbs;
    if (cmd.steerAnalog) {
      this.steer = approach(this.steer, cmd.steerTarget, 6 * dt);
    } else if (cmd.steerTarget !== 0) {
      const tgt = cmd.steerTarget;
      if (Math.sign(this.steer) !== Math.sign(tgt) && Math.abs(this.steer) > 0.01) {
        this.steer = approach(this.steer, 0, (T.steerReturn + T.steerRiseLow) * dt);
      } else {
        if (Math.abs(this.steer) < T.steerInitial) this.steer = tgt * T.steerInitial; // resposta imediata
        const rise = THREE.MathUtils.lerp(T.steerRiseLow, T.steerRiseHigh, THREE.MathUtils.clamp(v / 33, 0, 1));
        this.steer = approach(this.steer, tgt, rise * dt);
      }
    } else {
      this.steer = approach(this.steer, 0, T.steerReturn * (1 + v / 40) * dt);
    }
    const maxLock = THREE.MathUtils.degToRad(T.highSpeedLockDeg + (T.maxLockDeg - T.highSpeedLockDeg) / (1 + (v / 9) ** 2));
    let delta = this.steer * maxLock;

    // ângulo de deriva do eixo dianteiro (para assistências)
    const front = this.wheels[0];
    _r.copy(front.local).applyQuaternion(_q);
    _vp.copy(_w).cross(_r).add(_v);
    const vfLong = _vp.dot(_fwd);
    const betaF = Math.atan2(_vp.dot(_right), Math.max(Math.abs(vfLong), 1));
    const peak = THREE.MathUtils.degToRad(s.tire.peakSlipDeg);
    if (T.steerAssist > 0 && v > 6) {
      const lim = peak * 1.25;
      const clamped = THREE.MathUtils.clamp(delta, -lim - betaF, lim - betaF);
      const k = T.steerAssist * THREE.MathUtils.clamp((v - 6) / 10, 0, 1);
      delta = THREE.MathUtils.lerp(delta, clamped, k);
    }
    const betaBody = Math.atan2(vLatBody, Math.max(Math.abs(vLongBody), 1));
    if (T.countersteer > 0 && v > 5 && vLongBody > 0 && !cmd.handbrake && Math.abs(betaBody) > 0.09) {
      const k = T.countersteer * THREE.MathUtils.clamp((Math.abs(betaBody) - 0.09) * 4, 0, 1);
      delta = THREE.MathUtils.lerp(delta, THREE.MathUtils.clamp(-betaF, -maxLock, maxLock), k * 0.6);
    }
    this.steerAngle = delta;
    // Ackermann
    const L = front.local.z - this.wheels[2].local.z;
    const tw = front.local.x - this.wheels[1].local.x;
    if (Math.abs(delta) > 1e-4) {
      const R = L / Math.tan(Math.abs(delta));
      const inner = Math.atan(L / (R - tw / 2));
      const outer = Math.atan(L / (R + tw / 2));
      const leftTurn = delta > 0;
      this.wheels[0].steer = Math.sign(delta) * (leftTurn ? inner : outer);
      this.wheels[1].steer = Math.sign(delta) * (leftTurn ? outer : inner);
    } else {
      this.wheels[0].steer = this.wheels[1].steer = 0;
    }

    // ---------- ESC (frenagem seletiva moderada) ----------
    const escBrake = [0, 0, 0, 0];
    this.escActive = 0;
    if (T.esc > 0 && !cmd.handbrake && v > 7 && this.gear >= 1) {
      let rRef = (vLongBody * Math.tan(delta)) / L;
      const rMax = (s.tire.mu * 9.81) / Math.max(v, 1);
      rRef = THREE.MathUtils.clamp(rRef, -rMax, rMax);
      const err = this.yawRate - rRef;
      if (Math.sign(err) === Math.sign(this.yawRate) && Math.abs(err) > 0.1) {
        const f = T.esc * THREE.MathUtils.clamp((Math.abs(err) - 0.1) * 9000, 0, 3800);
        escBrake[this.yawRate > 0 ? 1 : 0] = f; // roda dianteira externa
        accel *= 1 - T.esc * THREE.MathUtils.clamp((Math.abs(err) - 0.1) * 3, 0, 0.7);
        this.escActive = THREE.MathUtils.clamp(f / 2500, 0, 1);
      }
    }

    // ---------- controle de tração ----------
    this.tcsActive = 0;
    if (T.tcs > 0 && this.wheelspin > 0.15) {
      const cut = T.tcs * THREE.MathUtils.clamp((this.wheelspin - 0.15) * 2.2, 0, 0.85);
      accel *= 1 - cut;
      this.tcsActive = cut;
    }

    // ---------- motor e transmissão ----------
    const tr = s.transmission;
    const E = s.engine;
    const ratio = this.gear === -1 ? tr.reverse * tr.final : tr.gears[this.gear - 1] * tr.final;
    let drivenV = 0;
    let nd = 0;
    for (const wh of this.wheels) if (wh.driven) { drivenV += Math.abs(vLongBody); nd++; }
    drivenV /= Math.max(nd, 1);
    const wheelRpm = (drivenV / this.radius) * (60 / (2 * Math.PI));
    const rpmWheels = wheelRpm * ratio * (1 + this.wheelspin * 0.9);
    const clutchRpm = E.idle + accel * (2600 - E.idle);
    let rpmTarget = Math.max(rpmWheels, accel > 0.05 && rpmWheels < clutchRpm ? clutchRpm : E.idle);
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      rpmTarget = Math.max(E.idle, rpmWheels);
    }
    this.rpm = THREE.MathUtils.clamp(approach(this.rpm, rpmTarget, 14000 * dt), E.idle * 0.95, E.limiter + 60);
    if (this.rpm >= E.limiter) this.limiter = true;
    else if (this.rpm < E.limiter - 180) this.limiter = false;
    let engineTorque = accel * torqueAt(s, this.rpm);
    if (this.limiter) engineTorque = 0;
    if (accel < 0.05 && rpmWheels > E.idle + 150) engineTorque -= E.engineBrake * (this.rpm / E.redline);
    else if (accel < 0.05 && brake < 0.05) engineTorque = 22; // arrasto do conversor (creep)
    this.load = THREE.MathUtils.clamp(engineTorque / torqueAt(s, this.rpm), -0.5, 1);
    let wheelTorque = this.shiftTimer > 0 ? 0 : engineTorque * ratio * tr.efficiency;
    if (this.gear === -1) wheelTorque = -wheelTorque;
    const drivePerWheel = wheelTorque / Math.max(nd, 1) / this.radius;

    // troca de marchas automática
    if (this.gear >= 1 && this.shiftTimer <= 0) {
      const up = THREE.MathUtils.lerp(2500, E.redline - 200, Math.pow(accel, 1.3));
      const down = THREE.MathUtils.lerp(1150, 3300, accel);
      if (this.gear < tr.gears.length && this.rpm > up && this.wheelspin < 0.3) {
        this.gear++;
        this.shiftTimer = tr.shiftTime;
      } else if (this.gear > 1) {
        const rpmLower = rpmWheels * (tr.gears[this.gear - 2] / tr.gears[this.gear - 1]);
        if (this.rpm < down && rpmLower < E.redline - 400) {
          this.gear--;
          this.shiftTimer = tr.shiftTime * 0.8;
        }
      }
    }

    // ---------- suspensão ----------
    const sus = s.suspension;
    const maxLen = sus.restLength + this.radius;
    const springMul = T.springMul;
    const dampMul = T.damperMul;
    for (const wh of this.wheels) {
      _mount.copy(wh.local).applyQuaternion(_q).add(this.pos);
      const hit = this.physics.ray(_mount.x, _mount.y, _mount.z, -_up.x, -_up.y, -_up.z, maxLen + 0.05, this.body);
      wh.prevCompression = wh.compression;
      if (hit && hit.distance <= maxLen) {
        wh.contact.copy(_up).multiplyScalar(-hit.distance).add(_mount);
        const src = this.physics.surfaceOf.get(hit.colliderHandle) ?? 'map';
        wh.surface = SURFACES[src === 'map' ? this.surfaceAt(wh.contact.x, wh.contact.z) : src];
        const bump = bumpNoise(wh.contact.x, wh.contact.z, wh.surface.bumpFreq) * wh.surface.bump;
        wh.compression = THREE.MathUtils.clamp(maxLen - hit.distance + bump, 0, sus.restLength);
        wh.grounded = true;
        wh.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      } else {
        wh.compression = 0;
        wh.grounded = false;
        wh.load = 0;
      }
      const k = (wh.front ? sus.springF : sus.springR) * springMul;
      const cv = (wh.compression - wh.prevCompression) / dt;
      const c = (cv > 0 ? (wh.front ? sus.bumpF : sus.bumpR) : (wh.front ? sus.reboundF : sus.reboundR)) * dampMul;
      let f = k * wh.compression + c * cv;
      const stop = sus.restLength * 0.85;
      if (wh.compression > stop) f += 220000 * (wh.compression - stop);
      wh.load = wh.grounded ? Math.max(0, f) : 0;
    }
    // barras estabilizadoras
    for (const [l, r, kArb] of [[0, 1, sus.arbF], [2, 3, sus.arbR]] as const) {
      const wl = this.wheels[l];
      const wr = this.wheels[r];
      if (!wl.grounded || !wr.grounded) continue;
      const f = (wl.compression - wr.compression) * kArb;
      wl.load = Math.max(0, wl.load + f);
      wr.load = Math.max(0, wr.load - f);
    }

    // ---------- forças dos pneus ----------
    const mEff = s.mass / 4;
    let spinAcc = 0;
    const brakeTotal = s.brakes.maxForce * brake;
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      _mount.copy(wh.local).applyQuaternion(_q).add(this.pos);
      if (wh.load > 0) {
        _imp.copy(_up).multiplyScalar(wh.load * dt);
        this.body.applyImpulseAtPoint(_imp, _mount, true);
      }
      if (!wh.grounded) {
        wh.skid = 0; wh.slipLat = 0; wh.slipLong = 0;
        wh.spinRate = approach(wh.spinRate, wh.driven ? (drivePerWheel > 0 ? 30 : 0) : wh.spinRate * 0.98, 40 * dt);
        wh.spin += wh.spinRate * dt;
        continue;
      }
      const nrm = wh.normal;
      _wf.copy(_fwd).applyAxisAngle(_up, wh.steer);
      _gf.copy(nrm).multiplyScalar(_wf.dot(nrm));
      _gf.subVectors(_wf, _gf).normalize();
      _gr.crossVectors(_gf, nrm).normalize();
      _r.subVectors(wh.contact, this.pos);
      _vp.copy(_w).cross(_r).add(_v);
      const vLong = _vp.dot(_gf);
      const vLat = _vp.dot(_gr);
      const surf = wh.surface;
      const mu = s.tire.mu * surf.grip * T.gripMul;
      const Fmax = mu * wh.load;

      // longitudinal
      let Fx = wh.driven ? drivePerWheel : 0;
      let spinning = 0;
      const bForce = brakeTotal * (wh.front ? s.brakes.frontBias : 1 - s.brakes.frontBias) / 2 + escBrake[i];
      const locked = cmd.handbrake && !wh.front;
      if (bForce > 0 && !locked) {
        const stopF = Math.abs(vLong) * mEff / dt;
        Fx += -Math.sign(vLong) * Math.min(bForce, stopF);
      }
      Fx += -surf.rolling * wh.load * Math.tanh(vLong * 2);
      if (Math.abs(Fx) > Fmax) {
        spinning = THREE.MathUtils.clamp((Math.abs(Fx) - Fmax) / Math.max(Fmax, 1), 0, 2);
        Fx = Math.sign(Fx) * Fmax * surf.slideGrip;
      }

      // lateral (curva normalizada com pico e queda para deslizamento)
      const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), s.tire.lowSpeedRef));
      const x = Math.abs(alpha) / peak;
      const curve = x <= 1 ? 2 * x - x * x : Math.max(surf.slideGrip, 1 - (x - 1) * 0.22);
      let Fy = -Math.sign(alpha) * Fmax * curve;

      if (locked) {
        // roda travada: atrito cinético oposto à velocidade de escorregamento
        const sp = Math.hypot(vLong, vLat);
        const Fk = Fmax * surf.slideGrip * 0.92;
        if (sp > 0.5) {
          Fx = (-vLong / sp) * Fk;
          Fy = (-vLat / sp) * Fk * 0.85;
        } else {
          Fx = THREE.MathUtils.clamp(-vLong * mEff / dt, -Fk, Fk);
          Fy = THREE.MathUtils.clamp(-vLat * mEff / dt, -Fk, Fk);
        }
        spinning = sp > 1 ? 1 : 0;
      } else {
        const fyMax = Math.sqrt(Math.max(0, Fmax * Fmax - Fx * Fx));
        Fy = THREE.MathUtils.clamp(Fy, -fyMax, fyMax);
      }

      wh.slipLat = alpha;
      wh.slipLong = spinning;
      wh.skid = THREE.MathUtils.clamp(Math.max((x - 0.85) * 0.9, spinning * 0.8) * THREE.MathUtils.clamp(Math.hypot(vLong, vLat) / 3, 0, 1), 0, 1);
      if (wh.driven) spinAcc += spinning;

      const rc = (wh.front ? sus.rollCenterF : sus.rollCenterR);
      _app.copy(_up).multiplyScalar(rc).add(wh.contact);
      _imp.copy(_gf).multiplyScalar(Fx * dt).addScaledVector(_gr, Fy * dt);
      this.body.applyImpulseAtPoint(_imp, _app, true);

      const roll = vLong / this.radius;
      const target = locked ? 0 : roll + (wh.driven ? Math.sign(drivePerWheel) * spinning * 25 : 0);
      wh.spinRate = approach(wh.spinRate, target, 300 * dt);
      wh.spin += wh.spinRate * dt;
    }
    this.wheelspin = THREE.MathUtils.lerp(this.wheelspin, spinAcc / Math.max(nd, 1), 0.15);

    // ---------- aerodinâmica ----------
    const sp2 = _v.lengthSq();
    if (sp2 > 0.01) {
      const drag = 0.5 * 1.2 * s.aero.cdA * sp2;
      _imp.copy(_v).normalize().multiplyScalar(-drag * dt);
      this.body.applyImpulse(_imp, true);
    }

    this.throttle = accel;
    this.brake = brake;
    this.flipped = _up.y < 0.35 ? this.flipped + dt : 0;
  }

  /** Transformação interpolada para render. */
  renderTransform(alpha: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    outPos.lerpVectors(this.prevPos, this.pos, alpha);
    outQuat.slerpQuaternions(this.prevQuat, this.quat, alpha);
  }

  get grounded() {
    return this.wheels.some((w) => w.grounded);
  }
  get allGrounded() {
    return this.wheels.every((w) => w.grounded);
  }
  get kmh() {
    return this.speed * 3.6;
  }
  get skidAmount() {
    return Math.max(...this.wheels.map((w) => w.skid));
  }
}
