import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { metricBox, type Part } from './batcher';
import type { Materials } from './materials';

/** Funde geometrias garantindo atributos compatíveis (position/normal/uv). */
export function merge(geos: THREE.BufferGeometry[]) {
  if (!geos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    return g;
  }
  const norm = geos.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2));
    for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k);
    return n;
  });
  return mergeGeometries(norm)!;
}

/** Telhado de quatro águas (telha cerâmica) com UV em metros. */
export function hipRoof(W: number, D: number, rise: number, y: number) {
  const swap = D > W;
  const w = swap ? D : W, d = swap ? W : D;
  const A = [-w / 2, y, d / 2], B = [w / 2, y, d / 2], Bp = [w / 2, y, -d / 2], Ap = [-w / 2, y, -d / 2];
  const ridge = Math.max(0, w / 2 - d / 2);
  const C = [ridge, y + rise, 0], Dd = [-ridge, y + rise, 0];
  const tris = [A, B, C, A, C, Dd, Bp, Ap, Dd, Bp, Dd, C, Ap, A, Dd, B, Bp, C];
  const pos: number[] = [];
  const uv: number[] = [];
  tris.forEach((p, i) => {
    pos.push(p[0], p[1], p[2]);
    const side = i >= 12; // triângulos laterais
    uv.push(side ? p[2] : p[0], side ? p[0] : p[2]);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  if (swap) g.rotateY(Math.PI / 2);
  return g;
}

export interface HouseVariant { w: number; d: number; h: number; rise: number; frontWindows: number; twoStory: boolean }
export const HOUSE_VARIANTS: HouseVariant[] = [
  { w: 9, d: 9, h: 2.9, rise: 1.6, frontWindows: 2, twoStory: false },
  { w: 10.5, d: 8, h: 2.9, rise: 1.5, frontWindows: 2, twoStory: false },
  { w: 7.5, d: 10, h: 2.9, rise: 1.4, frontWindows: 1, twoStory: false },
  { w: 9, d: 9.5, h: 5.7, rise: 1.6, frontWindows: 2, twoStory: true },
];
export const WALL_COLORS = ['#f2ede2', '#f1dca0', '#e9b9a0', '#d3e4c4', '#c9dbe8', '#f4f1ea', '#e7c9a4', '#dfe0d5'];

/** Casa térrea/sobrado brasileiro: alvenaria rebocada, telhado cerâmico, janelas com moldura. Frente = +Z. */
export function houseParts(m: Materials, v: HouseVariant): Part[] {
  const walls = metricBox(v.w, v.h, v.d, 0, v.h / 2, 0);
  const roof = hipRoof(v.w + 1.1, v.d + 1.1, v.rise, v.h);
  const glass: THREE.BufferGeometry[] = [];
  const frames: THREE.BufferGeometry[] = [];
  const doors: THREE.BufferGeometry[] = [];
  const floors = v.twoStory ? [0, 2.85] : [0];
  for (const fy of floors) {
    const n = v.frontWindows;
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? v.w * 0.22 : -v.w / 2 + (v.w / (n + 1)) * (i + 1) + (fy === 0 ? v.w * 0.08 : 0);
      if (fy === 0 && n > 1 && i === 0) continue; // espaço da porta
      glass.push(metricBox(1.4, 1.1, 0.05, x, fy + 1.55, v.d / 2 + 0.03));
      frames.push(metricBox(1.6, 1.3, 0.04, x, fy + 1.55, v.d / 2 + 0.01));
    }
    for (const sx of [-1, 1]) {
      glass.push(metricBox(0.05, 1.0, 1.2, sx * (v.w / 2 + 0.03), fy + 1.6, -v.d * 0.15));
      frames.push(metricBox(0.04, 1.2, 1.4, sx * (v.w / 2 + 0.01), fy + 1.6, -v.d * 0.15));
    }
    glass.push(metricBox(1.2, 1.0, 0.05, 0, fy + 1.6, -v.d / 2 - 0.03));
    frames.push(metricBox(1.4, 1.2, 0.04, 0, fy + 1.6, -v.d / 2 - 0.01));
  }
  const doorX = v.frontWindows > 1 ? -v.w / 2 + v.w / (v.frontWindows + 1) + v.w * 0.08 : -v.w * 0.2;
  doors.push(metricBox(1.0, 2.15, 0.06, doorX, 1.075, v.d / 2 + 0.03));
  frames.push(metricBox(1.2, 2.3, 0.04, doorX, 1.15, v.d / 2 + 0.01));
  // soleira/calçada da casa
  const base = metricBox(v.w + 0.6, 0.12, v.d + 0.6, 0, 0.06, 0);
  return [
    { geometry: merge([walls]), material: m.plaster },
    { geometry: merge([roof]), material: m.roof },
    { geometry: merge(glass), material: m.glass },
    { geometry: merge(frames), material: m.frame },
    { geometry: merge(doors), material: m.woodDoor },
    { geometry: merge([base]), material: m.concrete },
  ];
}

const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5b4330, roughness: 0.9 });
const leafMat = new THREE.MeshStandardMaterial({ color: 0x3f7a2e, roughness: 0.8, flatShading: true });
const palmLeafMat = new THREE.MeshStandardMaterial({ color: 0x4d8a34, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });

