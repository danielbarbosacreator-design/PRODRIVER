/**
 * MUNDO ABERTO (4 × 4 km) — dados e funções puras (sem Three.js):
 * relevo natural (ruído em camadas + serra + anel de montanhas), estradas por splines com perfis de
 * elevação (rodovia pista dupla em circuito, serra com cotovelos que sobe e desce, estradas de terra,
 * trilha), rio, lago, áreas planas (mirante, posto) e o terreno final recortado por essas estradas.
 * A cidade antiga (±250 m) é preservada no centro, conectada à rodovia.
 */
import { terrainHeight as oldTerrain, surfaceAt as citySurface, districtAt as cityDistrict, dirtMask as oldDirt } from '../layout';
import type { SurfaceId } from '../../physics/surfaces';
import { fbm, ridged, simplex, smoothstep as ss } from './noise';

export const WORLD_HALF = 2000;
export const CHUNK = 250;
export const CHUNKS = (WORLD_HALF * 2) / CHUNK; // 16
export const OLD_HALF = 250;
const STEP = 3; // espaçamento das amostras das estradas (m)

// ======================================================================= relevo natural
export const ridgeZ = (x: number) => -920 + 80 * Math.sin(x * 0.0015);

/** Quanto do ponto pertence à serra (0..1). */
export function serraAmount(x: number, z: number) {
  const dz = z - ridgeZ(x);
  const face = dz > 0 ? 1 - ss(0, 540, dz) : 1 - ss(0, 760, -dz);
  const endFade = ss(-1550, -1250, x) * (1 - ss(1050, 1350, x));
  return Math.pow(face, 1.25) * endFade;
}

/**
 * Encostas moldadas pela serra: nas faixas de cotovelos o relevo sobe em rampa contínua acompanhando
 * as pernas da estrada (como a face da Serra do Rio do Rastro); na passagem, uma sela no nível da pista.
 */
interface Zone { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number; f: number }
const ZONES: Zone[] = [];

function zoneBlend(x: number, z: number, h: number) {
  for (const zn of ZONES) {
    const zl = Math.min(zn.z0, zn.z1), zh = Math.max(zn.z0, zn.z1);
    const dx = Math.max(zn.x0 - x, 0, x - zn.x1), dz = Math.max(zl - z, 0, z - zh);
    const d = Math.hypot(dx, dz);
    if (d >= zn.f) continue;
    const t = Math.min(1, Math.max(0, (z - zn.z0) / (zn.z1 - zn.z0)));
    const y = zn.y0 + (zn.y1 - zn.y0) * t;
    const w = 1 - ss(0, zn.f, d);
    h = h + (y - h) * w;
  }
  return h;
}

export function naturalHeight(x: number, z: number) {
  const n0 = naturalBase(x, z);
  return ZONES.length ? zoneBlend(x, z, n0) : n0;
}

function naturalBase(x: number, z: number) {
  const old = oldTerrain(x, z);
  const e = Math.max(Math.abs(x), Math.abs(z));
  const m = ss(240, 430, e);
  if (m <= 0) return old;
  const rural = ss(300, 560, z);
  let base = 14 * fbm(x * 0.0017 + 11, z * 0.0017 - 4, 4) + 12;
  base += 26 * Math.max(0, fbm(x * 0.0009 - 3, z * 0.0009 + 8, 3));
  base *= 1 - 0.65 * rural;
  // morros altos a oeste e a leste (diferentes alturas)
  if (x < -450) base += 85 * ss(-450, -1000, x) * Math.max(0, fbm(x * 0.0024 + 5, z * 0.0024, 4) + 0.2) * (1 - rural * 0.75) * (1 - 0.6 * serraAmount(x, z));
  if (x > 500 && z < 150) base += 55 * ss(500, 1000, x) * ss(150, -300, z) * Math.max(0, fbm(x * 0.002 - 7, z * 0.002 + 3, 4) + 0.15);
  // serra principal (até ~350 m)
  const shape = serraAmount(x, z);
  let range = 0;
  if (shape > 0) {
    let Hx = 165 + 120 * (0.5 + 0.5 * simplex(x * 0.0011 + 2.7, 3.1)); // picos até ~340 m com as cristas
    Hx -= 70 * Math.exp(-(((x - 120) / 300) ** 2)); // sela da serra (passagem da estrada)
    const face = 1 - Math.abs(z - ridgeZ(x)) / 760;
    range = Hx * shape + 45 * ridged(x * 0.0042 + 1.3, z * 0.0042 - 2.2, 5) * shape * (0.4 + 0.6 * Math.max(0, face));
  }
  // anel de montanhas na borda do mundo
  const re = ss(1800, 2060, e);
  const ring = re > 0 ? re * (200 * (0.5 + 0.5 * (0.5 + 0.5 * fbm(x * 0.0021, z * 0.0021, 3))) + 70 * ridged(x * 0.005, z * 0.005, 4)) : 0;
  return old + m * (base + range + ring);
}

