import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUP_STATIC, type Physics } from '../../physics/physics';
import type { Materials } from '../materials';
import { SignAtlas, SignBuilder } from '../signs';
import { houseParts, HOUSE_VARIANTS, benchParts, canopyParts, pumpParts, WALL_COLORS } from '../props';
import { metricBox } from '../batcher';
import type { Part } from '../batcher';
import { bridges, worldHeight, type Road, type World } from './world';
import { fbm, simplex } from './noise';
import type { ColliderStreamer } from './stream';

let STREAM: ColliderStreamer | null = null;
export function setStreamer(s: ColliderStreamer) { STREAM = s; }

/**
 * Cenário construído sobre o mundo aberto: faixas de rolamento (splines), sinalização horizontal,
 * acostamentos, defensa central (New Jersey), guardrails nos aterros e precipícios, pontes, água,
 * mirantes, posto, vila, fazenda, plantações, placas e montanhas no horizonte.
 */
export interface SceneryResult { group: THREE.Group; colliders: number; update: (dt: number) => void }

const right = (r: Road, i: number) => [-r.tz[i], r.tx[i]] as const; // direita do sentido de percurso

/** Colisor estático pequeno: registrado no streamer (só existe perto do carro). */
function col(physics: Physics, desc: RAPIER.ColliderDesc, surface: 'asphalt' | 'concrete' | 'map' | 'gravel' | 'dirt' = 'map') {
  const t = desc.translation;
  if (STREAM) { STREAM.add(t.x, t.z, () => desc, surface); return; }
  const c = physics.world.createCollider(desc.setCollisionGroups(GROUP_STATIC), physics.ground);
  physics.surfaceOf.set(c.handle, surface);
}

/** Caixa orientada (yaw) estática. */
function boxCol(physics: Physics, x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw: number) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  col(physics, RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.5), 'concrete');
}

