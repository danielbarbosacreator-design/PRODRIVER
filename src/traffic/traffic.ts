import * as THREE from 'three';
import { RAPIER, GROUP_VEHICLE, type Physics } from '../physics/physics';
import type { Assets } from '../assets/assets';
import { buildCarRig, type CarRig } from '../vehicle/carVisual';
import { RoadGraph, type Piece } from './roadGraph';
import { NODES, BLOCKS, SIDEWALK, CURB, LANE_W, EDGES, HIGHWAY } from '../world/layout';
import type { SignalHead } from '../world/city';
import type { SignAtlas } from '../world/signs';
import { rng } from '../world/city';

const CIVIL = ['sedan', 'sedan-sports', 'hatchback-sports', 'suv', 'suv-luxury', 'taxi', 'van', 'delivery', 'truck'];
const PAINT = ['#d9dde2', '#2b2d31', '#8b1e1e', '#1f3b70', '#c9c9c9', '#f2f2f2', '#5a5f66', '#7a1f2b', '#2e5e4e'];

interface Npc {
  rig: CarRig;
  body: RAPIER.RigidBody;
  piece: Piece;
  next: Piece | null;
  s: number;
  v: number;
  v0: number; // velocidade desejada (fator do motorista)
  len: number;
  reserved: number | null;
  stuck: number;
  spin: number;
  prevPos: THREE.Vector3; pos: THREE.Vector3;
  prevYaw: number; yaw: number;
  braking: boolean;
}

interface Parked { rig: CarRig; body: RAPIER.RigidBody; offY: number }

/** Ciclo semafórico simples: eixo horizontal (X) e vertical (Z) alternados. */
export class Signals {
  t = 0;
  readonly cycle = [14, 3, 1.5, 14, 3, 1.5];
  constructor(private heads: SignalHead[], private lamps: THREE.InstancedMesh | null) {}
  step(dt: number) { this.t = (this.t + dt) % this.cycle.reduce((a, b) => a + b, 0); }
  state(horizontal: boolean): 'verde' | 'amarelo' | 'vermelho' {
    let t = this.t;
    const phases: ['verde' | 'amarelo' | 'vermelho', 'verde' | 'amarelo' | 'vermelho'][] = [['verde', 'vermelho'], ['amarelo', 'vermelho'], ['vermelho', 'vermelho'], ['vermelho', 'verde'], ['vermelho', 'amarelo'], ['vermelho', 'vermelho']];
    for (let i = 0; i < this.cycle.length; i++) {
      if (t < this.cycle[i]) return phases[i][horizontal ? 0 : 1];
      t -= this.cycle[i];
    }
    return 'vermelho';
  }
  private colors = { on: [new THREE.Color(4, 0.15, 0.1), new THREE.Color(4, 2.4, 0), new THREE.Color(0.1, 4, 1)], off: [new THREE.Color(0.18, 0.02, 0.02), new THREE.Color(0.18, 0.12, 0.02), new THREE.Color(0.02, 0.14, 0.04)] };
  updateLamps() {
    if (!this.lamps) return;
    for (const h of this.heads) {
      const st = this.state(h.horizontal);
      const on = st === 'vermelho' ? 0 : st === 'amarelo' ? 1 : 2;
      for (let slot = 0; slot < 3; slot++) for (let k = 0; k < 2; k++) this.lamps.setColorAt(h.lampBase + slot * 2 + k, slot === on ? this.colors.on[slot] : this.colors.off[slot]);
    }
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }
}

export class Traffic {
  npcs: Npc[] = [];
  parked: Parked[] = [];
  private occupancy = new Map<number, Npc>();
  private rand = rng(777);
  private tmpP = new THREE.Vector3();
  private tmpD = new THREE.Vector3();
  group = new THREE.Group();

  constructor(private physics: Physics, readonly graph: RoadGraph, readonly signals: Signals) {
    this.group.name = 'traffic';
  }

