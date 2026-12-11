#!/usr/bin/env node
/**
 * Converte um carro FBX (malha única, materiais por cor) em GLB leve para o navegador.
 * Uso: node --max-old-space-size=3000 scripts/convert-car.mjs entrada.fbx saida.glb [--comprimento=5.01] [--celula=0.012] [--analisar]
 * Etapas: metros + frente em +Z + base em y=0 → separa as 4 rodas pelos materiais de roda →
 * simplificação por agrupamento de vértices (por material) → normais com vincos → GLB.
 */
import fs from 'node:fs';

globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.document = {
  createElementNS: () => ({ style: {}, addEventListener() {}, removeEventListener() {}, setAttribute() {} }),
  createElement: () => ({ getContext: () => null, style: {} }),
};
globalThis.FileReader = class {
  readAsArrayBuffer(b) { b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); this.onload?.({ target: this }); }); }
  readAsDataURL(b) { b.arrayBuffer().then((r) => { this.result = 'data:application/octet-stream;base64,' + Buffer.from(r).toString('base64'); this.onloadend?.(); this.onload?.({ target: this }); }); }
};

const THREE = await import('three');
const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
const { mergeVertices, toCreasedNormals } = await import('three/examples/jsm/utils/BufferGeometryUtils.js');

const [, , inp, out, ...flags] = process.argv;
const opt = Object.fromEntries(flags.map((f) => { const [k, v] = f.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const REAL_LENGTH = Number(opt.comprimento ?? 5.01);
const CELL = Number(opt.celula ?? 0.012); // m
const WHEEL_MATS = /tire|tyre|rim|brake disk|disc/i;

const buf = fs.readFileSync(inp);
const root = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
root.updateMatrixWorld(true);

// ---- triângulos por material, em coordenadas do mundo ----
const groups = new Map(); // nome do material -> { mat, pos: number[] }
root.traverse((o) => {
  if (!o.isMesh) return;
  const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry).clone().applyMatrix4(o.matrixWorld);
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  const grps = g.groups.length ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }];
  const p = g.attributes.position.array;
  for (const gr of grps) {
    const m = mats[gr.materialIndex ?? 0];
    const k = m.name || 'mat';
    if (!groups.has(k)) groups.set(k, { mat: m, pos: [] });
    const dst = groups.get(k).pos;
    for (let i = gr.start * 3; i < (gr.start + gr.count) * 3; i++) dst.push(p[i]);
  }
});
let total = 0;
for (const [k, v] of groups) { total += v.pos.length / 9; if (opt.analisar) console.log(k, Math.round(v.pos.length / 9)); }
console.log(`entrada: ${Math.round(total)} triângulos, ${groups.size} materiais`);

// ---- escala, frente (+Z pelos faróis) e base ----
const all = new THREE.Box3();
for (const v of groups.values()) for (let i = 0; i < v.pos.length; i += 3) all.expandByPoint(new THREE.Vector3(v.pos[i], v.pos[i + 1], v.pos[i + 2]));
const size = all.getSize(new THREE.Vector3());
const longX = size.x > size.z;
const head = [...groups.entries()].find(([k]) => /headlights_emission|headlight/i.test(k));
let headZ = 0;
if (head) { let s = 0; for (let i = 0; i < head[1].pos.length; i += 3) s += longX ? head[1].pos[i] : head[1].pos[i + 2]; headZ = s / (head[1].pos.length / 3); }
const ctr = all.getCenter(new THREE.Vector3());
const scale = REAL_LENGTH / Math.max(size.x, size.z);
const flip = (longX ? headZ - ctr.x : headZ - ctr.z) < 0 ? -1 : 1;
const xf = (x, y, z) => {
  let lx = x - ctr.x, lz = z - ctr.z;
  if (longX) [lx, lz] = [-lz, lx];
  return [lx * scale * flip, (y - all.min.y) * scale, lz * scale * flip];
};
for (const v of groups.values()) for (let i = 0; i < v.pos.length; i += 3) { const r = xf(v.pos[i], v.pos[i + 1], v.pos[i + 2]); v.pos[i] = r[0]; v.pos[i + 1] = r[1]; v.pos[i + 2] = r[2]; }

// ---- simplificação por agrupamento de vértices ----
function cluster(pos, cell) {
  const map = new Map();
  const sums = [];
  const ids = new Int32Array(pos.length / 3);
  for (let i = 0, v = 0; i < pos.length; i += 3, v++) {
    const k = `${Math.round(pos[i] / cell)},${Math.round(pos[i + 1] / cell)},${Math.round(pos[i + 2] / cell)}`;
    let id = map.get(k);
    if (id === undefined) { id = sums.length / 4; map.set(k, id); sums.push(0, 0, 0, 0); }
    sums[id * 4] += pos[i]; sums[id * 4 + 1] += pos[i + 1]; sums[id * 4 + 2] += pos[i + 2]; sums[id * 4 + 3]++;
    ids[v] = id;
  }
  const seen = new Set();
  const outPos = [];
  for (let t = 0; t < ids.length; t += 3) {
    const a = ids[t], b = ids[t + 1], c = ids[t + 2];
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(',') + (((b - a) * (c - a)) > 0 ? '+' : '-');
    if (seen.has(key)) continue;
    seen.add(key);
    for (const id of [a, b, c]) outPos.push(sums[id * 4] / sums[id * 4 + 3], sums[id * 4 + 1] / sums[id * 4 + 3], sums[id * 4 + 2] / sums[id * 4 + 3]);
  }
  return outPos;
}
function build(pos) {
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g = toCreasedNormals(g, THREE.MathUtils.degToRad(35));
  return mergeVertices(g, 1e-5);
}