// ======================================================================= sinalização horizontal
function markingTexture(kind: 'rodovia' | 'serra', width: number) {
  const W = 1024, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  const X = (m: number) => (m / width) * W;
  const line = (m: number, w: number, color: string, dash = false) => {
    g.fillStyle = color;
    if (dash) g.fillRect(X(m - w / 2), 0, Math.max(2, X(w)), H / 3); // 4 m traço / 8 m vazio
    else g.fillRect(X(m - w / 2), 0, Math.max(2, X(w)), H);
  };
  const white = 'rgba(236,236,230,0.95)', yellow = 'rgba(232,184,30,0.95)';
  if (kind === 'rodovia') {
    line(2.8, 0.15, white); line(6.4, 0.15, white, true); line(10.0, 0.12, yellow);
    line(14.8, 0.12, yellow); line(18.4, 0.15, white, true); line(22.0, 0.15, white);
    // zebrado do canteiro central
    g.fillStyle = 'rgba(232,184,30,0.55)';
    for (let k = 0; k < 4; k++) { g.save(); g.translate(X(10.8), (k * H) / 4); g.transform(1, 0, 0.9, 1, 0, 0); g.fillRect(0, 0, X(3.2) * 0.35, H / 10); g.restore(); }
  } else {
    line(0.6, 0.12, white); line(width - 0.6, 0.12, white);
    line(width / 2 - 0.15, 0.1, yellow); line(width / 2 + 0.15, 0.1, yellow);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

// ======================================================================= estradas
export function buildRoads(w: World, mats: Materials, physics: Physics): { group: THREE.Group; colliders: number } {
  const group = new THREE.Group();
  group.name = 'estradas';
  let colliders = 0;
  const shoulderMat = mats.gravel;
  const marks: Record<string, THREE.MeshStandardMaterial> = {
    rodovia: new THREE.MeshStandardMaterial({ map: markingTexture('rodovia', 24.8), transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }),
    serra: new THREE.MeshStandardMaterial({ map: markingTexture('serra', 9.2), transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }),
  };
  const barrierMat = new THREE.MeshStandardMaterial({ color: 0xc9c6bf, roughness: 0.85, side: THREE.DoubleSide });
  const railPosts: THREE.Matrix4[] = [];

  for (const r of w.roads) {
    const surfMat = r.surface === 'asphalt' ? mats.asphalt : r.surface === 'dirt' ? mats.dirt : mats.gravel;
    const PIECE = 80;
    for (let a = 0; a < r.n - 1; a += PIECE) {
      const b = Math.min(r.n - 1, a + PIECE);
      const cnt = b - a + 1;
      // faixa de rolamento + aventais laterais (escondem a emenda com o terreno)
      const pos = new Float32Array(cnt * 2 * 3), uv = new Float32Array(cnt * 2 * 2);
      const apos = new Float32Array(cnt * 4 * 3), auv = new Float32Array(cnt * 4 * 2);
      const mpos = new Float32Array(cnt * 2 * 3), muv = new Float32Array(cnt * 2 * 2);
      for (let k = 0; k < cnt; k++) {
        const i = a + k;
        const [rx, rz] = right(r, i);
        const x = r.px[i], z = r.pz[i], y = r.py[i];
        const L = [x - rx * r.half, z - rz * r.half], R = [x + rx * r.half, z + rz * r.half];
        pos.set([L[0], y, L[1], R[0], y, R[1]], k * 6);
        uv.set([-r.half, r.s[i], r.half, r.s[i]], k * 4);
        const ap = 1.8, ad = r.bridge[i] ? 0 : 0.32;
        apos.set([x - rx * (r.half + ap), y - ad, z - rz * (r.half + ap), L[0], y - 0.01, L[1], R[0], y - 0.01, R[1], x + rx * (r.half + ap), y - ad, z + rz * (r.half + ap)], k * 12);
        auv.set([0, r.s[i] * 0.5, 1, r.s[i] * 0.5, 0, r.s[i] * 0.5, 1, r.s[i] * 0.5], k * 8);
        mpos.set([L[0], y + 0.012, L[1], R[0], y + 0.012, R[1]], k * 6);
        muv.set([0, r.s[i] / 12, 1, r.s[i] / 12], k * 4);
      }
      const idx: number[] = [], aidx: number[] = [];
      for (let k = 0; k < cnt - 1; k++) {
        const p = k * 2, q = p + 2;
        idx.push(p, p + 1, q, p + 1, q + 1, q); // normal para cima
        const A = k * 4, B = A + 4;
        aidx.push(A, A + 1, B, A + 1, B + 1, B, A + 2, A + 3, B + 2, A + 3, B + 3, B + 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, surfMat);
      m.receiveShadow = true;
      group.add(m);
      const ag = new THREE.BufferGeometry();
      ag.setAttribute('position', new THREE.BufferAttribute(apos, 3));
      ag.setAttribute('uv', new THREE.BufferAttribute(auv, 2));
      ag.setIndex(aidx);
      ag.computeVertexNormals();
      const am = new THREE.Mesh(ag, shoulderMat);
      am.receiveShadow = true;
      group.add(am);
      if (r.kind === 'rodovia' || r.kind === 'serra') {
        const mg = new THREE.BufferGeometry();
        mg.setAttribute('position', new THREE.BufferAttribute(mpos, 3));
        mg.setAttribute('uv', new THREE.BufferAttribute(muv, 2));
        mg.setIndex(idx);
        mg.computeVertexNormals();
        const mm = new THREE.Mesh(mg, marks[r.kind]);
        mm.renderOrder = 1;
        group.add(mm);
      }
      // colisor da pista (trimesh exato da superfície)
      const c = physics.world.createCollider(RAPIER.ColliderDesc.trimesh(pos, new Uint32Array(idx)).setCollisionGroups(GROUP_STATIC).setFriction(0.9), physics.ground);
      physics.surfaceOf.set(c.handle, r.surface === 'asphalt' ? 'asphalt' : r.surface);
      colliders++;
    }

    // ---------- defensa central (New Jersey) da rodovia ----------
    if (r.kind === 'rodovia') {
      const prof = [[-0.3, 0], [-0.2, 0.08], [-0.1, 0.32], [-0.08, 0.81], [0.08, 0.81], [0.1, 0.32], [0.2, 0.08], [0.3, 0]];
      const verts: number[] = [];
      const ind: number[] = [];
      let cnt = 0;
      const S = (i: number) => r.s[i];
      for (let i = 0; i < r.n; i++) {
        if (S(i) < 70 || S(i) > r.s[r.n - 1] - 70) continue;
        const [rx, rz] = right(r, i);
        for (const [u, h] of prof) verts.push(r.px[i] + rx * u, r.py[i] + h, r.pz[i] + rz * u);
        if (cnt > 0) {
          const A = (cnt - 1) * prof.length, B = cnt * prof.length;
          for (let k = 0; k < prof.length - 1; k++) ind.push(A + k, B + k, A + k + 1, A + k + 1, B + k, B + k + 1);
        }
        cnt++;
        if (i % 4 === 0 && i + 4 < r.n) {
          const j = i + 4;
          const mx = (r.px[i] + r.px[j]) / 2, mz = (r.pz[i] + r.pz[j]) / 2, my = (r.py[i] + r.py[j]) / 2;
          const len = Math.hypot(r.px[j] - r.px[i], r.pz[j] - r.pz[i]);
          boxCol(physics, mx, my + 0.45, mz, 0.22, 0.45, len / 2 + 0.2, Math.atan2(r.px[j] - r.px[i], r.pz[j] - r.pz[i]));
          colliders++;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      g.setIndex(ind);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, barrierMat);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }

    // ---------- guardrails onde há queda lateral (aterros, precipícios da serra) ----------
    if (r.kind === 'rodovia' || r.kind === 'serra') {
      for (const side of [-1, 1]) {
        let run: number[] = [];
        const flush = () => {
          if (run.length >= 4) colliders += railRun(group, physics, r, run, side, mats, railPosts);
          run = [];
        };
        for (let i = 0; i < r.n; i++) {
          const [rx, rz] = right(r, i);
          const off = r.half + 5;
          const hSide = worldHeight(r.px[i] + rx * off * side, r.pz[i] + rz * off * side);
          const need = !r.bridge[i] && r.py[i] - hSide > 1.6;
          if (need) run.push(i); else flush();
        }
        flush();
      }
    }
  }
  // postes dos guardrails (instanciados)
  if (railPosts.length) {
    const post = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 0.8, 0.14), mats.darkMetal, railPosts.length);
    railPosts.forEach((m, i) => post.setMatrixAt(i, m));
    post.computeBoundingSphere();
    group.add(post);
  }

  // ---------- pontes ----------
  for (const b of bridges()) colliders += buildBridge(group, physics, b.road, b.i0, b.i1, mats);
  return { group, colliders };
}

function railRun(group: THREE.Group, physics: Physics, r: Road, run: number[], side: number, mats: Materials, posts: THREE.Matrix4[]) {
  const off = r.half + 0.55;
  const verts: number[] = [];
  const ind: number[] = [];
  let n = 0;
  let cols = 0;
  for (let k = 0; k < run.length; k++) {
    const i = run[k];
    const [rx, rz] = right(r, i);
    const x = r.px[i] + rx * off * side, z = r.pz[i] + rz * off * side, y = r.py[i];
    verts.push(x, y + 0.48, z, x, y + 0.8, z);
    if (n > 0) { const A = (n - 1) * 2, B = n * 2; ind.push(A, B, A + 1, A + 1, B, B + 1); }
    n++;
    if (k % 2 === 0) posts.push(new THREE.Matrix4().makeRotationY(Math.atan2(r.tx[i], r.tz[i])).setPosition(x + rx * side * 0.08, y + 0.4, z + rz * side * 0.08));
    if (k % 3 === 0 && k + 3 < run.length) {
      const j = run[k + 3];
      const xj = r.px[j] + -r.tz[j] * off * side, zj = r.pz[j] + r.tx[j] * off * side;
      const len = Math.hypot(xj - x, zj - z);
      boxCol(physics, (x + xj) / 2, (y + r.py[j]) / 2 + 0.55, (z + zj) / 2, 0.08, 0.55, len / 2 + 0.15, Math.atan2(xj - x, zj - z));
      cols++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(ind);
  g.computeVertexNormals();
  const mat = (mats.metal as THREE.MeshStandardMaterial).clone();
  mat.side = THREE.DoubleSide;
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  group.add(m);
  return cols;
}

function buildBridge(group: THREE.Group, physics: Physics, r: Road, i0: number, i1: number, mats: Materials) {
  const a = Math.max(0, i0 - 4), b = Math.min(r.n - 1, i1 + 4);
  const deck: number[] = [];
  const ind: number[] = [];
  const thick = 1.3;
  let n = 0;
  for (let i = a; i <= b; i++) {
    const [rx, rz] = right(r, i);
    const x = r.px[i], z = r.pz[i], y = r.py[i];
    const h = r.half + 0.6;
    // perfil: lateral esquerda (topo→base), fundo, lateral direita
    deck.push(x - rx * h, y + 0.02, z - rz * h, x - rx * h, y - thick, z - rz * h, x + rx * h, y - thick, z + rz * h, x + rx * h, y + 0.02, z + rz * h);
    if (n > 0) { const A = (n - 1) * 4, B = n * 4; for (let k = 0; k < 3; k++) ind.push(A + k, B + k, A + k + 1, A + k + 1, B + k, B + k + 1); }
    n++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(deck, 3));
  g.setIndex(ind);
  g.computeVertexNormals();
  const concrete = (mats.concrete as THREE.MeshStandardMaterial).clone();
  concrete.side = THREE.DoubleSide;
  const m = new THREE.Mesh(g, concrete);
  m.castShadow = m.receiveShadow = true;
  group.add(m);
  // guarda-corpos de concreto e pilares
  let cols = 0;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = a; i < b; i += 3) {
    const j = Math.min(b, i + 3);
    const yaw = Math.atan2(r.px[j] - r.px[i], r.pz[j] - r.pz[i]);
    const len = Math.hypot(r.px[j] - r.px[i], r.pz[j] - r.pz[i]);
    for (const side of [-1, 1]) {
      const [rx, rz] = right(r, i);
      const cx = (r.px[i] + r.px[j]) / 2 + rx * side * (r.half + 0.35), cz = (r.pz[i] + r.pz[j]) / 2 + rz * side * (r.half + 0.35), cy = (r.py[i] + r.py[j]) / 2;
      const p = metricBox(0.3, 1.0, len + 0.05, 0, 0.5, 0);
      p.rotateY(yaw); p.translate(cx, cy, cz);
      parts.push(p);
      boxCol(physics, cx, cy + 0.5, cz, 0.15, 0.5, len / 2, yaw); cols++;
    }
  }
  for (let i = a + 4; i < b - 2; i += 9) {
    const [rx, rz] = right(r, i);
    for (const side of [-0.55, 0.55]) {
      const x = r.px[i] + rx * side * r.half, z = r.pz[i] + rz * side * r.half;
      const top = r.py[i] - thick, bottom = worldHeight(x, z) - 2;
      if (top - bottom < 1) continue;
      const p = new THREE.CylinderGeometry(0.7, 0.8, top - bottom, 12);
      p.translate(x, (top + bottom) / 2, z);
      parts.push(p);
      col(physics, RAPIER.ColliderDesc.cylinder((top - bottom) / 2, 0.75).setTranslation(x, (top + bottom) / 2, z), 'concrete'); cols++;
    }
  }
  if (parts.length) {
    const pm = new THREE.Mesh(mergeGeometries(parts.map((p) => p.index ? p.toNonIndexed() : p).map((p) => { p.deleteAttribute('uv'); return p; }))!, mats.concrete);
    pm.castShadow = pm.receiveShadow = true;
    group.add(pm);
  }
  return cols;
}

// ======================================================================= água
export function buildWater(w: World): { group: THREE.Group; update: (dt: number) => void } {
  const group = new THREE.Group();
  group.name = 'agua';
  const nm = waterNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0x1f4c58, roughness: 0.08, metalness: 0.15, normalMap: nm, normalScale: new THREE.Vector2(0.35, 0.35), transparent: true, opacity: 0.9, envMapIntensity: 1.2 });
  // rio
  const rv = w.river;
  const pos: number[] = [], uv: number[] = [], ind: number[] = [];
  for (let i = 0; i < rv.n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(rv.n - 1, i + 1);
    let tx = rv.px[b] - rv.px[a], tz = rv.pz[b] - rv.pz[a];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    const rx = -tz, rz = tx, h = rv.half[i] + 2.5;
    pos.push(rv.px[i] - rx * h, rv.level[i], rv.pz[i] - rz * h, rv.px[i] + rx * h, rv.level[i], rv.pz[i] + rz * h);
    uv.push(0, rv.s[i] / 20, h / 10, rv.s[i] / 20);
    if (i > 0) { const A = (i - 1) * 2, B = i * 2; ind.push(A, A + 1, B, A + 1, B + 1, B); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(ind);
  g.computeVertexNormals();
  group.add(new THREE.Mesh(g, mat));
  // lago
  const L = w.lake;
  const lg = new THREE.CircleGeometry(1, 96);
  lg.rotateX(-Math.PI / 2);
  lg.scale(L.rx * 1.06, 1, L.rz * 1.06);
  lg.rotateY(-L.rot);
  lg.translate(L.x, L.level, L.z);
  const luv = lg.attributes.uv as THREE.BufferAttribute;
  const lp = lg.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < luv.count; i++) luv.setXY(i, lp.getX(i) / 25, lp.getZ(i) / 25);
  group.add(new THREE.Mesh(lg, mat));
  for (const m of group.children as THREE.Mesh[]) m.receiveShadow = true;
  let t = 0;
  return { group, update: (dt) => { t += dt; nm.offset.set(t * 0.012, t * 0.02); } };
}

function waterNormals() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const img = g.createImageData(s, s);
  const H = (x: number, y: number) => {
    const u = (x / s) * Math.PI * 2, v = (y / s) * Math.PI * 2;
    return simplex(Math.cos(u) * 3, Math.sin(u) * 3 + Math.cos(v) * 3) * 0.6 + simplex(Math.cos(u) * 9 + Math.sin(v) * 9, Math.sin(u) * 9) * 0.4;
  };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const dx = H(x + 1, y) - H(x - 1, y), dy = H(x, y + 1) - H(x, y - 1);
    const k = (y * s + x) * 4;
    img.data[k] = 128 - dx * 300; img.data[k + 1] = 128 - dy * 300; img.data[k + 2] = 255; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// ======================================================================= mirantes, posto, vila, fazenda, plantações, placas
function place(group: THREE.Group, parts: Part[], x: number, y: number, z: number, yaw: number, tint?: string) {
  for (const p of parts) {
    let mat = p.material;
    if (tint && (mat as THREE.MeshStandardMaterial).color) { mat = (mat as THREE.MeshStandardMaterial).clone(); (mat as THREE.MeshStandardMaterial).color.set(tint); }
    const m = new THREE.Mesh(p.geometry, mat);
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }
}

export function buildFeatures(w: World, mats: Materials, physics: Physics): THREE.Group {
  const group = new THREE.Group();
  group.name = 'pontos-de-interesse';
  const atlas = new SignAtlas(1024);
  const signs = new SignBuilder(atlas);
  const pad = (p: World['pads'][number], mat: THREE.Material) => {
    const g = new THREE.PlaneGeometry(p.rx * 2, p.rz * 2);
    g.rotateX(-Math.PI / 2);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * p.rx * 2, uv.getY(i) * p.rz * 2);
    const m = new THREE.Mesh(g, mat);
    m.position.set(p.x, p.y + 0.005, p.z);
    m.rotation.y = p.yaw;
    m.receiveShadow = true;
    group.add(m);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw);
    const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(p.rx, 0.5, p.rz).setTranslation(p.x, p.y - 0.495, p.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(GROUP_STATIC), physics.ground);
    physics.surfaceOf.set(c.handle, p.kind === 'vila' || p.kind === 'fazenda' ? 'gravel' : 'asphalt');
  };
  const local = (p: World['pads'][number], lx: number, lz: number) => {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    return [p.x + lx * c + lz * s, p.z - lx * s + lz * c] as const;
  };
  for (const p of w.pads) {
    if (p.kind === 'mirante') {
      pad(p, mats.concrete);
      // guarda-corpo em todo o perímetro voltado ao vale (lado oposto à estrada)
      const posts: THREE.BufferGeometry[] = [];
      for (const lz of [-p.rz, p.rz]) for (let lx = -p.rx; lx <= p.rx; lx += 2) {
        const [x, z] = local(p, lx, lz);
        const b = metricBox(0.08, 1.05, 0.08, 0, 0.52, 0); b.translate(x, p.y, z); posts.push(b);
      }
      for (const lz of [-p.rz, p.rz]) {
        const [x, z] = local(p, 0, lz);
        const rail = metricBox(p.rx * 2, 0.07, 0.07, 0, 1.02, 0); rail.rotateY(p.yaw); rail.translate(x, p.y, z); posts.push(rail);
        const yaw = p.yaw;
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        col(physics, RAPIER.ColliderDesc.cuboid(p.rx, 0.55, 0.06).setTranslation(x, p.y + 0.55, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }), 'concrete');
      }
      const rm = new THREE.Mesh(mergeGeometries(posts.map((g) => { g.deleteAttribute('uv'); return g; }))!, mats.darkMetal);
      rm.castShadow = true;
      group.add(rm);
      for (const lx of [-p.rx * 0.5, p.rx * 0.5]) { const [x, z] = local(p, lx, 0); place(group, benchParts(mats), x, p.y, z, p.yaw); }
      const r = atlas.board(`m-${p.name}`, [p.name.toUpperCase().replace(' DA ', ' DA\n').split('\n')[0], p.name.includes('Ventos') ? 'SERRA DOS VENTOS' : 'VALE NORTE'], '#6b3d12', '#f5ead2', 768, 192);
      const [sx, sz] = local(p, -p.rx + 1, 0);
      signs.panel(r, sx, p.y + 2.2, sz, p.yaw + Math.PI / 2, 1.1);
      signs.pole(sx, sz, p.y, 1.7, 0.05);
    } else if (p.kind === 'posto') {
      pad(p, mats.concrete);
      const stripe = new THREE.MeshStandardMaterial({ color: 0x1b8f3a, roughness: 0.5, emissive: 0x0a3a16, emissiveIntensity: 0.4 });
      const [cx, cz] = local(p, -6, 0);
      place(group, canopyParts(mats, 22, 14, 5.4, stripe), cx, p.y, cz, p.yaw);
      for (const lz of [-3.5, 3.5]) { const [x, z] = local(p, -6, lz); place(group, pumpParts(mats, stripe), x, p.y, z, p.yaw + Math.PI / 2); }
      for (const [lx, lz] of [[-15, -5], [-15, 5], [3, -5], [3, 5]]) { const [x, z] = local(p, lx, lz); col(physics, RAPIER.ColliderDesc.cuboid(0.25, 2.7, 0.25).setTranslation(x, p.y + 2.7, z), 'concrete'); }
      const [shx, shz] = local(p, 24, 0);
      place(group, [{ geometry: metricBox(12, 4, 9, 0, 2, 0), material: mats.plaster }, { geometry: metricBox(12.6, 0.4, 9.6, 0, 4.2, 0), material: stripe }], shx, p.y, shz, p.yaw);
      boxCol(physics, shx, p.y + 2, shz, 6, 2, 4.5, p.yaw);
      const r = atlas.board('posto', ['POSTO SERRA AZUL', 'COMBUSTÍVEL • LOJA • DESCANSO'], '#1b8f3a', '#ffffff', 768, 192);
      const [px, pz] = local(p, -p.rx + 3, -p.rz + 1);
      signs.panel(r, px, p.y + 6.5, pz, p.yaw - Math.PI / 2 + Math.PI, 2.2);
      signs.pole(px, pz, p.y, 5.4, 0.12);
    } else if (p.kind === 'vila') {
      pad(p, mats.gravel);
      const ring = [[-28, -18], [-10, -24], [10, -24], [28, -18], [-30, 14], [-12, 22], [12, 22], [30, 14]];
      ring.forEach(([lx, lz], k) => {
        const [x, z] = local(p, lx * 1.25, lz * 1.25);
        const yaw = Math.atan2(p.x - x, p.z - z);
        const y = worldHeight(x, z);
        place(group, houseParts(mats, HOUSE_VARIANTS[k % HOUSE_VARIANTS.length]), x, y, z, yaw, WALL_COLORS[k % WALL_COLORS.length]);
        boxCol(physics, x, y + 1.5, z, 4.6, 1.5, 4.6, yaw);
      });
      // capela
      const [cx, cz] = local(p, 0, -6);
      const capela: Part[] = [
        { geometry: metricBox(8, 6, 13, 0, 3, 0), material: mats.plaster },
        { geometry: metricBox(3, 11, 3, 0, 5.5, 7), material: mats.plaster },
        { geometry: (() => { const g = new THREE.ConeGeometry(2.3, 3, 4); g.rotateY(Math.PI / 4); g.translate(0, 12.5, 7); return g; })(), material: mats.roof },
        { geometry: (() => { const g = new THREE.CylinderGeometry(0.01, 6.2, 3, 4, 1); g.rotateY(Math.PI / 4); g.scale(0.9, 1, 1.5); g.translate(0, 7.5, 0); return g; })(), material: mats.roof },
      ];
      place(group, capela, cx, p.y, cz, p.yaw + Math.PI);
      boxCol(physics, cx, p.y + 3, cz, 4, 3, 7.5, p.yaw);
      const r = atlas.board('vila', ['VILA SANTA CLARA'], '#0b4ea2', '#ffffff', 640, 128);
      const [sx, sz] = local(p, -p.rx - 4, p.rz + 4);
      signs.panel(r, sx, p.y + 2.4, sz, p.yaw, 0.9);
      signs.pole(sx, sz, p.y, 2, 0.05);
    } else if (p.kind === 'fazenda') {
      pad(p, mats.gravel);
      const red = new THREE.MeshStandardMaterial({ color: 0x8e2b1f, roughness: 0.85 });
      const [bx, bz] = local(p, -12, -6);
      place(group, [{ geometry: metricBox(14, 7, 20, 0, 3.5, 0), material: red }, { geometry: (() => { const g = new THREE.CylinderGeometry(0.01, 8.2, 3.4, 4, 1); g.rotateY(Math.PI / 4); g.scale(1, 1, 1.45); g.translate(0, 8.7, 0); return g; })(), material: mats.darkMetal }], bx, p.y, bz, p.yaw);
      boxCol(physics, bx, p.y + 3.5, bz, 7, 3.5, 10, p.yaw);
      for (const lx of [8, 13]) {
        const [sx, sz] = local(p, lx, -14);
        place(group, [{ geometry: (() => { const g = new THREE.CylinderGeometry(2.4, 2.4, 13, 18); g.translate(0, 6.5, 0); return g; })(), material: mats.metal }, { geometry: (() => { const g = new THREE.ConeGeometry(2.5, 1.6, 18); g.translate(0, 13.8, 0); return g; })(), material: mats.metal }], sx, p.y, sz, 0);
        col(physics, RAPIER.ColliderDesc.cylinder(6.5, 2.4).setTranslation(sx, p.y + 6.5, sz), 'concrete');
      }
      const [hx, hz] = local(p, 12, 10);
      place(group, houseParts(mats, HOUSE_VARIANTS[1]), hx, p.y, hz, p.yaw + Math.PI, '#f1dca0');
      boxCol(physics, hx, p.y + 1.5, hz, 5.3, 1.5, 4.3, p.yaw);
      const r = atlas.board('fazenda', ['FAZENDA RIO CLARO'], '#5a3a1a', '#f3e6c8', 640, 128);
      const [sx, sz] = local(p, -p.rx - 3, 0);
      signs.panel(r, sx, p.y + 2.2, sz, p.yaw - Math.PI / 2, 0.9);
      signs.pole(sx, sz, p.y, 1.8, 0.06);
    }
  }

  // ---------- plantações (malha sobre o relevo, fileiras) ----------
  const cropTex = [cropTexture('#5d7f2a', '#6b4b2e'), cropTexture('#8f9a35', '#6f5233'), cropTexture('#3f6d27', '#57412a')];
  for (const f of w.fields) {
    const nx = Math.ceil(f.w / 4), nz = Math.ceil(f.d / 4);
    const g = new THREE.PlaneGeometry(f.w, f.d, nx, nz);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i), lz = pos.getZ(i);
      const x = f.x + lx * c + lz * s, z = f.z - lx * s + lz * c;
      pos.setXYZ(i, x, worldHeight(x, z) + 0.05, z);
    }
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * f.w / 6, uv.getY(i) * f.d / 6);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: cropTex[f.crop % 3], roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1 }));
    m.receiveShadow = true;
    group.add(m);
  }

  // ---------- placas de rodovia ----------
  const hw = w.roads[0];
  const speed = atlas.board('vel110', ['110', 'km/h'], '#ffffff', '#111111', 256, 256, 'bold 110px Helvetica, Arial, sans-serif');
  const nameR = atlas.board('rodnome', ['ROD. DAS ARAUCÁRIAS'], '#0b6b3a', '#ffffff', 768, 128);
  for (let i = 30; i < hw.n; i += 330) {
    const [rx, rz] = right(hw, i);
    const x = hw.px[i] + rx * (hw.half + 1.4), z = hw.pz[i] + rz * (hw.half + 1.4);
    const yaw = Math.atan2(-hw.tx[i], -hw.tz[i]);
    signs.panel(i % 660 === 30 ? nameR : speed, x, hw.py[i] + 2.4, z, yaw, i % 660 === 30 ? 1.0 : 1.2);
    signs.pole(x, z, hw.py[i], 2.0, 0.06);
  }
  const serra = w.roads[1];
  const warn = atlas.board('serra-aviso', ['SERRA DOS VENTOS', 'CURVAS SINUOSAS • USE FREIO MOTOR'], '#f2c014', '#111111', 896, 192);
  for (const i of [20, serra.n - 60]) {
    const [rx, rz] = right(serra, i);
    const x = serra.px[i] + rx * (serra.half + 1.2), z = serra.pz[i] + rz * (serra.half + 1.2);
    signs.panel(warn, x, serra.py[i] + 2.4, z, Math.atan2(-serra.tx[i], -serra.tz[i]), 1.1);
    signs.pole(x, z, serra.py[i], 1.9, 0.06);
  }
  group.add(signs.build(mats.metal));
  return group;
}