// ======================================================================= estradas
export type RoadKind = 'rodovia' | 'serra' | 'terra' | 'trilha';
export interface Road {
  id: number; name: string; kind: RoadKind; speed: number;
  half: number; // meia-largura total pavimentada (com acostamentos)
  surface: SurfaceId;
  n: number;
  px: Float32Array; pz: Float32Array; py: Float32Array;
  tx: Float32Array; tz: Float32Array; s: Float32Array;
  bridge: Uint8Array;
  curv: Float32Array; // curvatura (1/m)
}

type P = [number, number];

/** Catmull-Rom centrípeta → polilinha densa uniforme (espaçamento STEP). */
function spline(points: P[], closed = false): P[] {
  const pts = points.slice();
  const fine: P[] = [];
  const N = pts.length;
  const get = (i: number): P => {
    if (closed) return pts[(i + N) % N];
    if (i < 0) return [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1]];
    if (i >= N) return [2 * pts[N - 1][0] - pts[N - 2][0], 2 * pts[N - 1][1] - pts[N - 2][1]];
    return pts[i];
  };
  const segs = closed ? N : N - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const d = (a: P, b: P) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5) || 1e-4;
    const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const k = Math.max(4, Math.ceil(len / 0.75));
    for (let j = 0; j < k; j++) {
      const t = t1 + ((t2 - t1) * j) / k;
      const c = (axis: 0 | 1) => {
        const A1 = ((t1 - t) / (t1 - t0)) * p0[axis] + ((t - t0) / (t1 - t0)) * p1[axis];
        const A2 = ((t2 - t) / (t2 - t1)) * p1[axis] + ((t - t1) / (t2 - t1)) * p2[axis];
        const A3 = ((t3 - t) / (t3 - t2)) * p2[axis] + ((t - t2) / (t3 - t2)) * p3[axis];
        const B1 = ((t2 - t) / (t2 - t0)) * A1 + ((t - t0) / (t2 - t0)) * A2;
        const B2 = ((t3 - t) / (t3 - t1)) * A2 + ((t - t1) / (t3 - t1)) * A3;
        return ((t2 - t) / (t2 - t1)) * B1 + ((t - t1) / (t2 - t1)) * B2;
      };
      fine.push([c(0), c(1)]);
    }
  }
  fine.push(closed ? pts[0] : pts[N - 1]);
  return resample(fine);
}

function resample(fine: P[], step = STEP): P[] {
  const out: P[] = [fine[0]];
  let acc = 0;
  for (let i = 1; i < fine.length; i++) {
    let [ax, az] = fine[i - 1];
    const [bx, bz] = fine[i];
    let seg = Math.hypot(bx - ax, bz - az);
    while (acc + seg >= step) {
      const t = (step - acc) / seg;
      ax += (bx - ax) * t; az += (bz - az) * t;
      out.push([ax, az]);
      seg = Math.hypot(bx - ax, bz - az);
      acc = 0;
    }
    acc += seg;
  }
  const last = fine[fine.length - 1];
  if (Math.hypot(last[0] - out[out.length - 1][0], last[1] - out[out.length - 1][1]) > step * 0.3) out.push(last);
  return out;
}

/** Suaviza a polilinha (média móvel) sem mover as pontas. */
function relax(p: P[], it = 2, w = 2) {
  for (let k = 0; k < it; k++) {
    const q = p.map((v) => [v[0], v[1]] as P);
    for (let i = w; i < p.length - w; i++) {
      let sx = 0, sz = 0;
      for (let j = -w; j <= w; j++) { sx += p[i + j][0]; sz += p[i + j][1]; }
      q[i] = [sx / (2 * w + 1), sz / (2 * w + 1)];
    }
    p = q;
  }
  return p;
}

function arc(cx: number, cz: number, r: number, a0: number, a1: number): P[] {
  const n = Math.max(6, Math.ceil((Math.abs(a1 - a0) * r) / 1.0));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]); }
  return out;
}
function line(ax: number, az: number, bx: number, bz: number): P[] {
  const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 1.0));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) out.push([ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n]);
  return out;
}

function makeRoad(id: number, name: string, kind: RoadKind, half: number, surface: SurfaceId, speed: number, pts: P[]): Road {
  const n = pts.length;
  const r: Road = {
    id, name, kind, half, surface, speed, n,
    px: new Float32Array(n), pz: new Float32Array(n), py: new Float32Array(n),
    tx: new Float32Array(n), tz: new Float32Array(n), s: new Float32Array(n), bridge: new Uint8Array(n), curv: new Float32Array(n),
  };
  for (let i = 0; i < n; i++) { r.px[i] = pts[i][0]; r.pz[i] = pts[i][1]; }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let dx = r.px[b] - r.px[a], dz = r.pz[b] - r.pz[a];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    r.tx[i] = dx; r.tz[i] = dz;
    if (i > 0) r.s[i] = r.s[i - 1] + Math.hypot(r.px[i] - r.px[i - 1], r.pz[i] - r.pz[i - 1]);
  }
  for (let i = 1; i < n - 1; i++) {
    const c = r.tx[i - 1] * r.tz[i + 1] - r.tz[i - 1] * r.tx[i + 1];
    r.curv[i] = c / Math.max(1, r.s[i + 1] - r.s[i - 1]);
  }
  return r;
}