  async spawn(assets: Assets, atlas: SignAtlas, count: number, parkedCount: number, player: () => THREE.Vector3) {
    const lanes = this.graph.pieces.filter((p) => p.kind === 'lane' && p.length > 20);
    const used = new Set<number>();
    for (let i = 0; i < count; i++) {
      let piece = lanes[Math.floor(this.rand() * lanes.length)];
      for (let k = 0; k < 20 && (used.has(piece.id) || piece.points[0].distanceTo(player()) < 40); k++) piece = lanes[Math.floor(this.rand() * lanes.length)];
      used.add(piece.id);
      const rig = await this.makeRig(assets, atlas, false);
      const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
      this.physics.world.createCollider(
        RAPIER.ColliderDesc.cuboid(rig.width / 2 - 0.05, rig.height / 2 - 0.1, rig.length / 2 - 0.05).setTranslation(0, rig.height / 2, 0).setCollisionGroups(GROUP_VEHICLE),
        body,
      );
      const npc: Npc = { rig, body, piece, next: null, s: this.rand() * piece.length * 0.5, v: 0, v0: 0.85 + this.rand() * 0.2, len: rig.length, reserved: null, stuck: 0, spin: 0, prevPos: new THREE.Vector3(), pos: new THREE.Vector3(), prevYaw: 0, yaw: 0, braking: false };
      npc.next = this.chooseNext(piece);
      this.place(npc);
      npc.prevPos.copy(npc.pos); npc.prevYaw = npc.yaw;
      this.npcs.push(npc);
      this.group.add(rig.root);
    }
    await this.spawnParked(assets, atlas, parkedCount);
  }

  private chooseNext(p: Piece) {
    return p.next.length ? this.graph.pieces[p.next[Math.floor(this.rand() * p.next.length)]] : null;
  }

  private async makeRig(assets: Assets, atlas: SignAtlas, centered: boolean) {
    const model = CIVIL[Math.floor(this.rand() * CIVIL.length)];
    const len = model === 'truck' || model === 'delivery' ? 5.6 : model === 'van' ? 4.9 : model.startsWith('suv') ? 4.5 : 4.3;
    const tint = model === 'taxi' || model === 'delivery' ? undefined : new THREE.Color(PAINT[Math.floor(this.rand() * PAINT.length)]);
    const rig = await buildCarRig(assets, model, len, 0, tint);
    rig.bodyOffsetY = centered ? -rig.height / 2 : 0;
    rig.bodyOffsetZ = 0;
    rig.body.position.y = rig.bodyOffsetY;
    rig.addLightsAndPlates(atlas, plateCode(this.rand));
    rig.staticWheels(0);
    return rig;
  }

