import * as THREE from 'three';
import { RAPIER, GROUP_VEHICLE, type Physics } from '../physics/physics';
import { SURFACES, bumpNoise, type Surface, type SurfaceId } from '../physics/surfaces';
import type { DriveCommand } from '../core/input';
import { DRIVE_MODES, type DriveMode, type DrivingTuning } from '../core/config';
import type { VehicleSpec } from './spec';
import { approach } from '../core/input';
import { Powertrain } from './powertrain';
import { tireForce, type TireOut } from './tire';

export interface WheelState {
  local: THREE.Vector3; // fixação da suspensão (referencial do chassi; origem = CG)
  front: boolean;
  left: boolean;
  driveShare: number; // fração do torque motriz
  grounded: boolean;
  compression: number;
  prevCompression: number;
  compVel: number;
  load: number;
  steer: number;
  omega: number; // rad/s — rotação real da roda
  spin: number; // ângulo visual acumulado
  slipLat: number; // rad
  slipRatio: number; // κ
  skid: number; // 0..1 (áudio/efeitos)
  absFactor: number;
  fx: number; fy: number;
  surface: Surface;
  contact: THREE.Vector3;
  normal: THREE.Vector3;
  // telemetria do contato (efeitos de pneu: fumaça, marcas, áudio)
  vLong: number; // m/s no referencial do pneu
  vLat: number;
  wheelSpeed: number; // ω·r (m/s)
  slideV: number; // velocidade de deslizamento do contato (m/s)
  sN: number; // deslizamento combinado normalizado (1 = pico de aderência)
  locked: boolean; // roda parada com o carro em movimento
  rest: number; // curso livre da suspensão desta roda (m) — inclui ajuste de altura
  camber: number; // rad (visual + efeito na aderência)
  toe: number; // rad (+ = aponta para dentro)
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
const _tire: TireOut = { fx: 0, fy: 0, s: 0, fmax: 0 };

export class Vehicle {
  body!: RAPIER.RigidBody;
  colliderHandles = new Set<number>();
  wheels: WheelState[] = [];
  radius: number;
  pt: Powertrain;
  mode: DriveMode = 'sport';

  steer = 0;
  steerAngle = 0;
  throttle = 0; // pedal filtrado (0..1)
  brake = 0;
  handbrake = false;
  speed = 0;
  speedAbs = 0;
  wheelspin = 0;
  escActive = 0;
  tcsActive = 0;
  absActive = 0;
  /** ângulo de deriva da carroceria (rad): + = deslizando para a direita do carro */
  beta = 0;
  lateralG = 0;
  longG = 0;
  flipped = 0;
  distance = 0;
  lightsOn = false;
  wheelForce = 0; // soma das forças longitudinais nos pneus (N)
  bump = 0; // velocidade máxima de compressão (m/s) — lombadas/meio-fio
  private prevVel = new THREE.Vector3();

  prevPos = new THREE.Vector3();
  prevQuat = new THREE.Quaternion();
  pos = new THREE.Vector3();
  quat = new THREE.Quaternion();
  up = new THREE.Vector3(0, 1, 0);
  forward = new THREE.Vector3(0, 0, 1);
  velocity = new THREE.Vector3();
  angularVelocity = new THREE.Vector3();
  yawRate = 0;

  get gear() { return this.pt.gear; }
  get rpm() { return this.pt.rpm; }
  get shiftTimer() { return this.pt.shiftTimer; }
  get limiter() { return this.pt.limiter; }
  get load() { return this.pt.load; }

