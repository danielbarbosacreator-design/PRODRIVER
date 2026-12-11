import * as THREE from 'three';
import type { CameraMode } from '../core/config';
import { QUERY_STATIC_ONLY, type Physics } from '../physics/physics';

export interface CamTarget {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  velocity: THREE.Vector3;
  speed: number; // m/s longitudinal
  longG: number;
  lateralG: number;
  yawRate: number;
  reversing: boolean;
  bump?: number; // velocidade de compressão da suspensão (m/s)
}

const _f = new THREE.Vector3();
const _v = new THREE.Vector3();
const _des = new THREE.Vector3();
const _look = new THREE.Vector3();
const _dir = new THREE.Vector3();

/** Câmera de perseguição amortecida com FOV dinâmico, inércia, tremor de impacto e anticolisão. */
export class ChaseCamera {
  camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'perto';
  motion = 0.8;
  private heading = 0;
  private pos = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private pull = 0;
  private shake = 0;
  private roll = 0;
  private t = 0;
  private initialized = false;

  constructor(aspect: number, far: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.1, far);
  }

  static readonly MODES: CameraMode[] = ['perto', 'longe', 'capo'];
  static label(m: CameraMode) {
    return { perto: 'Terceira pessoa (perto)', longe: 'Terceira pessoa (longe)', capo: 'Capô', interna: 'Primeira pessoa' }[m];
  }

  impact(force: number) {
    this.shake = Math.min(1, this.shake + force / 40000);
  }

  snap() { this.initialized = false; }

  update(dt: number, t: CamTarget, physics: Physics, exclude?: unknown) {
    this.t += dt;
    const m = this.motion;
    _f.set(0, 0, 1).applyQuaternion(t.quat);
    const carYaw = Math.atan2(_f.x, _f.z);
    const kmh = Math.abs(t.speed) * 3.6;

    if (this.mode === 'capo') {
      _des.set(0, 0.62, 0.35).applyQuaternion(t.quat).add(t.pos);
      _look.set(0, 0.5, 25).applyQuaternion(t.quat).add(t.pos);
      this.camera.position.copy(_des);
      this.camera.up.set(0, 1, 0).applyQuaternion(t.quat).lerp(new THREE.Vector3(0, 1, 0), 0.6);
      this.camera.lookAt(_look);
      this.setFov(70 + Math.min(14, kmh * 0.07) * m, dt);
      this.applyShake(dt, kmh);
      this.initialized = false;
      return;
    }
    this.camera.up.set(0, 1, 0);
    const far = this.mode === 'longe';
    const baseDist = far ? 8.8 : 5.6;
    const baseH = far ? 3.1 : 1.95;

    // direção: segue o carro, com leve alinhamento à velocidade em derrapagens
    let targetYaw = carYaw;
    _v.copy(t.velocity).setY(0);
    if (_v.length() > 4 && !t.reversing) {
      const velYaw = Math.atan2(_v.x, _v.z);
      targetYaw = lerpAngle(carYaw, velYaw, 0.35);
    }
    if (!this.initialized) this.heading = targetYaw;
    const yawRate = 3.2 + Math.min(Math.abs(t.speed), 30) * 0.06;
    this.heading = lerpAngle(this.heading, targetYaw, 1 - Math.exp(-yawRate * dt));

    // recuo na aceleração, aproximação na frenagem
    this.pull = THREE.MathUtils.lerp(this.pull, THREE.MathUtils.clamp(t.longG, -1, 0.6), 1 - Math.exp(-4 * dt));
    const dist = baseDist + Math.min(kmh, 180) * 0.012 + this.pull * 1.6 * m;
    const h = baseH + Math.min(kmh, 180) * 0.003;
    _dir.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    _des.copy(t.pos).addScaledVector(_dir, -dist);
    _des.y = t.pos.y + h;
    // deslocamento lateral em curvas
    _des.addScaledVector(new THREE.Vector3(_dir.z, 0, -_dir.x), THREE.MathUtils.clamp(t.yawRate * 0.35, -0.8, 0.8) * m);
    _look.copy(t.pos).addScaledVector(_dir, 2.2 + Math.min(kmh, 150) * 0.012);
    _look.y = t.pos.y + 1.0;

    // anticolisão (apenas cenário estático)
    const toCam = _des.clone().sub(_look);
    const len = toCam.length();
    toCam.divideScalar(len);
    const hit = physics.ray(_look.x, _look.y, _look.z, toCam.x, toCam.y, toCam.z, len, exclude as never, QUERY_STATIC_ONLY);
    if (hit) _des.copy(_look).addScaledVector(toCam, Math.max(1.2, hit.distance - 0.35));

    if (!this.initialized) {
      this.pos.copy(_des);
      this.lookAt.copy(_look);
      this.vel.set(0, 0, 0);
      this.initialized = true;
    }
    // mola criticamente amortecida
    const w = 9;
    const acc = _des.clone().sub(this.pos).multiplyScalar(w * w).addScaledVector(this.vel, -2 * w);
    this.vel.addScaledVector(acc, dt);
    this.pos.addScaledVector(this.vel, dt);
    if (hit) this.pos.lerp(_des, 0.5);
    this.lookAt.lerp(_look, 1 - Math.exp(-14 * dt));
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.lookAt);
    // inclinação sutil nas curvas (acompanha a aceleração lateral)
    this.roll = THREE.MathUtils.lerp(this.roll, THREE.MathUtils.clamp(-t.lateralG * 0.025, -0.035, 0.035) * m, 1 - Math.exp(-3 * dt));
    this.camera.rotateZ(this.roll);
    // vibração vinda da suspensão (lombadas, meio-fio)
    if (t.bump && t.bump > 0.8) this.shake = Math.min(1, this.shake + (t.bump - 0.8) * 0.05);
    this.setFov(58 + Math.min(24, kmh * 0.12) * m, dt);
    this.applyShake(dt, kmh);
  }

  private setFov(target: number, dt: number) {
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, target, 1 - Math.exp(-3 * dt));
    this.camera.updateProjectionMatrix();
  }

  private applyShake(dt: number, kmh: number) {
    const m = this.motion;
    const speedVib = Math.max(0, kmh - 90) * 0.00012 * m;
    const s = this.shake * 0.25 * m + speedVib;
    if (s > 1e-4) {
      const t = this.t;
      this.camera.position.x += Math.sin(t * 47.3) * s;
      this.camera.position.y += Math.sin(t * 59.1 + 1.3) * s;
      this.camera.rotation.z += Math.sin(t * 37.7 + 2.1) * s * 0.3;
    }
    this.shake *= Math.exp(-5 * dt);
  }
}

function lerpAngle(a: number, b: number, t: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