  private async spawnParked(assets: Assets, atlas: SignAtlas, n: number) {
    const spots: [number, number, number][] = [];
    // vagas na rua (ruas locais, lado direito), meio de quadra
    for (const e of EDGES) {
      if (e.lanes > 1 || e.name === HIGHWAY.name || e.half > 5) continue;
      const A = NODES[e.a], B = NODES[e.b];
      const len = Math.hypot(B.x - A.x, B.z - A.z);
      if (len < 60) continue;
      const dx = (B.x - A.x) / len, dz = (B.z - A.z) / len;
      for (const side of [1, -1]) {
        const s = len * (0.35 + this.rand() * 0.3);
        const off = side * (LANE_W + 0.65);
        spots.push([A.x + dx * s - dz * off, A.z + dz * s + dx * off, Math.atan2(dx * side, dz * side)]);
      }
    }
    // estacionamentos
    for (const b of BLOCKS) {
      if (b.type !== 'estacionamento' && b.type !== 'mercado' && b.type !== 'concessionaria') continue;
      for (let i = 0; i < 6; i++) {
        const x = b.x0 + SIDEWALK + 5.3 + Math.floor(this.rand() * 18) * 2.6;
        const z = b.type === 'concessionaria' ? b.z0 + SIDEWALK + 8 : b.z0 + SIDEWALK + 8 + Math.floor(this.rand() * 3) * 14;
        spots.push([x, z, b.type === 'concessionaria' ? Math.PI * 0.85 : 0]);
      }
    }
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
    for (const [x, z, yaw] of spots.slice(0, n)) {
      const rig = await this.makeRig(assets, atlas, true);
      const y0 = Math.abs(x) < 165 && Math.abs(z) < 165 && isBlock(x, z) ? CURB : 0;
      const hy = rig.height / 2;
      const body = this.physics.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y0 + hy + 0.02, z).setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }).setLinearDamping(0.6).setAngularDamping(1.5).setCanSleep(true),
      );
      const mass = 1150;
      const vol = (rig.width - 0.1) * (rig.height * 0.8) * (rig.length - 0.1);
      this.physics.world.createCollider(
        RAPIER.ColliderDesc.cuboid((rig.width - 0.1) / 2, (rig.height * 0.8) / 2, (rig.length - 0.1) / 2).setTranslation(0, -rig.height * 0.1, 0).setDensity(mass / vol).setFriction(0.9).setCollisionGroups(GROUP_VEHICLE),
        body,
      );
      body.sleep();
      this.parked.push({ rig, body, offY: -hy });
      this.group.add(rig.root);
    }
  }

  private place(n: Npc) {
    this.graph.sample(n.piece, n.s, this.tmpP, this.tmpD);
    n.pos.set(this.tmpP.x, 0.0, this.tmpP.z);
    n.yaw = Math.atan2(this.tmpD.x, this.tmpD.z);
    n.body.setNextKinematicTranslation({ x: n.pos.x, y: n.pos.y, z: n.pos.z });
    n.body.setNextKinematicRotation({ x: 0, y: Math.sin(n.yaw / 2), z: 0, w: Math.cos(n.yaw / 2) });
  }

  step(dt: number, playerPos: THREE.Vector3, playerVel: THREE.Vector3) {
    this.signals.step(dt);
    for (const n of this.npcs) {
      n.prevPos.copy(n.pos);
      n.prevYaw = n.yaw;
      const fwd = this.tmpD.set(Math.sin(n.yaw), 0, Math.cos(n.yaw)).clone();
      // ---- líder mais próximo (NPCs e jogador) ----
      let gap = 80, vLead = 30;
      const consider = (p: THREE.Vector3, len: number, v: number, isPlayer: boolean) => {
        const rx = p.x - n.pos.x, rz = p.z - n.pos.z;
        const f = rx * fwd.x + rz * fwd.z;
        if (f <= 0 || f > 60) return;
        const lat = Math.abs(-rx * fwd.z + rz * fwd.x);
        if (lat > (isPlayer ? 2.2 : 1.6)) return;
        const g = f - (n.len + len) / 2;
        if (g < gap) { gap = g; vLead = v; }
      };
      for (const o of this.npcs) if (o !== n) consider(o.pos, o.len, o.v, false);
      consider(playerPos, 4.2, Math.max(0, playerVel.dot(fwd)), true);
      // ---- linha de retenção / cruzamento ----
      const remaining = n.piece.length - n.s;
      if (n.piece.kind === 'lane') {
        const node = NODES[n.piece.node];
        let mustStop = false;
        if (node.signal) {
          const st = this.signals.state(!!n.piece.horizontal);
          if (st === 'vermelho') mustStop = true;
          else if (st === 'amarelo') mustStop = remaining > (n.v * n.v) / (2 * 3.5) + 1;
        }
        if (!node.signal && !node.deadEnd) {
          const occ = this.occupancy.get(node.id);
          const playerNear = Math.hypot(playerPos.x - node.x, playerPos.z - node.z) < (node.roundabout ? 16 : 12);
          if ((occ && occ !== n) || playerNear) mustStop = remaining < 25;
        }
        if (mustStop && remaining < gap + 1) { gap = Math.max(0, remaining - 1); vLead = 0; }
      }
      // ---- IDM ----
      const v0 = n.piece.speed * n.v0;
      const aMax = 1.8, bComf = 3.0, s0 = 2.2, T = 1.3;
      const dv = n.v - vLead;
      const sStar = s0 + Math.max(0, n.v * T + (n.v * dv) / (2 * Math.sqrt(aMax * bComf)));
      let acc = aMax * (1 - Math.pow(n.v / Math.max(v0, 0.1), 4) - Math.pow(sStar / Math.max(gap, 0.1), 2));
      // desacelera antes de conexões mais lentas
      if (n.piece.kind === 'lane' && n.next) {
        const nextSpeed = Math.max(n.next.speed * n.v0, 4);
        if (n.v > nextSpeed) acc = Math.min(acc, (nextSpeed * nextSpeed - n.v * n.v) / (2 * Math.max(remaining, 1)));
      }
      acc = THREE.MathUtils.clamp(acc, -8, aMax);
      n.braking = acc < -0.8 || n.v < 0.3;
      n.v = Math.max(0, n.v + acc * dt);
      n.s += n.v * dt;
      n.stuck = n.v < 0.2 ? n.stuck + dt : 0;
      // ---- avanço entre peças ----
      while (n.s > n.piece.length) {
        n.s -= n.piece.length;
        if (n.piece.kind === 'connector' && n.reserved !== null) { this.occupancy.delete(n.reserved); n.reserved = null; }
        const nxt = n.next;
        if (!nxt) { this.respawn(n, playerPos); break; }
        if (nxt.kind === 'connector' && !NODES[nxt.node].signal) { this.occupancy.set(nxt.node, n); n.reserved = nxt.node; }
        n.piece = nxt;
        n.next = this.chooseNext(nxt);
      }
      if (n.stuck > 25 && playerPos.distanceTo(n.pos) > 90) this.respawn(n, playerPos);
      n.spin += (n.v / 0.32) * dt;
      this.place(n);
    }
  }

  private respawn(n: Npc, playerPos: THREE.Vector3) {
    if (n.reserved !== null) { this.occupancy.delete(n.reserved); n.reserved = null; }
    const lanes = this.graph.pieces.filter((p) => p.kind === 'lane' && p.length > 20 && p.points[0].distanceTo(playerPos) > 120);
    n.piece = lanes[Math.floor(this.rand() * lanes.length)] ?? n.piece;
    n.s = 0; n.v = 0; n.stuck = 0;
    n.next = this.chooseNext(n.piece);
    this.place(n);
    n.prevPos.copy(n.pos); n.prevYaw = n.yaw;
  }

  render(alpha: number, headlights: boolean) {
    const q = new THREE.Quaternion();
    for (const n of this.npcs) {
      n.rig.root.position.lerpVectors(n.prevPos, n.pos, alpha);
      let dy = n.yaw - n.prevYaw;
      if (dy > Math.PI) dy -= Math.PI * 2; else if (dy < -Math.PI) dy += Math.PI * 2;
      n.rig.root.quaternion.copy(q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), n.prevYaw + dy * alpha));
      n.rig.staticWheels(n.spin);
      n.rig.setLights(n.braking, headlights, false);
    }
    for (const p of this.parked) {
      if (p.body.isSleeping()) continue;
      const t = p.body.translation(), r = p.body.rotation();
      p.rig.root.position.set(t.x, t.y, t.z);
      p.rig.root.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  syncParked() {
    for (const p of this.parked) {
      const t = p.body.translation(), r = p.body.rotation();
      p.rig.root.position.set(t.x, t.y, t.z);
      p.rig.root.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
}

function isBlock(x: number, z: number) {
  return BLOCKS.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1);
}

export function plateCode(rand: () => number) {
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const r = () => L[Math.floor(rand() * L.length)];
  const d = () => String(Math.floor(rand() * 10));
  return `${r()}${r()}${r()}${d()}${r()}${d()}${d()}`;
}