/** Perfil de elevação: natural suavizado (janela W) + limite de rampa; pontas opcionais fixas. */
function profile(r: Road, W: number, grade: number, y0?: number, y1?: number, ease = 120) {
  const n = r.n;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = naturalHeight(r.px[i], r.pz[i]);
  const k = Math.max(1, Math.round(W / STEP / 2));
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + raw[i];
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - k), b = Math.min(n, i + k + 1); y[i] = (pre[b] - pre[a]) / (b - a); }
  // pontas fixas com transição suave
  for (let i = 0; i < n; i++) {
    if (y0 !== undefined) { const w = 1 - ss(0, ease, r.s[i]); y[i] = y[i] * (1 - w) + y0 * w; }
    if (y1 !== undefined) { const w = 1 - ss(0, ease, r.s[n - 1] - r.s[i]); y[i] = y[i] * (1 - w) + y1 * w; }
  }
  gradeLimit(r, y, grade, y0, y1);
  for (let i = 0; i < n; i++) r.py[i] = y[i];
}

function gradeLimit(r: Road, y: Float64Array, g: number, y0?: number, y1?: number) {
  const n = r.n;
  for (let pass = 0; pass < 3; pass++) {
    if (y0 !== undefined) y[0] = y0;
    for (let i = 1; i < n; i++) { const d = (r.s[i] - r.s[i - 1]) * g; y[i] = Math.min(y[i - 1] + d, Math.max(y[i - 1] - d, y[i])); }
    if (y1 !== undefined) y[n - 1] = y1;
    for (let i = n - 2; i >= 0; i--) { const d = (r.s[i + 1] - r.s[i]) * g; y[i] = Math.min(y[i + 1] + d, Math.max(y[i + 1] - d, y[i])); }
  }
}

/** Perfil explícito por pesos: sobe/desce linearmente de ya a yb entre i0 e i1, mais plano nas curvas fechadas. */
function rampProfile(r: Road, i0: number, i1: number, ya: number, yb: number) {
  let tot = 0;
  const w = new Float64Array(r.n);
  for (let i = i0 + 1; i <= i1; i++) {
    const tight = Math.min(1, Math.abs(r.curv[i]) * 25); // raio < 25 m → metade da rampa
    w[i] = (r.s[i] - r.s[i - 1]) * (1 - 0.5 * tight);
    tot += w[i];
  }
  let acc = 0;
  r.py[i0] = ya;
  for (let i = i0 + 1; i <= i1; i++) { acc += w[i]; r.py[i] = ya + ((yb - ya) * acc) / tot; }
}

// ======================================================================= definição do mundo
export interface Pad { x: number; z: number; rx: number; rz: number; yaw: number; y: number; name: string; kind: 'mirante' | 'posto' | 'vila' | 'fazenda' }
export interface Field { x: number; z: number; w: number; d: number; yaw: number; crop: number }
export interface River {
  n: number; px: Float32Array; pz: Float32Array; level: Float32Array; half: Float32Array; s: Float32Array;
}
export interface Lake { x: number; z: number; rx: number; rz: number; rot: number; level: number; depth: number }

export interface World {
  roads: Road[];
  river: River;
  lake: Lake;
  pads: Pad[];
  fields: Field[];
  spawn: { x: number; z: number; yaw: number };
  pois: { x: number; z: number; label: string; kind: string }[];
  buildMs: number;
}

let W: World;
export function world() { return W; }

