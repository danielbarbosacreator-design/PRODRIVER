import * as THREE from 'three';
import { EDGES, LANE_W, NODES, ROUNDABOUT, type RoadEdge } from '../world/layout';
import { nodeClearance } from '../world/ground';

/**
 * Rede de navegação por faixas — compartilhada pelo trânsito (NPCs) e pelo GPS (Fase 2).
 * Peça = trecho de faixa (lane) ou conexão dentro de um cruzamento (connector).
 */
export interface Piece {
  id: number;
  kind: 'lane' | 'connector';
  points: THREE.Vector3[];
  cum: number[]; // comprimento acumulado
  length: number;
  speed: number; // m/s
  next: number[];
  node: number; // lane: nó no FIM; connector: nó que atravessa
  edge?: RoadEdge;
  laneIndex?: number;
  horizontal?: boolean; // direção predominante (para semáforos)
  turn?: 'reta' | 'direita' | 'esquerda' | 'retorno';
}

export class RoadGraph {
  pieces: Piece[] = [];

  constructor() {
    const laneByEnd = new Map<number, Piece[]>(); // nó -> faixas que chegam
    const laneByStart = new Map<number, Piece[]>(); // nó -> faixas que saem
    for (const e of EDGES) {
      for (const dir of [1, -1]) {
        const A = NODES[dir === 1 ? e.a : e.b], B = NODES[dir === 1 ? e.b : e.a];
        const len = Math.hypot(B.x - A.x, B.z - A.z);
        const dx = (B.x - A.x) / len, dz = (B.z - A.z) / len;
        const rx = -dz, rz = dx;
        const s0 = nodeClearance(A, e) + (A.deadEnd ? 6 : 6);
        const s1 = len - nodeClearance(B, e) - (B.deadEnd ? 6 : 6);
        for (let k = 0; k < e.lanes; k++) {
          const off = (k + 0.5) * LANE_W;
          const p0 = new THREE.Vector3(A.x + dx * s0 + rx * off, 0, A.z + dz * s0 + rz * off);
          const p1 = new THREE.Vector3(A.x + dx * s1 + rx * off, 0, A.z + dz * s1 + rz * off);
          const piece = this.add('lane', [p0, p1], e.speed / 3.6, B.id);
          piece.edge = e;
          piece.laneIndex = k;
          piece.horizontal = Math.abs(dz) < 0.5;
          (laneByEnd.get(B.id) ?? laneByEnd.set(B.id, []).get(B.id)!).push(piece);
          (laneByStart.get(A.id) ?? laneByStart.set(A.id, []).get(A.id)!).push(piece);
        }
      }
    }
    // conexões nos cruzamentos
    for (const n of NODES) {
      const ins = laneByEnd.get(n.id) ?? [];
      const outs = laneByStart.get(n.id) ?? [];
      for (const pin of ins) {
        const din = dirOf(pin);
        const right = new THREE.Vector3(-din.z, 0, din.x);
        const nl = pin.edge!.lanes;
        for (const pout of outs) {
          const dout = dirOf(pout);
          const sameEdge = pout.edge === pin.edge;
          let turn: Piece['turn'];
          if (sameEdge) turn = 'retorno';
          else if (din.dot(dout) > 0.7) turn = 'reta';
          else turn = dout.dot(right) > 0 ? 'direita' : 'esquerda';
          if (turn === 'retorno' && !n.deadEnd) continue;
          if (n.deadEnd && turn !== 'retorno') continue;
          const nOut = pout.edge!.lanes;
          if (!n.roundabout && nl > 1 && !n.deadEnd) {
            if (turn === 'direita' && pin.laneIndex !== nl - 1) continue;
            if (turn === 'esquerda' && pin.laneIndex !== 0) continue;
          }
          if (turn === 'reta' && nOut > 1 && pout.laneIndex !== Math.min(pin.laneIndex!, nOut - 1)) continue;
          if (turn === 'direita' && pout.laneIndex !== nOut - 1) continue;
          if (turn === 'esquerda' && pout.laneIndex !== 0) continue;
          if (turn === 'retorno' && pout.laneIndex !== pin.laneIndex) continue;
          const a = pin.points[1], b = pout.points[0];
          const pts = n.roundabout ? ringPath(a, b) : bezier(a, din, b, dout);
          const c = this.add('connector', pts, n.roundabout ? 7 : turn === 'reta' ? Math.min(pin.speed, pout.speed) : 6, n.id);
          c.turn = turn;
          c.horizontal = pin.horizontal;
          c.next = [pout.id];
          pin.next.push(c.id);
        }
      }
    }
  }