  constructor(
    private physics: Physics,
    readonly spec: VehicleSpec,
    public tuning: DrivingTuning,
    public surfaceAt: (x: number, z: number) => SurfaceId,
    geom?: { radius: number; track: number; wheelbase: number },
  ) {
    this.pt = new Powertrain(spec);
    this.radius = geom?.radius ?? spec.wheelRadius;
    const track = geom?.track ?? spec.track;
    const wb = geom?.wheelbase ?? spec.wheelbase;
    const a = wb * (1 - spec.frontWeight);
    const b = wb * spec.frontWeight;
    const mountY = this.radius + spec.suspension.restLength - 0.1 - spec.comHeight;
    const tr = spec.transmission;
    const fs = tr.drive === 'fwd' ? 1 : tr.drive === 'rwd' ? 0 : tr.frontSplit ?? 0.5;
    for (const [front, left] of [[true, true], [true, false], [false, true], [false, false]] as [boolean, boolean][]) {
      this.wheels.push({
        local: new THREE.Vector3(left ? track / 2 : -track / 2, mountY, front ? a : -b),
        front, left, driveShare: (front ? fs : 1 - fs) / 2,
        grounded: false, compression: 0, prevCompression: 0, compVel: 0, load: 0, steer: 0, omega: 0, spin: 0,
        slipLat: 0, slipRatio: 0, skid: 0, absFactor: 1, fx: 0, fy: 0,
        vLong: 0, vLat: 0, wheelSpeed: 0, slideV: 0, sN: 0, locked: false,
        rest: Math.max(0.16, spec.suspension.restLength + (front ? spec.suspension.restOffsetF ?? 0 : spec.suspension.restOffsetR ?? 0)),
        camber: THREE.MathUtils.degToRad(front ? spec.suspension.camberF ?? 0 : spec.suspension.camberR ?? 0),
        toe: THREE.MathUtils.degToRad(front ? spec.suspension.toeF ?? 0 : spec.suspension.toeR ?? 0),
        surface: SURFACES.asphalt, contact: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0),
      });
    }
  }