export function buildWorld(): World {
  const t0 = performance.now();
  const roads: Road[] = [];

  // ---------- Rodovia das Araucárias: pista dupla, 2 faixas por sentido, acostamentos ----------
  const hwPts: P[] = [
    [250, 215], [700, 215], [1150, 215], [1450, 215], [1640, 178], [1745, 60], [1765, -150],
    [1765, -500], [1742, -850], [1760, -1150], [1722, -1450], [1620, -1640], [1450, -1720],
    [1100, -1732], [700, -1685], [300, -1700], [-100, -1742], [-500, -1702], [-900, -1722], [-1300, -1682],
    [-1560, -1620], [-1722, -1450], [-1762, -1100], [-1742, -750], [-1765, -400], [-1752, -100],
    [-1700, 80], [-1560, 190], [-1400, 215], [-900, 215], [-250, 215],
  ];
  const hw = makeRoad(0, 'Rod. das Araucárias', 'rodovia', 12.4, 'asphalt', 110, spline(hwPts));
  profile(hw, 520, 0.05, 0, 0, 260);
  roads.push(hw);

  // ---------- Serra dos Ventos: sobe pela face sul com cotovelos, cruza a sela e desce ao vale norte ----------
  // pernas diagonais (~9%) e cotovelos fechados (raio 16 m, meia rampa); o relevo da face acompanha
  const LEG = 240, R = 16, G = 0.09;
  const xa = -20, xb = xa + LEG, zLast = -872, zStart = -440;
  const crestX = 115;
  const yCrest = naturalHeight(crestX, ridgeZ(crestX)) - 14;
  const yApproach = naturalHeight(xa, zStart);
  const legGain = (dzl: number) => Math.hypot(LEG, dzl) * G + Math.PI * R * G * 0.5;
  let nUp = 5;
  for (let it = 0; it < 4; it++) {
    const dzl = (zStart - zLast - (nUp - 1) * 2 * R) / nUp;
    nUp = Math.max(3, Math.min(10, Math.round((yCrest - yApproach) / legGain(dzl))));
  }
  const dzUp = (zStart - zLast - (nUp - 1) * 2 * R) / nUp;
  const serraPts: P[] = [];
  serraPts.push(...spline([[0, -168], [0, -260], [-10, -350], [xa - 40, zStart + 30], [xa, zStart]]));
  let x = xa, z = zStart;
  const zig = (n: number, dzl: number, x0: number, x1: number) => {
    for (let k = 0; k < n; k++) {
      const toX = k % 2 === 0 ? x1 : x0;
      serraPts.push(...line(x, z, toX, z - dzl).slice(1));
      x = toX; z -= dzl;
      if (k < n - 1) {
        const cz = z - R;
        const outward = toX === Math.max(x0, x1) ? 1 : -1;
        const pts = outward > 0 ? arc(toX, cz, R, Math.PI / 2, -Math.PI / 2) : arc(toX, cz, R, Math.PI / 2, Math.PI * 1.5);
        serraPts.push(...pts.slice(1));
        z -= 2 * R;
      }
    }
  };
  zig(nUp, dzUp, xa, xb);
  const crestFrom = x;
  // travessia da crista (sela)
  const zDown0 = -952;
  serraPts.push(...spline([[crestFrom, zLast], [crestFrom + (crestFrom > 100 ? -25 : 25), zLast - 40], [crestFrom, zDown0 + 10], [crestFrom, zDown0]]).slice(1));
  // descida norte
  const hwN = (() => { let best = 0, bd = 1e9; for (let i = 0; i < hw.n; i++) { const d = Math.hypot(hw.px[i] - 300, hw.pz[i] + 1700); if (d < bd) { bd = d; best = i; } } return best; })();
  const yJunction = hw.py[hwN];
  const yEnd = Math.max(yJunction + 12, naturalHeight(crestFrom, zDown0 - 520) + 4);
  const dzDn = 58;
  const nDown = Math.max(3, Math.min(10, Math.round((yCrest - yEnd) / legGain(dzDn))));
  const xd1 = crestFrom > 100 ? crestFrom - LEG : crestFrom + LEG;
  x = crestFrom; z = zDown0;
  zig(nDown, dzDn, Math.min(crestFrom, xd1), Math.max(crestFrom, xd1));
  const zDownLast = z;
  const legsEnd = serraPts.length - 1;
  void legsEnd;
  // ligação ao trevo com a rodovia (lado norte)
  const jx = hw.px[hwN], jz = hw.pz[hwN];
  serraPts.push(...spline([[x, z], [x + (jx - x) * 0.25, z - 90], [jx + (x - jx) * 0.2, (z + jz) / 2], [jx, jz + 70], [jx, jz + hw.half - 1]]).slice(1));
  // relevo moldado: rampa da face sul, sela na crista e rampa da face norte
  ZONES.length = 0;
  const xd0 = Math.min(xd1, crestFrom), xd1b = Math.max(xd1, crestFrom);
  ZONES.push({ x0: xa - 45, x1: xb + 45, z0: zStart + 25, z1: zLast, y0: yApproach - 3, y1: yCrest - 3, f: 70 });
  ZONES.push({ x0: crestFrom - 35, x1: crestFrom + 35, z0: zLast, z1: zDown0, y0: yCrest - 2, y1: yCrest - 2, f: 90 });
  ZONES.push({ x0: xd0 - 45, x1: xd1b + 45, z0: zDown0, z1: zDownLast, y0: yCrest - 3, y1: yEnd - 3, f: 70 });
  const serra = makeRoad(1, 'Estrada da Serra dos Ventos', 'serra', 4.6, 'asphalt', 60, resample(relax(serraPts, 2, 2)));
  {
    const r = serra;
    const near = (px: number, pz: number) => { let b = 0, bd = 1e9; for (let i = 0; i < r.n; i++) { const d = Math.hypot(r.px[i] - px, r.pz[i] - pz); if (d < bd) { bd = d; b = i; } } return b; };
    const iLeg0 = near(xa, zStart), iTop = near(crestFrom, zLast), iDown0 = near(crestFrom, zDown0), iLegsEnd = near(x, z);
    // acesso suave da cidade ao início das pernas
    for (let i = 0; i <= iLeg0; i++) r.py[i] = yApproach * ss(0, r.s[iLeg0], r.s[i]);
    rampProfile(r, iLeg0, iTop, yApproach, yCrest);
    for (let i = iTop; i <= iDown0; i++) r.py[i] = yCrest + 1.2 * Math.sin(((i - iTop) / Math.max(1, iDown0 - iTop)) * Math.PI);
    rampProfile(r, iDown0, iLegsEnd, yCrest, yEnd);
    rampProfile(r, iLegsEnd, r.n - 1, yEnd, yJunction);
  }
  roads.push(serra);

  // ---------- Estradas rurais de terra (Vale das Videiras) e trilha ----------
  const hwY = (px: number, pz: number) => { let b = 0, bd = 1e9; for (let i = 0; i < hw.n; i++) { const d = Math.hypot(hw.px[i] - px, hw.pz[i] - pz); if (d < bd) { bd = d; b = i; } } return hw.py[b]; };
  const r1 = makeRoad(2, 'Estrada do Vale', 'terra', 3.0, 'dirt', 50, spline([
    [-600, 215 + 12], [-600, 260], [-650, 420], [-560, 640], [-700, 860], [-520, 1110], [-250, 1250], [60, 1200], [300, 1050], [450, 800], [380, 520], [420, 300], [420, 215 + 12],
  ]));
  profile(r1, 90, 0.12, hwY(-600, 215), hwY(420, 215), 40);
  roads.push(r1);
  const jIdx = (() => { let b = 0, bd = 1e9; for (let i = 0; i < r1.n; i++) { const d = Math.hypot(r1.px[i] - 450, r1.pz[i] - 800); if (d < bd) { bd = d; b = i; } } return b; })();
  const r2 = makeRoad(3, 'Estrada da Fazenda Rio Claro', 'terra', 2.8, 'dirt', 40, spline([
    [r1.px[jIdx], r1.pz[jIdx]], [620, 820], [880, 730], [1100, 690], [1250, 660], [1420, 610],
  ]));
  profile(r2, 80, 0.12, r1.py[jIdx], undefined, 30);
  roads.push(r2);
  const trail = makeRoad(4, 'Trilha do Morro do Oeste', 'trilha', 2.3, 'gravel', 30, spline([
    [-1752 + 13, -300], [-1600, -280], [-1420, -330], [-1250, -470], [-1120, -420], [-1010, -560], [-900, -520],
  ]));
  profile(trail, 40, 0.2, hwY(-1752, -300), undefined, 25);
  roads.push(trail);

  // ---------- rio Claro e lago Azul ----------
  const rv = spline([[880, -1060], [900, -620], [990, -260], [1040, 60], [1052, 215], [1080, 430], [1170, 680], [1250, 860], [1290, 960]]);
  const river: River = { n: rv.length, px: new Float32Array(rv.length), pz: new Float32Array(rv.length), level: new Float32Array(rv.length), half: new Float32Array(rv.length), s: new Float32Array(rv.length) };
  for (let i = 0; i < rv.length; i++) {
    river.px[i] = rv[i][0]; river.pz[i] = rv[i][1];
    if (i) river.s[i] = river.s[i - 1] + Math.hypot(rv[i][0] - rv[i - 1][0], rv[i][1] - rv[i - 1][1]);
  }
  {
    const n = river.n, raw = new Float64Array(n);
    for (let i = 0; i < n; i++) raw[i] = naturalHeight(river.px[i], river.pz[i]);
    const k = Math.round(200 / STEP / 2);
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j += 3) { s += raw[j]; c++; }
      river.level[i] = s / c - 3.2;
      river.half[i] = 6 + 5 * (river.s[i] / river.s[n - 1]);
    }
    // travessias: o rio passa bem abaixo das estradas (pontes)
    for (const rd of roads) {
      for (let i = 0; i < rd.n; i += 2) {
        for (let j = 0; j < n; j += 2) {
          const d = Math.hypot(rd.px[i] - river.px[j], rd.pz[i] - river.pz[j]);
          if (d < river.half[j] + 4) {
            const clear = rd.kind === 'rodovia' ? 7 : 4;
            const lim = rd.py[i] - clear;
            for (let q = 0; q < n; q++) {
              const ds = Math.abs(river.s[q] - river.s[j]);
              river.level[q] = Math.min(river.level[q], lim + ds * 0.012);
            }
          }
        }
      }
    }
    for (let i = 1; i < n; i++) river.level[i] = Math.min(river.level[i], river.level[i - 1]);
  }
  const lake: Lake = { x: 1300, z: 1000, rx: 235, rz: 160, rot: 0.4, level: river.level[river.n - 1], depth: 7 };

  // marca as pontes nas estradas
  for (const rd of roads) {
    for (let i = 0; i < rd.n; i++) {
      const q = riverNearestRaw(river, rd.px[i], rd.pz[i]);
      if (q.d < q.half + 14 && rd.py[i] > q.level + 2) rd.bridge[i] = 1;
    }
  }

  // ---------- áreas planas: mirante, posto, vila, fazenda ----------
  const pads: Pad[] = [];
  {
    // mirante no alto da subida, além da ponta da última perna (vista para os cotovelos, o vale e a cidade)
    const out = crestFrom < (xa + xb) / 2 ? -1 : 1;
    pads.push({ x: crestFrom + out * 30, z: zLast + 2, rx: 14, rz: 10, yaw: 0, y: yCrest + 0.2, name: 'Mirante da Serra dos Ventos', kind: 'mirante' });
    // segundo mirante: primeiro cotovelo da descida (vista do vale norte)
    const j = Math.min(serra.n - 1, (() => { let b = 0, bd = 1e9; for (let k = 0; k < serra.n; k++) { const d = Math.hypot(serra.px[k] - xd1, serra.pz[k] - zDown0); if (d < bd) { bd = d; b = k; } } return b; })());
    pads.push({ x: serra.px[j] + (xd1 > crestFrom ? 20 : -20), z: serra.pz[j] - 6, rx: 9, rz: 7, yaw: 0, y: serra.py[j], name: 'Mirante do Vale Norte', kind: 'mirante' });
  }
  pads.push({ x: -1000, z: 215 - 12.4 - 16, rx: 42, rz: 15, yaw: Math.PI / 2, y: hwY(-1000, 215), name: 'Posto Serra Azul (área de descanso)', kind: 'posto' });
  pads.push({ x: -250, z: 1250 - 40, rx: 34, rz: 22, yaw: 0, y: r1.py[(() => { let b = 0, bd = 1e9; for (let k = 0; k < r1.n; k++) { const d = Math.hypot(r1.px[k] + 250, r1.pz[k] - 1250); if (d < bd) { bd = d; b = k; } } return b; })()], name: 'Vila Santa Clara', kind: 'vila' });
  pads.push({ x: 1440, z: 590, rx: 30, rz: 24, yaw: 0.2, y: r2.py[r2.n - 1], name: 'Fazenda Rio Claro', kind: 'fazenda' });

  // ---------- campos/plantações ao longo da Estrada do Vale ----------
  const fields: Field[] = [];
  {
    let side = 1;
    for (let i = 40; i < r1.n - 40; i += 70) {
      const nx = -r1.tz[i], nz = r1.tx[i];
      const w = 90 + ((i * 37) % 60), d = 60 + ((i * 53) % 40);
      const off = r1.half + 8 + d / 2;
      const cx = r1.px[i] + nx * side * off, cz = r1.pz[i] + nz * side * off;
      side = -side;
      if (cz < 300) continue;
      fields.push({ x: cx, z: cz, w, d, yaw: Math.atan2(r1.tx[i], r1.tz[i]), crop: (i / 70) % 3 | 0 });
    }
  }

  // índice espacial após todas as estradas
  W = { roads, river, lake, pads, fields, spawn: { x: 0, z: 0, yaw: 0 }, pois: [], buildMs: 0 };
  buildIndex();

  // spawn: reta da rodovia a leste da cidade, faixa sentido leste, montanhas à vista
  {
    let b = 0, bd = 1e9;
    for (let i = 0; i < hw.n; i++) { const d = Math.hypot(hw.px[i] - 620, hw.pz[i] - 215); if (d < bd) { bd = d; b = i; } }
    // faixa da direita no sentido de percurso (+x): lado +z
    W.spawn = { x: hw.px[b], z: hw.pz[b] + 7.8, yaw: Math.atan2(hw.tx[b], hw.tz[b]) };
  }
  W.pois = [
    ...pads.map((p) => ({ x: p.x, z: p.z, label: p.name, kind: p.kind })),
    { x: lake.x, z: lake.z, label: 'Lago Azul', kind: 'lago' },
    ...bridges().map((b) => ({ x: b.x, z: b.z, label: 'Ponte', kind: 'ponte' })),
  ];
  W.buildMs = performance.now() - t0;
  return W;
}