/** Árvore de reserva (só se o kit de natureza não estiver disponível). */
export function fallbackTree(): Part[] {
  const t = new THREE.CylinderGeometry(0.16, 0.24, 3, 7);
  t.translate(0, 1.5, 0);
  const c = new THREE.IcosahedronGeometry(2.2, 1);
  c.scale(1, 0.85, 1);
  c.translate(0, 4.2, 0);
  return [{ geometry: merge([t]), material: trunkMat }, { geometry: merge([c]), material: leafMat }];
}

export function fallbackPalm(): Part[] {
  const t = new THREE.CylinderGeometry(0.14, 0.22, 6, 7);
  t.translate(0, 3, 0);
  const leaves: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const l = new THREE.PlaneGeometry(0.7, 3.2, 1, 3);
    l.translate(0, 1.6, 0);
    l.rotateX(-1.1);
    l.rotateY((i / 7) * Math.PI * 2);
    l.translate(0, 6, 0);
    leaves.push(l);
  }
  return [{ geometry: merge([t]), material: trunkMat }, { geometry: merge(leaves), material: palmLeafMat }];
}

export const lampMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee, emissive: 0xfff1cc, emissiveIntensity: 0.15, roughness: 0.3 });
const poleMat = new THREE.MeshStandardMaterial({ color: 0x8d9096, roughness: 0.55, metalness: 0.5 });

/** Poste de iluminação com braço (frente = +Z: o braço avança sobre a via). */
export function streetLightParts(): Part[] {
  const pole = new THREE.CylinderGeometry(0.08, 0.13, 8, 8);
  pole.translate(0, 4, 0);
  const arm = new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6);
  arm.rotateX(Math.PI / 2);
  arm.translate(0, 7.8, 1.0);
  const head = new THREE.BoxGeometry(0.35, 0.14, 0.7);
  head.translate(0, 7.75, 2.1);
  return [{ geometry: merge([pole, arm]), material: poleMat }, { geometry: merge([head]), material: lampMat }];
}

/** Semáforo projetado: poste + braço + caixa. Retorna também as posições locais das lâmpadas (vermelho, amarelo, verde). */
export function trafficLightParts(darkMetal: THREE.Material) {
  const pole = new THREE.CylinderGeometry(0.1, 0.12, 6, 8);
  pole.translate(0, 3, 0);
  const arm = new THREE.CylinderGeometry(0.07, 0.07, 3.6, 6);
  arm.rotateZ(Math.PI / 2);
  arm.translate(-1.8, 5.8, 0);
  const box = new THREE.BoxGeometry(0.38, 1.05, 0.28);
  box.translate(-3.2, 5.2, 0);
  const box2 = new THREE.BoxGeometry(0.34, 0.95, 0.26);
  box2.translate(0.0, 3.0, 0.16);
  const parts: Part[] = [{ geometry: merge([pole, arm]), material: poleMat }, { geometry: merge([box, box2]), material: darkMetal }];
  const lamps = [
    [new THREE.Vector3(-3.2, 5.52, 0.15), new THREE.Vector3(0, 3.28, 0.3)],
    [new THREE.Vector3(-3.2, 5.2, 0.15), new THREE.Vector3(0, 3.0, 0.3)],
    [new THREE.Vector3(-3.2, 4.88, 0.15), new THREE.Vector3(0, 2.72, 0.3)],
  ];
  return { parts, lamps };
}