  private add(kind: Piece['kind'], points: THREE.Vector3[], speed: number, node: number): Piece {
    const cum = [0];
    for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + points[i].distanceTo(points[i - 1]));
    const p: Piece = { id: this.pieces.length, kind, points, cum, length: cum[cum.length - 1], speed, next: [], node };
    this.pieces.push(p);
    return p;
  }

  /** Posição e direção em s (m) ao longo da peça. */
  sample(p: Piece, s: number, outPos: THREE.Vector3, outDir: THREE.Vector3) {
    s = Math.max(0, Math.min(p.length, s));
    let i = 1;
    while (i < p.cum.length - 1 && p.cum[i] < s) i++;
    const a = p.points[i - 1], b = p.points[i];
    const seg = p.cum[i] - p.cum[i - 1] || 1;
    const t = (s - p.cum[i - 1]) / seg;
    outPos.lerpVectors(a, b, t);
    outDir.subVectors(b, a).normalize();
  }

  /** Ponto de faixa mais próximo (para reposicionar o jogador e para o GPS). */
  nearest(x: number, z: number, lanesOnly = true) {
    let best: { piece: Piece; s: number; d: number } | null = null;
    const p = new THREE.Vector3(x, 0, z);
    const ab = new THREE.Vector3(), ap = new THREE.Vector3();
    for (const pc of this.pieces) {
      if (lanesOnly && pc.kind !== 'lane') continue;
      for (let i = 1; i < pc.points.length; i++) {
        const a = pc.points[i - 1], b = pc.points[i];
        ab.subVectors(b, a);
        ap.subVectors(p, a);
        const t = Math.max(0, Math.min(1, ap.dot(ab) / ab.lengthSq()));
        const d = ap.addScaledVector(ab, -t).length();
        if (!best || d < best.d) best = { piece: pc, s: pc.cum[i - 1] + t * ab.length(), d };
      }
    }
    return best;
  }

  /** A* sobre as peças (custo = comprimento / velocidade). Base do GPS. */
  route(fromPiece: number, toPiece: number): number[] | null {
    const target = this.pieces[toPiece];
    const tp = target.points[0];
    const h = (id: number) => this.pieces[id].points[this.pieces[id].points.length - 1].distanceTo(tp) / 22;
    const open = new Set([fromPiece]);
    const g = new Map<number, number>([[fromPiece, 0]]);
    const f = new Map<number, number>([[fromPiece, h(fromPiece)]]);
    const came = new Map<number, number>();
    while (open.size) {
      let cur = -1, best = Infinity;
      for (const id of open) { const v = f.get(id)!; if (v < best) { best = v; cur = id; } }
      if (cur === toPiece) {
        const path = [cur];
        while (came.has(cur)) { cur = came.get(cur)!; path.unshift(cur); }
        return path;
      }
      open.delete(cur);
      for (const nx of this.pieces[cur].next) {
        const cost = g.get(cur)! + this.pieces[nx].length / this.pieces[nx].speed;
        if (cost < (g.get(nx) ?? Infinity)) {
          came.set(nx, cur);
          g.set(nx, cost);
          f.set(nx, cost + h(nx));
          open.add(nx);
        }
      }
    }
    return null;
  }
}

function dirOf(p: Piece) {
  return new THREE.Vector3().subVectors(p.points[p.points.length - 1], p.points[0]).normalize();
}

function bezier(a: THREE.Vector3, da: THREE.Vector3, b: THREE.Vector3, db: THREE.Vector3) {
  const d = a.distanceTo(b);
  if (da.dot(db) < -0.9) {
    // retorno (fim da rodovia): semicírculo
    const pts: THREE.Vector3[] = [];
    const c = a.clone().add(b).multiplyScalar(0.5);
    const r = d / 2;
    const ux = a.clone().sub(c).normalize();
    for (let i = 0; i <= 12; i++) {
      const t = (i / 12) * Math.PI;
      pts.push(c.clone().addScaledVector(ux, Math.cos(t) * r).addScaledVector(da, Math.sin(t) * r * 0.9));
    }
    return pts;
  }
  const c1 = a.clone().addScaledVector(da, d * 0.45);
  const c2 = b.clone().addScaledVector(db, -d * 0.45);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10, u = 1 - t;
    pts.push(new THREE.Vector3(
      u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x, 0,
      u * u * u * a.z + 3 * u * u * t * c1.z + 3 * u * t * t * c2.z + t * t * t * b.z,
    ));
  }
  return pts;
}

/** Trajeto anti-horário (no mapa) ao redor da rotatória — mão de direção brasileira. */
function ringPath(a: THREE.Vector3, b: THREE.Vector3) {
  const cx = ROUNDABOUT.x, cz = ROUNDABOUT.z, R = ROUNDABOUT.ringRadius;
  const ang = (p: THREE.Vector3) => Math.atan2(-(p.z - cz), p.x - cx);
  let a0 = ang(a) + 0.35;
  let a1 = ang(b) - 0.35;
  while (a1 <= a0 + 0.2) a1 += Math.PI * 2;
  const pts = [a.clone()];
  for (let t = a0; t <= a1; t += 0.22) pts.push(new THREE.Vector3(cx + Math.cos(t) * R, 0, cz - Math.sin(t) * R));
  pts.push(new THREE.Vector3(cx + Math.cos(a1) * R, 0, cz - Math.sin(a1) * R), b.clone());
  return pts;
}