export function bridges() {
  const out: { x: number; z: number; road: Road; i0: number; i1: number }[] = [];
  for (const rd of W.roads) {
    let i = 0;
    while (i < rd.n) {
      if (rd.bridge[i]) {
        const i0 = i;
        while (i < rd.n && rd.bridge[i]) i++;
        const m = (i0 + i - 1) >> 1;
        out.push({ x: rd.px[m], z: rd.pz[m], road: rd, i0, i1: i - 1 });
      } else i++;
    }
  }
  return out;
}

// ======================================================================= índice espacial
const CELL = 40;
const GN = (WORLD_HALF * 2) / CELL;
let roadCells: Int32Array[] = [];
let riverCells: Int32Array[] = [];

function buildIndex() {
  const tmpR: number[][] = Array.from({ length: GN * GN }, () => []);
  const tmpV: number[][] = Array.from({ length: GN * GN }, () => []);
  const add = (tmp: number[][], key: number, ax: number, az: number, bx: number, bz: number, pad: number) => {
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad + WORLD_HALF) / CELL));
    const x1 = Math.min(GN - 1, Math.floor((Math.max(ax, bx) + pad + WORLD_HALF) / CELL));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz) - pad + WORLD_HALF) / CELL));
    const z1 = Math.min(GN - 1, Math.floor((Math.max(az, bz) + pad + WORLD_HALF) / CELL));
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) tmp[j * GN + i].push(key);
  };
  W.roads.forEach((r, ri) => { for (let i = 0; i < r.n - 1; i++) add(tmpR, (ri << 20) | i, r.px[i], r.pz[i], r.px[i + 1], r.pz[i + 1], r.half + 48); });
  const rv = W.river;
  for (let i = 0; i < rv.n - 1; i++) add(tmpV, i, rv.px[i], rv.pz[i], rv.px[i + 1], rv.pz[i + 1], rv.half[i] + 45);
  roadCells = tmpR.map((a) => Int32Array.from(a));
  riverCells = tmpV.map((a) => Int32Array.from(a));
}