export function busShelterParts(m: Materials): Part[] {
  const roof = metricBox(3.8, 0.1, 1.8, 0, 2.55, 0);
  const posts = [metricBox(0.08, 2.5, 0.08, -1.7, 1.25, -0.7), metricBox(0.08, 2.5, 0.08, 1.7, 1.25, -0.7), metricBox(0.08, 2.5, 0.08, -1.7, 1.25, 0.6), metricBox(0.08, 2.5, 0.08, 1.7, 1.25, 0.6)];
  const back = metricBox(3.4, 1.6, 0.04, 0, 1.4, -0.72);
  const bench = metricBox(2.6, 0.06, 0.45, 0, 0.48, -0.45);
  const legs = [metricBox(0.06, 0.45, 0.4, -1.1, 0.23, -0.45), metricBox(0.06, 0.45, 0.4, 1.1, 0.23, -0.45)];
  return [
    { geometry: merge([roof, ...posts, bench, ...legs]), material: m.metal },
    { geometry: merge([back]), material: new THREE.MeshStandardMaterial({ color: 0x9fc3d8, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.35 }) },
  ];
}

export function benchParts(m: Materials): Part[] {
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a5233, roughness: 0.8 });
  const seat = metricBox(1.8, 0.06, 0.45, 0, 0.46, 0);
  const back = metricBox(1.8, 0.4, 0.05, 0, 0.75, -0.22);
  const legs = [metricBox(0.06, 0.46, 0.45, -0.8, 0.23, 0), metricBox(0.06, 0.46, 0.45, 0.8, 0.23, 0)];
  return [{ geometry: merge([seat, back]), material: wood }, { geometry: merge(legs), material: m.darkMetal }];
}

export function guardrailParts(m: Materials, length: number): Part[] {
  const rail = metricBox(length, 0.32, 0.06, 0, 0.62, 0);
  const posts: THREE.BufferGeometry[] = [];
  for (let x = -length / 2 + 1; x < length / 2; x += 4) posts.push(metricBox(0.1, 0.75, 0.12, x, 0.37, -0.06));
  return [{ geometry: merge([rail]), material: m.metal }, { geometry: merge(posts), material: m.darkMetal }];
}

export function canopyParts(m: Materials, w: number, d: number, h: number, stripe: THREE.Material): Part[] {
  const top = metricBox(w, 0.7, d, 0, h, 0);
  const band = [metricBox(w + 0.04, 0.32, 0.02, 0, h - 0.05, d / 2 + 0.02), metricBox(w + 0.04, 0.32, 0.02, 0, h - 0.05, -d / 2 - 0.02), metricBox(0.02, 0.32, d + 0.04, w / 2 + 0.02, h - 0.05, 0), metricBox(0.02, 0.32, d + 0.04, -w / 2 - 0.02, h - 0.05, 0)];
  const cols = [-1, 1].flatMap((sx) => [-1, 1].map((sz) => metricBox(0.45, h, 0.45, sx * (w / 2 - 2), h / 2, sz * (d / 2 - 2))));
  return [{ geometry: merge([top, ...cols]), material: m.frame }, { geometry: merge(band), material: stripe }];
}

export function pumpParts(m: Materials, color: THREE.Material): Part[] {
  const island = metricBox(4.2, 0.2, 1.2, 0, 0.1, 0);
  const p1 = metricBox(0.7, 1.7, 0.45, -1, 1.05, 0);
  const p2 = metricBox(0.7, 1.7, 0.45, 1, 1.05, 0);
  return [{ geometry: merge([island]), material: m.concrete }, { geometry: merge([p1, p2]), material: color }];
}

export function fountainParts(m: Materials): Part[] {
  const basin = new THREE.CylinderGeometry(4.2, 4.4, 0.6, 32, 1, true);
  basin.translate(0, 0.3, 0);
  const rim = new THREE.TorusGeometry(4.3, 0.15, 6, 32);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.6, 0);
  const col = new THREE.CylinderGeometry(0.35, 0.5, 2.2, 12);
  col.translate(0, 1.1, 0);
  const water = new THREE.CircleGeometry(4.2, 32);
  water.rotateX(-Math.PI / 2);
  water.translate(0, 0.45, 0);
  return [
    { geometry: merge([basin, rim, col]), material: m.concrete },
    { geometry: merge([water]), material: new THREE.MeshStandardMaterial({ color: 0x2f6f86, roughness: 0.05, metalness: 0.3 }) },
  ];
}

/** Prédio genérico de reserva (somente se o kit comercial estiver ausente). */
export function fallbackBuildingParts(m: Materials, w: number, h: number, d: number): Part[] {
  const body = metricBox(w, h, d, 0, h / 2, 0);
  const bands: THREE.BufferGeometry[] = [];
  for (let y = 3.2; y < h - 1; y += 3.2) bands.push(metricBox(w + 0.04, 1.3, d + 0.04, 0, y - 0.2, 0));
  return [{ geometry: merge([body]), material: m.plaster }, { geometry: merge(bands), material: m.glass }];
}