// ---- materiais PBR por nome ----
function material(name, src) {
  const n = name.toLowerCase();
  const p = (o) => new THREE.MeshStandardMaterial({ name, ...o });
  if (/car paint/.test(n)) return p({ color: 0x1a1d22, metalness: 0.65, roughness: 0.28 });
  if (/carbon/.test(n)) return p({ color: 0x1b1b1d, metalness: 0.35, roughness: 0.38 });
  if (/tail.*emission/.test(n)) return p({ color: 0x400000, emissive: 0xff1a1a, emissiveIntensity: 0.4, roughness: 0.3 });
  if (/glass tail/.test(n)) return p({ color: 0x7a0b0b, metalness: 0.2, roughness: 0.08, transparent: true, opacity: 0.6 });
  if (/emiss/.test(n)) return p({ color: 0xdddddd, emissive: 0xfff3e0, emissiveIntensity: 0.25, roughness: 0.2 });
  if (/glass|black glass/.test(n)) return p({ color: /black/.test(n) ? 0x050608 : 0x1b2530, metalness: 0.4, roughness: 0.04, transparent: true, opacity: /black/.test(n) ? 0.92 : 0.5 });
  if (/mirror|glossy headlights|headlights_grey/.test(n)) return p({ color: 0xc8ccd2, metalness: 1, roughness: 0.08 });
  if (/red metal/.test(n)) return p({ color: 0xb3121a, metalness: 0.5, roughness: 0.35 });
  if (/tire/.test(n)) return p({ color: 0x141414, metalness: 0, roughness: 0.88 });
  if (/rim/.test(n)) return p({ color: 0x8d9198, metalness: 0.9, roughness: 0.25 });
  if (/brake disk/.test(n)) return p({ color: 0x3a3c40, metalness: 0.8, roughness: 0.45 });
  if (/black metal/.test(n)) return p({ color: 0x111215, metalness: 0.7, roughness: 0.35 });
  if (/matte/.test(n)) return p({ color: 0x0c0c0d, metalness: 0.1, roughness: 0.75 });
  return p({ color: src.color ?? 0x808080, metalness: 0.3, roughness: 0.5 });
}

const outRoot = new THREE.Group();
outRoot.name = 'car';
const body = new THREE.Group();
body.name = 'body';
outRoot.add(body);
const wheelTris = { 'wheel-front-left': new Map(), 'wheel-front-right': new Map(), 'wheel-back-left': new Map(), 'wheel-back-right': new Map() };
let outTris = 0;
for (const [name, { mat, pos }] of groups) {
  if (WHEEL_MATS.test(name)) {
    for (let i = 0; i < pos.length; i += 9) {
      const cx = (pos[i] + pos[i + 3] + pos[i + 6]) / 3, cz = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
      const key = `wheel-${cz > 0 ? 'front' : 'back'}-${cx > 0 ? 'left' : 'right'}`;
      const m = wheelTris[key];
      if (!m.has(name)) m.set(name, []);
      const arr = m.get(name);
      for (let j = 0; j < 9; j++) arr.push(pos[i + j]);
    }
    continue;
  }
  const cell = /emission|glass|mirror|headlights/i.test(name) ? CELL * 0.7 : CELL;
  const simp = cluster(pos, cell);
  outTris += simp.length / 9;
  const mesh = new THREE.Mesh(build(simp), material(name, mat));
  mesh.name = `body-${name}`;
  body.add(mesh);
}
for (const [key, byMat] of Object.entries(wheelTris)) {
  if (!byMat.size) continue;
  const node = new THREE.Group();
  node.name = key;
  const box = new THREE.Box3();
  const tire = [...byMat.entries()].find(([k]) => /tire/i.test(k))?.[1] ?? [...byMat.values()][0];
  for (let i = 0; i < tire.length; i += 3) box.expandByPoint(new THREE.Vector3(tire[i], tire[i + 1], tire[i + 2]));
  const c = box.getCenter(new THREE.Vector3());
  node.position.copy(c);
  for (const [name, pos] of byMat) {
    for (let i = 0; i < pos.length; i += 3) { pos[i] -= c.x; pos[i + 1] -= c.y; pos[i + 2] -= c.z; }
    const simp = cluster(pos, CELL * 0.6);
    outTris += simp.length / 9;
    node.add(new THREE.Mesh(build(simp), material(name, groups.get(name).mat)));
  }
  outRoot.add(node);
  console.log(`${key}: centro ${c.toArray().map((v) => v.toFixed(3)).join(', ')}  raio ${(box.getSize(new THREE.Vector3()).y / 2).toFixed(3)}`);
}
console.log(`saída: ${Math.round(outTris)} triângulos (célula ${CELL} m), escala ${scale.toFixed(5)}, frente ${flip > 0 ? '+' : '-'}${longX ? 'X' : 'Z'}`);
const glb = await new GLTFExporter().parseAsync(outRoot, { binary: true });
fs.writeFileSync(out, Buffer.from(glb));
console.log(`GLB: ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