const cellOf = (x: number, z: number) => {
  const i = Math.floor((x + WORLD_HALF) / CELL), j = Math.floor((z + WORLD_HALF) / CELL);
  if (i < 0 || j < 0 || i >= GN || j >= GN) return -1;
  return j * GN + i;
};

export interface RoadHit { road: Road | null; i: number; t: number; d: number; y: number; side: number; bridge: boolean }
const _hit: RoadHit = { road: null, i: 0, t: 0, d: 1e9, y: 0, side: 0, bridge: false };

/** Estrada mais próxima (métrica: distância − meia-largura). skipBridges: ignora trechos de ponte. */
export function roadQuery(x: number, z: number, skipBridges = false, out: RoadHit = _hit): RoadHit {
  out.road = null; out.d = 1e9;
  const c = cellOf(x, z);
  if (c < 0) return out;
  const list = roadCells[c];
  let best = 1e9;
  for (let k = 0; k < list.length; k++) {
    const key = list[k];
    const r = W.roads[key >> 20], i = key & 0xfffff;
    if (skipBridges && (r.bridge[i] || r.bridge[i + 1])) continue;
    const ax = r.px[i], az = r.pz[i], dx = r.px[i + 1] - ax, dz = r.pz[i + 1] - az;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - ax) * dx + (z - az) * dz) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t - x, qz = az + dz * t - z;
    const d = Math.sqrt(qx * qx + qz * qz);
    const metric = d - r.half;
    if (metric < best) {
      best = metric;
      out.road = r; out.i = i; out.t = t; out.d = d;
      out.y = r.py[i] + (r.py[i + 1] - r.py[i]) * t;
      out.side = Math.sign(dx * (z - az) - dz * (x - ax));
      out.bridge = !!(r.bridge[i] || r.bridge[i + 1]);
    }
  }
  return out;
}