function cropTexture(leaf: string, soil: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = soil; g.fillRect(0, 0, 128, 128);
  for (let x = 0; x < 128; x += 16) {
    g.fillStyle = leaf;
    g.fillRect(x + 3, 0, 10, 128);
    for (let y = 0; y < 128; y += 6) { g.fillStyle = `rgba(20,40,10,${0.15 + ((x * 7 + y * 13) % 10) / 40})`; g.fillRect(x + 3 + ((y * 3) % 5), y, 6, 3); }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// ======================================================================= horizonte
/** Cordilheiras além da borda do mundo (só visual, com neblina). */
export function buildHorizon(): THREE.Mesh {
  const seg = 160, rings = 10;
  const pos: number[] = [], colr: number[] = [], ind: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    const r = 2050 + t * t * 5200;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const n = fbm(Math.cos(a) * 3.1 + j * 0.37, Math.sin(a) * 3.1 + j * 0.21, 5);
      const h = (230 + 320 * (0.5 + 0.5 * n)) * Math.sin(Math.min(1, t * 1.6 + 0.15) * Math.PI) + 120 * t;
      pos.push(x, h, z);
      const k = 0.45 + 0.3 * t;
      colr.push(0.18 * k + 0.1 * t, 0.26 * k + 0.08 * t, 0.2 * k + 0.12 * t);
    }
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1;
    ind.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
  g.setIndex(ind);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }));
  m.name = 'horizonte';
  m.frustumCulled = false;
  return m;
}