  spawn(x: number, y: number, z: number, yaw: number) {
    const s = this.spec;
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    if (!this.body) {
      const desc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z).setRotation(q).setCcdEnabled(true)
        .setLinearDamping(0).setAngularDamping(0.08)
        .setAdditionalMassProperties(s.mass, { x: 0, y: 0, z: 0 }, { x: s.inertia[0], y: s.inertia[1], z: s.inertia[2] }, { x: 0, y: 0, z: 0, w: 1 });
      this.body = this.physics.world.createRigidBody(desc);
      const clear = 0.17;
      const [hx, hy, hz] = s.body.half;
      const lower = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(0, -s.comHeight + clear + hy, 0)
        .setDensity(0).setFriction(0.35).setRestitution(0.08).setCollisionGroups(GROUP_VEHICLE)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(2500);
      const [cx, cy, cz] = s.body.cabinHalf;
      const [ox, , oz] = s.body.cabinOffset;
      const cabin = RAPIER.ColliderDesc.cuboid(cx, cy, cz).setTranslation(ox, -s.comHeight + clear + 2 * hy + cy - 0.02, oz)
        .setDensity(0).setFriction(0.35).setRestitution(0.08).setCollisionGroups(GROUP_VEHICLE)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(2500);
      this.colliderHandles.add(this.physics.world.createCollider(lower, this.body).handle);
      this.colliderHandles.add(this.physics.world.createCollider(cabin, this.body).handle);
    } else {
      this.body.setTranslation({ x, y, z }, true);
      this.body.setRotation(q, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    const manual = this.pt.manual;
    this.pt = new Powertrain(s);
    this.pt.manual = manual;
    this.steer = 0;
    this.throttle = this.brake = 0;
    for (const w of this.wheels) { w.compression = w.prevCompression = 0.1; w.omega = 0; w.absFactor = 1; }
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

  step(dt: number, cmd: DriveCommand) {
    const s = this.spec;
    const T = this.tuning;
    const M = DRIVE_MODES[this.mode];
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
    this.angularVelocity.copy(_w);
    const vLongBody = _v.dot(_fwd);
    const vLatBody = _v.dot(_right);
    this.speed = vLongBody;
    this.speedAbs = Math.abs(vLongBody);
    this.yawRate = _w.dot(_up);
    this.distance += _v.length() * dt;
    _imp.copy(_v).sub(this.prevVel).divideScalar(dt);
    this.longG = THREE.MathUtils.lerp(this.longG, _imp.dot(_fwd) / 9.81, 0.08);
    this.lateralG = THREE.MathUtils.lerp(this.lateralG, _imp.dot(_right) / 9.81, 0.08);
    this.prevVel.copy(_v);

    // ---------- pedais (resposta progressiva) ----------
    const pt = this.pt;
    let wantThrottle = cmd.throttle, wantBrake = cmd.brake;
    if (!pt.manual && pt.gear === -1) { wantThrottle = cmd.brake; wantBrake = cmd.throttle; }
    const rT = cmd.steerAnalog ? 30 : 7 * T.throttleResponse;
    const rB = cmd.steerAnalog ? 30 : 9 * T.brakeResponse;
    this.throttle = approach(this.throttle, wantThrottle, (wantThrottle > this.throttle ? rT : rT * 1.6) * dt);
    this.brake = approach(this.brake, wantBrake, (wantBrake > this.brake ? rB : rB * 1.5) * dt);
    this.handbrake = cmd.handbrake;

    // ---------- direção progressiva ----------
    const v = this.speedAbs;
    const rate = M.steerRateMul;
    if (cmd.steerAnalog) {
      this.steer = approach(this.steer, cmd.steerTarget, 6 * dt);
    } else if (cmd.steerTarget !== 0) {
      const tgt = cmd.steerTarget;
      if (Math.sign(this.steer) !== Math.sign(tgt) && Math.abs(this.steer) > 0.01) {
        this.steer = approach(this.steer, 0, (T.steerReturn + T.steerRiseLow) * rate * dt);
      } else {
        if (Math.abs(this.steer) < T.steerInitial) this.steer = tgt * T.steerInitial;
        const rise = THREE.MathUtils.lerp(T.steerRiseLow, T.steerRiseHigh, THREE.MathUtils.clamp(v / 33, 0, 1)) * rate;
        this.steer = approach(this.steer, tgt, rise * dt);
      }
    } else {
      this.steer = approach(this.steer, 0, T.steerReturn * (1 + v / 40) * dt);
    }
    // limite de esterço cai com a velocidade (≈25° a 30 km/h, ≈17° a 60 km/h, ≈12° a 100 km/h)
    const maxLock = THREE.MathUtils.degToRad(T.highSpeedLockDeg + (T.maxLockDeg - T.highSpeedLockDeg) / (1 + (v / 13) ** 2));
    let delta = this.steer * maxLock * T.steerSensitivity;
    const front = this.wheels[0];
    _r.copy(front.local).applyQuaternion(_q);
    _vp.copy(_w).cross(_r).add(_v);
    const betaF = Math.atan2(_vp.dot(_right), Math.max(Math.abs(_vp.dot(_fwd)), 1));
    const peak = THREE.MathUtils.degToRad(s.tire.peakSlipDeg);
    const assist = Math.min(1, T.steerAssist * M.assistMul);
    if (assist > 0 && v > 4) {
      // assistência de direção: mantém o pneu dianteiro perto do ângulo de deriva de máxima aderência
      // (vira o máximo possível sem escorregar; no modo Race sobra margem para derrapar)
      const lim = peak * 1.05;
      const k = Math.min(1, assist * 1.7) * THREE.MathUtils.clamp((v - 4) / 6, 0, 1);
      delta = THREE.MathUtils.lerp(delta, THREE.MathUtils.clamp(delta, -lim - betaF, lim - betaF), k);
    }
    const betaBody = Math.atan2(vLatBody, Math.max(Math.abs(vLongBody), 1));
    this.beta = Math.hypot(vLongBody, vLatBody) > 2 ? Math.atan2(vLatBody, Math.abs(vLongBody)) : 0;
    if (T.countersteer > 0 && v > 5 && vLongBody > 0 && !cmd.handbrake && Math.abs(betaBody) > 0.09) {
      const k = T.countersteer * M.assistMul * THREE.MathUtils.clamp((Math.abs(betaBody) - 0.09) * 4, 0, 1);
      delta = THREE.MathUtils.lerp(delta, THREE.MathUtils.clamp(-betaF, -maxLock, maxLock), Math.min(1, k) * 0.6);
    }
    this.steerAngle = delta;
    const L = front.local.z - this.wheels[2].local.z;
    const tw = front.local.x - this.wheels[1].local.x;
    if (Math.abs(delta) > 1e-4) {
      const R = L / Math.tan(Math.abs(delta));
      const inner = Math.atan(L / (R - tw / 2)), outer = Math.atan(L / (R + tw / 2));
      this.wheels[0].steer = Math.sign(delta) * (delta > 0 ? inner : outer);
      this.wheels[1].steer = Math.sign(delta) * (delta > 0 ? outer : inner);
    } else this.wheels[0].steer = this.wheels[1].steer = 0;
    this.wheels[2].steer = this.wheels[3].steer = 0;
    // convergência (toe): roda esquerda aponta para a direita (−) e vice-versa quando positiva
    for (const wh of this.wheels) if (wh.toe) wh.steer += wh.left ? -wh.toe : wh.toe;

    // ---------- ESC (frenagem seletiva) ----------
    const escK = Math.min(1, T.esc * M.escMul);
    const escBrake = [0, 0, 0, 0];
    this.escActive = 0;
    let throttleCut = 0;
    if (escK > 0 && !cmd.handbrake && v > 7 && pt.gear >= 1) {
      let rRef = (vLongBody * Math.tan(delta)) / L;
      const rMax = (s.tire.mu * 9.81) / Math.max(v, 1);
      rRef = THREE.MathUtils.clamp(rRef, -rMax, rMax);
      const err = this.yawRate - rRef;
      if (Math.sign(err) === Math.sign(this.yawRate) && Math.abs(err) > 0.1) {
        const f = escK * THREE.MathUtils.clamp((Math.abs(err) - 0.1) * 9000, 0, 4500);
        escBrake[this.yawRate > 0 ? 1 : 0] = f;
        throttleCut = escK * THREE.MathUtils.clamp((Math.abs(err) - 0.1) * 3, 0, 0.7);
        this.escActive = THREE.MathUtils.clamp(f / 3000, 0, 1);
      }
    }

    // ---------- câmbio e motor ----------
    let drivenOmega = 0;
    for (const wh of this.wheels) drivenOmega += wh.omega * wh.driveShare;
    const wheelRpm = Math.abs(drivenOmega) * (60 / (2 * Math.PI));
    pt.autoGear(dt, this.throttle, this.brake, vLongBody, wheelRpm, M);
    const kPeak = s.tire.peakSlipRatio;
    const tcsK = Math.min(1, T.tcs * M.tcsMul);
    let maxSpin = 0;
    const dirSign = Math.sign(pt.ratio()) || 1;
    for (const wh of this.wheels) if (wh.driveShare > 0) maxSpin = Math.max(maxSpin, wh.slipRatio * dirSign);
    if (tcsK > 0 && maxSpin > kPeak * (1.25 + (1 - tcsK) * 1.5)) pt.tcsCut = Math.min(0.9, pt.tcsCut + 6 * tcsK * dt);
    else pt.tcsCut = Math.max(0, pt.tcsCut - 3 * dt);
    this.tcsActive = pt.tcsCut;
    const driveTorque = pt.step(dt, this.throttle * (1 - throttleCut), drivenOmega, M, T.throttleResponse);

    // ---------- suspensão ----------
    const sus = s.suspension;
    const springMul = T.springMul * M.springMul;
    const dampMul = T.damperMul * M.damperMul;
    let bump = 0;
    for (const wh of this.wheels) {
      _mount.copy(wh.local).applyQuaternion(_q).add(this.pos);
      const maxLen = wh.rest + this.radius;
      const hit = this.physics.ray(_mount.x, _mount.y, _mount.z, -_up.x, -_up.y, -_up.z, maxLen + 0.05, this.body);
      wh.prevCompression = wh.compression;
      if (hit && hit.distance <= maxLen) {
        wh.contact.copy(_up).multiplyScalar(-hit.distance).add(_mount);
        const src = this.physics.surfaceOf.get(hit.colliderHandle) ?? 'map';
        wh.surface = SURFACES[src === 'map' ? this.surfaceAt(wh.contact.x, wh.contact.z) : src];
        const bn = bumpNoise(wh.contact.x, wh.contact.z, wh.surface.bumpFreq) * wh.surface.bump;
        wh.compression = THREE.MathUtils.clamp(maxLen - hit.distance + bn, 0, wh.rest);
        wh.grounded = true;
        wh.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      } else {
        wh.compression = 0;
        wh.grounded = false;
      }
      const k = (wh.front ? sus.springF : sus.springR) * springMul;
      wh.compVel = (wh.compression - wh.prevCompression) / dt;
      const c = (wh.compVel > 0 ? (wh.front ? sus.bumpF : sus.bumpR) : (wh.front ? sus.reboundF : sus.reboundR)) * dampMul;
      let f = k * wh.compression + c * wh.compVel;
      const stop = wh.rest * 0.85;
      if (wh.compression > stop) f += 220000 * (wh.compression - stop);
      wh.load = wh.grounded ? Math.max(0, f) : 0;
      if (wh.grounded) bump = Math.max(bump, Math.abs(wh.compVel));
    }
    this.bump = bump;
    for (const [l, r, kArb] of [[0, 1, sus.arbF], [2, 3, sus.arbR]] as const) {
      const wl = this.wheels[l], wr = this.wheels[r];
      if (!wl.grounded || !wr.grounded) continue;
      const f = (wl.compression - wr.compression) * kArb;
      wl.load = Math.max(0, wl.load + f);
      wr.load = Math.max(0, wr.load - f);
    }

    // ---------- rodas, freios (ABS) e pneus ----------
    const mEff = s.mass / 4;
    const fz0 = (s.mass * 9.81) / 4;
    const brakeT = s.brakes.maxForce * this.brake * this.radius;
    const absOn = T.abs > 0.5;
    let spinAcc = 0, spinN = 0, fxSum = 0, absAny = 0;
    const r = this.radius;
    // diferencial autoblocante: transfere torque da roda que gira mais para a que gira menos (por eixo)
    const lsdT = [0, 0, 0, 0];
    const lsd = s.transmission.lsd ?? 0;
    if (lsd > 0) {
      for (const [l, rr] of [[0, 1], [2, 3]] as const) {
        const wl = this.wheels[l], wr = this.wheels[rr];
        if (wl.driveShare <= 0) continue;
        const axleT = Math.abs(driveTorque) * (wl.driveShare + wr.driveShare);
        const cap = (60 + axleT * 0.9) * lsd;
        const t = THREE.MathUtils.clamp((wl.omega - wr.omega) * 900 * lsd, -cap, cap);
        lsdT[l] -= t; lsdT[rr] += t;
      }
    }
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      _mount.copy(wh.local).applyQuaternion(_q).add(this.pos);
      if (wh.load > 0) {
        _imp.copy(_up).multiplyScalar(wh.load * dt);
        this.body.applyImpulseAtPoint(_imp, _mount, true);
      }
      const I = s.wheelInertia + pt.reflectedInertia * wh.driveShare;
      const Td = driveTorque * wh.driveShare + lsdT[i];
      const locked = cmd.handbrake && !wh.front;
      let Tb = (brakeT * (wh.front ? s.brakes.frontBias : 1 - s.brakes.frontBias)) / 2 * (absOn ? wh.absFactor : 1) + escBrake[i] * r;
      if (locked) Tb += s.brakes.handbrake * r * 4;
      if (!wh.grounded) {
        let om = wh.omega + ((Td - Math.sign(wh.omega) * Tb) / I) * dt;
        if (Tb > 0 && Math.sign(om) !== Math.sign(wh.omega)) om = 0;
        wh.omega = om * 0.999;
        wh.skid = 0; wh.slipLat = 0; wh.slipRatio = 0; wh.fx = wh.fy = 0;
        wh.slideV = 0; wh.sN = 0; wh.locked = false; wh.wheelSpeed = wh.omega * r;
        wh.spin += wh.omega * dt;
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
      // leve viés de aderência no eixo traseiro: carro de rua estável (sai de frente antes de rodar)
      const mu = s.tire.mu * surf.grip * T.gripMul * (wh.front ? 1 : 1.07);
      // cambagem negativa moderada ajuda a aderência lateral; em excesso, piora; reduz um pouco a longitudinal
      const cam = Math.abs(THREE.MathUtils.radToDeg(wh.camber));
      const kyC = (s.tire.ky ?? 1) * (1 + 0.025 * Math.min(cam, 3) - 0.05 * Math.max(0, cam - 3));
      const kxC = (s.tire.kx ?? 1) * (1 - 0.012 * cam);
      const slideG = Math.min(0.98, surf.slideGrip * (s.tire.slide ?? 1));
      const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), s.tire.lowSpeedRef));
      const vden = Math.max(Math.abs(vLong), 1.5);

      // integração implícita da rotação (rigidez secante do pneu): estável em qualquer passo
      const k0 = (wh.omega * r - vLong) / vden;
      tireForce(wh.load, mu, fz0, s.tire.loadSensitivity, k0, alpha, kPeak, peak, slideG, _tire);
      const cLin = (2 * _tire.fmax * kxC) / kPeak;
      const C = Math.abs(k0) > 1e-3 ? THREE.MathUtils.clamp((_tire.fx * kxC) / k0, cLin * 0.02, cLin) : cLin;
      const numer = (I * wh.omega) / dt + Td + (r * C * vLong) / vden;
      const denom = I / dt + (r * r * C) / vden;
      let om = numer / denom;
      if (Tb > 0) {
        const sgn = Math.abs(om) > 1e-3 ? Math.sign(om) : Math.sign(vLong) || 1;
        const ob = (numer - sgn * Tb) / denom;
        om = Math.sign(ob) !== sgn ? 0 : ob;
      }
      wh.omega = om;
      const kappa = (om * r - vLong) / vden;
      tireForce(wh.load, mu, fz0, s.tire.loadSensitivity, kappa, alpha, kPeak, peak, slideG, _tire);
      let Fx = _tire.fx * kxC;
      const Fy = _tire.fy * kyC;
      if (om === 0 && Math.abs(vLong) < 0.6) Fx = THREE.MathUtils.clamp((-vLong * mEff) / dt, -_tire.fmax, _tire.fmax);
      Fx += -surf.rolling * wh.load * Math.tanh(vLong * 2);
      if (absOn && this.brake > 0.05 && !locked && Math.abs(vLong) > 2.5) {
        if (kappa * Math.sign(vLong) < -kPeak * 1.15) { wh.absFactor = Math.max(0.2, wh.absFactor - 9 * dt); absAny = 1; }
        else wh.absFactor = Math.min(1, wh.absFactor + 4 * dt);
      } else wh.absFactor = Math.min(1, wh.absFactor + 6 * dt);

      wh.fx = Fx; wh.fy = Fy;
      wh.slipLat = alpha;
      wh.slipRatio = kappa;
      wh.vLong = vLong; wh.vLat = vLat;
      wh.wheelSpeed = om * r;
      wh.slideV = Math.hypot(om * r - vLong, vLat);
      wh.sN = _tire.s;
      wh.locked = om === 0 && Math.abs(vLong) > 0.8;
      wh.skid = THREE.MathUtils.clamp((_tire.s - 0.9) * 0.9, 0, 1) * THREE.MathUtils.clamp(Math.hypot(vLong, vLat) / 3, 0, 1);
      if (wh.driveShare > 0) { spinAcc += Math.max(0, kappa * Math.sign(vLong || 1)); spinN++; }
      fxSum += Fx;
      const rc = wh.front ? sus.rollCenterF : sus.rollCenterR;
      _app.copy(_up).multiplyScalar(rc).add(wh.contact);
      _imp.copy(_gf).multiplyScalar(Fx * dt).addScaledVector(_gr, Fy * dt);
      this.body.applyImpulseAtPoint(_imp, _app, true);
      wh.spin += wh.omega * dt;
    }
    this.wheelForce = fxSum;
    this.absActive = absAny;
    this.wheelspin = THREE.MathUtils.lerp(this.wheelspin, spinN ? spinAcc / spinN : 0, 0.2);
    let newOmega = 0;
    for (const wh of this.wheels) newOmega += wh.omega * wh.driveShare;
    pt.sync(newOmega);

    // ---------- aerodinâmica ----------
    const sp2 = _v.lengthSq();
    if (sp2 > 0.01) {
      _imp.copy(_v).normalize().multiplyScalar(-0.5 * 1.2 * s.aero.cdA * sp2 * dt);
      this.body.applyImpulse(_imp, true);
    }
    this.flipped = _up.y < 0.35 ? this.flipped + dt : 0;
  }

  /** Remove o corpo físico (troca de veículo na garagem). */
  dispose() {
    if (this.body) { this.physics.world.removeRigidBody(this.body); this.colliderHandles.clear(); }
  }

  renderTransform(alpha: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    outPos.lerpVectors(this.prevPos, this.pos, alpha);
    outQuat.slerpQuaternions(this.prevQuat, this.quat, alpha);
  }

  get grounded() { return this.wheels.some((w) => w.grounded); }
  get allGrounded() { return this.wheels.every((w) => w.grounded); }
  get kmh() { return this.speed * 3.6; }
  get skidAmount() { return Math.max(...this.wheels.map((w) => w.skid)); }
}