function riverNearestRaw(rv: River, x: number, z: number) {
  let bd = 1e9, bi = 0;
  for (let i = 0; i < rv.n; i++) { const d = Math.hypot(rv.px[i] - x, rv.pz[i] - z); if (d < bd) { bd = d; bi = i; } }
  return { d: bd, level: rv.level[bi], half: rv.half[bi] };
}

const _rv = { d: 1e9, level: 0, half: 0 };
export function riverQuery(x: number, z: number) {
  _rv.d = 1e9;
  const c = cellOf(x, z);
  if (c < 0) return _rv;
  const rv = W.river;
  const list = riverCells[c];
  for (let k = 0; k < list.length; k++) {
    const i = list[k];
    const ax = rv.px[i], az = rv.pz[i], dx = rv.px[i + 1] - ax, dz = rv.pz[i + 1] - az;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - ax) * dx + (z - az) * dz) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t - x, qz = az + dz * t - z;
    const d = Math.sqrt(qx * qx + qz * qz);
    if (d < _rv.d) { _rv.d = d; _rv.level = rv.level[i] + (rv.level[i + 1] - rv.level[i]) * t; _rv.half = rv.half[i] + (rv.half[i + 1] - rv.half[i]) * t; }
  }
  return _rv;
}

/** Distância normalizada ao centro do lago (1 = margem). */
export function lakeDist(x: number, z: number) {
  const L = W.lake;
  const c = Math.cos(L.rot), s = Math.sin(L.rot);
  const dx = x - L.x, dz = z - L.z;
  const u = (dx * c + dz * s) / L.rx, v = (-dx * s + dz * c) / L.rz;
  return Math.sqrt(u * u + v * v);
}

function padAt(x: number, z: number) {
  for (const p of W.pads) {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    const dx = x - p.x, dz = z - p.z;
    const u = Math.abs(dx * c - dz * s) - p.rx, v = Math.abs(dx * s + dz * c) - p.rz;
    const d = Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0);
    if (d < 30) return { p, d };
  }
  return null;
}

// ======================================================================= terreno final
const _q: RoadHit = { road: null, i: 0, t: 0, d: 1e9, y: 0, side: 0, bridge: false };

/** Altura final do terreno (natural + rio/lago + estradas + áreas planas). */
export function worldHeight(x: number, z: number) {
  let h = naturalHeight(x, z);
  // rio
  const r = riverQuery(x, z);
  if (r.d < r.half + 40) {
    const bank = r.half + 4;
    if (r.d < r.half) h = r.level - 2.4 * (1 - (r.d / r.half) ** 2) - 0.3;
    else {
      const w = 1 - ss(r.half, r.half + 40, r.d);
      const target = Math.max(r.level + 0.5, Math.min(h, r.level + 0.5 + (r.d - r.half) * 0.25));
      h = h + (target - h) * w;
      if (r.d < bank) h = Math.max(h, r.level + 0.35);
    }
  }
  // lago
  const L = W.lake;
  const ld = lakeDist(x, z);
  if (ld < 1.35) {
    if (ld < 1) h = Math.min(h, L.level - L.depth * (1 - ld * ld) - 0.4);
    else {
      const w = 1 - ss(1, 1.35, ld);
      h = h + (Math.max(L.level + 0.6, Math.min(h, L.level + 0.6)) - h) * w;
      h = Math.max(h, L.level + 0.4);
    }
  }
  // estradas
  const q = roadQuery(x, z, true, _q);
  if (q.road) {
    const inner = q.road.half + 0.8;
    const target = q.y - 0.14;
    if (q.d <= inner) h = target;
    else {
      const E = 8 + Math.min(34, Math.abs(h - target) * 0.85);
      if (q.d < inner + E) { const w = 1 - ss(inner, inner + E, q.d); h = h + (target - h) * w; }
    }
  }
  // áreas planas
  const pd = padAt(x, z);
  if (pd) {
    const target = pd.p.y - 0.1;
    if (pd.d <= 0) h = target;
    else { const w = 1 - ss(0, 22, pd.d); h = h + (target - h) * w; }
  }
  return h;
}