// ======================================================================= mapa do mundo (minimapa)
export function worldMapCanvas(w: World, heights: Float32Array, n: number, step: number) {
  const size = 2000; // 0,5 px/m
  const sc = size / 4000;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  // relevo sombreado em baixa resolução e ampliado
  const small = document.createElement('canvas');
  small.width = small.height = n + 1;
  const sg = small.getContext('2d')!;
  const img = sg.createImageData(n + 1, n + 1);
  const N = n + 1;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const h = heights[j * N + i];
    const hx = (heights[j * N + Math.min(n, i + 1)] - heights[j * N + Math.max(0, i - 1)]) / (2 * step);
    const hz = (heights[Math.min(n, j + 1) * N + i] - heights[Math.max(0, j - 1) * N + i]) / (2 * step);
    const shade = Math.max(0.35, Math.min(1.25, 0.85 - hx * 0.9 - hz * 0.6));
    const tH = Math.min(1, Math.max(0, h / 330));
    const r0 = 22 + 40 * tH, g0 = 40 + 18 * tH, b0 = 28 + 30 * tH;
    const k = (j * N + i) * 4;
    img.data[k] = r0 * shade; img.data[k + 1] = g0 * shade; img.data[k + 2] = b0 * shade; img.data[k + 3] = 255;
  }
  sg.putImageData(img, 0, 0);
  g.imageSmoothingEnabled = true;
  g.drawImage(small, 0, 0, size, size);
  const X = (x: number) => (x + 2000) * sc;
  // água
  g.fillStyle = '#1d5a78'; g.strokeStyle = '#1d5a78';
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.lineWidth = 14 * sc * 2;
  g.beginPath();
  for (let i = 0; i < w.river.n; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(w.river.px[i]), X(w.river.pz[i]));
  g.stroke();
  g.save(); g.translate(X(w.lake.x), X(w.lake.z)); g.rotate(w.lake.rot); g.beginPath(); g.ellipse(0, 0, w.lake.rx * sc, w.lake.rz * sc, 0, 0, Math.PI * 2); g.fill(); g.restore();
  // plantações
  g.fillStyle = 'rgba(120,140,60,0.6)';
  for (const f of w.fields) { g.save(); g.translate(X(f.x), X(f.z)); g.rotate(-f.yaw); g.fillRect((-f.w / 2) * sc, (-f.d / 2) * sc, f.w * sc, f.d * sc); g.restore(); }
  // estradas
  for (const r of w.roads) {
    g.strokeStyle = r.kind === 'rodovia' ? '#8d929c' : r.kind === 'serra' ? '#e4e8ef' : r.kind === 'terra' ? '#8a6a45' : '#7d7466';
    g.lineWidth = Math.max(2.5, r.half * 2 * sc * (r.kind === 'rodovia' ? 0.9 : 1.6));
    g.beginPath();
    for (let i = 0; i < r.n; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(r.px[i]), X(r.pz[i]));
    g.stroke();
  }
  return c;
}
