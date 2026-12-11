import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Vegetação e rochas procedurais (sem assets externos): araucária, pinheiro e árvore folhosa. */
export type TreeKind = 'araucaria' | 'pinheiro' | 'folhosa';

function colored(g: THREE.BufferGeometry, c: [number, number, number], jitter = 0) {
  const geo = g.index ? g.toNonIndexed() : g;
  geo.deleteAttribute('uv');
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const j = 1 + (Math.sin(i * 12.9898) * 43758.5453 % 1) * jitter;
    col[i * 3] = c[0] * j; col[i * 3 + 1] = c[1] * j; col[i * 3 + 2] = c[2] * j;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

const BARK: [number, number, number] = [0.27, 0.19, 0.13];

export function makeTreeGeometries(): Record<TreeKind, THREE.BufferGeometry> {
  // Araucária: tronco alto e reto, copa em "candelabro" (taças achatadas no topo)
  const a: THREE.BufferGeometry[] = [];
  const trunkA = new THREE.CylinderGeometry(0.22, 0.38, 14, 7); trunkA.translate(0, 7, 0);
  a.push(colored(trunkA, BARK, 0.1));
  for (const [y, r, h] of [[11.2, 2.6, 1.4], [12.9, 3.8, 1.8], [14.4, 4.6, 1.6]] as [number, number, number][]) {
    const bowl = new THREE.ConeGeometry(r, h, 10, 1, true); bowl.rotateX(Math.PI); bowl.translate(0, y, 0);
    a.push(colored(bowl, [0.09, 0.19, 0.07], 0.25));
    const cap = new THREE.CylinderGeometry(r * 0.96, r * 0.8, 0.45, 10); cap.translate(0, y + h / 2 - 0.1, 0);
    a.push(colored(cap, [0.11, 0.23, 0.08], 0.25));
  }
  // Pinheiro: cones empilhados
  const p: THREE.BufferGeometry[] = [];
  const trunkP = new THREE.CylinderGeometry(0.16, 0.3, 4, 6); trunkP.translate(0, 2, 0);
  p.push(colored(trunkP, BARK, 0.1));
  for (const [y, r, h] of [[3.4, 3.0, 6.0], [6.6, 2.3, 5.2], [9.6, 1.5, 4.2]] as [number, number, number][]) {
    const c = new THREE.ConeGeometry(r, h, 9); c.translate(0, y + h / 2, 0);
    p.push(colored(c, [0.07, 0.17, 0.09], 0.3));
  }
  // Folhosa: copa irregular em dois volumes
  const f: THREE.BufferGeometry[] = [];
  const trunkF = new THREE.CylinderGeometry(0.2, 0.34, 4.2, 6); trunkF.translate(0, 2.1, 0);
  f.push(colored(trunkF, BARK, 0.1));
  const b1 = new THREE.IcosahedronGeometry(3.1, 1); b1.scale(1.15, 0.85, 1.1); b1.translate(0, 6.1, 0);
  const b2 = new THREE.IcosahedronGeometry(2.1, 1); b2.translate(1.4, 7.3, -0.6);
  const b3 = new THREE.IcosahedronGeometry(1.9, 1); b3.translate(-1.5, 6.8, 0.9);
  for (const b of [b1, b2, b3]) {
    const pos = b.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = 1 + 0.12 * Math.sin(x * 2.1 + y * 1.7) * Math.cos(z * 1.9);
      pos.setXYZ(i, x * k, y * (0.98 + (k - 1) * 0.5), z * k);
    }
    f.push(colored(b, [0.17, 0.29, 0.1], 0.35));
  }
  const out = {
    araucaria: mergeGeometries(a)!,
    pinheiro: mergeGeometries(p)!,
    folhosa: mergeGeometries(f)!,
  };
  for (const g of Object.values(out)) { g.computeVertexNormals(); g.computeBoundingSphere(); }
  return out;
}

/** Billboards cruzados (distância média) com silhuetas pintadas num atlas procedural. */
export function makeBillboardGeometry() {
  const W = 768, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  const blob = (x: number, y: number, r: number, col: string) => {
    const gr = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, 'rgba(10,30,8,0.95)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  };
  // 0: araucária
  g.fillStyle = '#43301f'; g.fillRect(124, 60, 8, 196);
  for (const [y, w] of [[40, 110], [62, 86], [82, 60]]) { g.fillStyle = '#183814'; g.beginPath(); g.ellipse(128, y, w, 16, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = '#21481a'; g.beginPath(); g.ellipse(128, y - 6, w * 0.92, 9, 0, 0, Math.PI * 2); g.fill(); }
  // 1: pinheiro
  g.fillStyle = '#43301f'; g.fillRect(256 + 124, 200, 8, 56);
  for (const [y, w, h] of [[210, 70, 90], [150, 54, 80], [96, 36, 70]]) { g.fillStyle = '#16351c'; g.beginPath(); g.moveTo(384 - w, y); g.lineTo(384 + w, y); g.lineTo(384, y - h); g.closePath(); g.fill(); }
  // 2: folhosa
  g.fillStyle = '#43301f'; g.fillRect(512 + 122, 150, 10, 106);
  blob(640, 110, 70, '#3d6a26'); blob(600, 130, 46, '#355f22'); blob(682, 128, 48, '#355f22'); blob(640, 70, 46, '#46762b');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.95 });
  const make = (col: number, w: number, h: number) => {
    const planes: THREE.BufferGeometry[] = [];
    for (const rot of [0, Math.PI / 2]) {
      const p = new THREE.PlaneGeometry(w, h);
      p.translate(0, h / 2, 0);
      p.rotateY(rot);
      const uv = p.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) + col) / 3);
      const nr = p.attributes.normal as THREE.BufferAttribute;
      for (let i = 0; i < nr.count; i++) nr.setXYZ(i, 0, 1, 0); // iluminação uniforme (sem lado escuro)
      planes.push(p);
    }
    return mergeGeometries(planes)!;
  };
  return { geos: { araucaria: make(0, 10, 16), pinheiro: make(1, 7.5, 13), folhosa: make(2, 8.5, 9.5) } as Record<TreeKind, THREE.BufferGeometry>, mat };
}

export function makeRockGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = 1 + 0.22 * Math.sin(x * 3.1 + z * 1.3) * Math.cos(y * 2.7) + 0.1 * Math.sin(x * 7.3 + y * 5.1);
    pos.setXYZ(i, x * k, Math.max(-0.4, y * k * 0.85), z * k);
  }
  g.computeVertexNormals();
  return g;
}