// ======================================================================= superfície e nomes
export function inOldMap(x: number, z: number) { return Math.abs(x) <= OLD_HALF && Math.abs(z) <= OLD_HALF; }

const _qs: RoadHit = { road: null, i: 0, t: 0, d: 1e9, y: 0, side: 0, bridge: false };
export function worldSurface(x: number, z: number): SurfaceId {
  const q = roadQuery(x, z, false, _qs);
  if (q.road && q.d <= q.road.half + 0.3) return q.road.surface;
  if (inOldMap(x, z)) return citySurface(x, z);
  const pd = padAt(x, z);
  if (pd && pd.d < 0) return pd.p.kind === 'vila' || pd.p.kind === 'fazenda' ? 'gravel' : 'asphalt';
  if (riverQuery(x, z).d < W.river.half[0] + 3 || lakeDist(x, z) < 1.05) return 'dirt';
  for (const f of W.fields) if (inField(f, x, z)) return 'dirt';
  const e = 2;
  const sx = (worldHeight(x + e, z) - worldHeight(x - e, z)) / (2 * e);
  const sz = (worldHeight(x, z + e) - worldHeight(x, z - e)) / (2 * e);
  const slope = Math.hypot(sx, sz);
  if (slope > 0.75) return 'gravel';
  if (q.road && q.road.kind !== 'rodovia' && q.road.kind !== 'serra' && q.d < q.road.half + 2.5) return q.road.surface;
  const patch = simplex(x * 0.012, z * 0.012) + 0.4 * simplex(x * 0.05, z * 0.05);
  if (patch > 0.62) return 'dirt';
  return 'grass';
}

export function inField(f: Field, x: number, z: number) {
  const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  const dx = x - f.x, dz = z - f.z;
  return Math.abs(dx * c - dz * s) < f.w / 2 && Math.abs(dx * s + dz * c) < f.d / 2;
}

const _qd: RoadHit = { road: null, i: 0, t: 0, d: 1e9, y: 0, side: 0, bridge: false };
export function worldDistrict(x: number, z: number) {
  if (inOldMap(x, z)) return cityDistrict(x, z);
  const pd = padAt(x, z);
  if (pd && pd.d < 8) return pd.p.name;
  if (lakeDist(x, z) < 1.3) return 'Lago Azul';
  const q = roadQuery(x, z, false, _qd);
  if (q.road && q.road.kind === 'serra' && q.d < 40) return 'Serra dos Ventos';
  if (serraAmount(x, z) > 0.25) return 'Serra dos Ventos';
  if (Math.max(Math.abs(x), Math.abs(z)) > 1800) return 'Montanhas';
  if (z > 320) return 'Vale das Videiras';
  if (z < -1250) return 'Vale do Norte';
  if (x < -700) return 'Morros do Oeste';
  if (x > 700) return 'Campos do Leste';
  return 'Campos';
}

/** Nome da via sob o carro (ou null). */
export function worldStreet(x: number, z: number) {
  const q = roadQuery(x, z, false, _qd);
  return q.road && q.d < q.road.half + 3 ? q.road.name : null;
}

/** Ponto seguro mais próximo numa estrada do mundo: faixa da direita, sentido da estrada. */
export function nearestRoadPose(x: number, z: number) {
  let best: { x: number; z: number; y: number; yaw: number } | null = null, bd = 1e9;
  for (const r of W.roads) {
    for (let i = 0; i < r.n; i += 2) {
      const d = Math.hypot(r.px[i] - x, r.pz[i] - z);
      if (d < bd && !r.bridge[i]) {
        bd = d;
        const lane = r.kind === 'rodovia' ? 7.8 : r.kind === 'serra' ? 2.1 : 0;
        const nx = r.tz[i], nz = -r.tx[i]; // direita do sentido de percurso
        best = { x: r.px[i] + nx * lane, z: r.pz[i] + nz * lane, y: r.py[i], yaw: Math.atan2(r.tx[i], r.tz[i]) };
      }
    }
  }
  return best!;
}

/** Máscara de floresta (0..1) usada por árvores e pelo tom distante do terreno. */
export function forestMask(x: number, z: number) {
  const n = fbm(x * 0.0028 + 40, z * 0.0028 - 13, 3);
  let f = ss(-0.12, 0.25, n);
  f = Math.max(f, serraAmount(x, z) * 0.85 * ss(-0.4, 0.1, n));
  if (z > 320) f *= 0.35; // zona rural: capões de mata
  return f;
}

export { oldDirt };
