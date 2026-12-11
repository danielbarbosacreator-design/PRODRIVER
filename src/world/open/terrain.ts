import * as THREE from 'three';
import { RAPIER, GROUP_STATIC, type Physics } from '../../physics/physics';
import type { Materials } from '../materials';
import { CITY_HALF } from '../layout';
import { CHUNK, CHUNKS, WORLD_HALF, worldHeight, forestMask, roadQuery, riverQuery, lakeDist, world, inField, oldDirt, inOldMap, type RoadHit } from './world';
import { simplex, smoothstep as ss } from './noise';
import { makeTreeGeometries, makeBillboardGeometry, makeRockGeometry, type TreeKind } from './flora';
import type { ColliderStreamer } from './stream';

/**
 * Terreno do mundo aberto em setores de 250 m:
 * - LOD por distância da câmera (2,5 m / 5 m / 12,5 m) e uma malha distante única (25 m) com buracos
 *   onde há setores detalhados (saias nas bordas escondem as emendas);
 * - geração fatiada entre quadros (sem travadas), cache da grade fina para a física;
 * - colisor heightfield (mesma grade do visual) só perto do carro, com troncos e rochas;
 * - árvores instanciadas (malha perto, billboard no meio), rochas nas encostas.
 */
const STEPS = [2.5, 5, 12.5];
const LOD_DIST = [270, 720, 1450];
const FAR_STEP = 25;
const PHYS_IN = 230, PHYS_OUT = 330;
const HOLE = CITY_HALF - 4; // buraco da cidade (o chão urbano é próprio)

interface Job {
  lod: number; n: number; step: number;
  h: Float32Array; // grade (n+1)² — exposta para física/decoração
  hb: Float32Array; // grade com borda (n+3)² para normais contínuas
  row: number; // linhas de altura calculadas (0..n+3)
  nor: Float32Array; spl: Float32Array; srow: number; // normais/pesos calculados por linha
  deco: number; // linha de decoração (árvores/rochas) já processada
}
interface Chunk {
  i: number; j: number; x0: number; z0: number;
  lod: number; // lod do mesh atual (-1 = só malha distante)
  mesh: THREE.Mesh | null;
  job: Job | null;
  grid0: Float32Array | null; // grade de 2,5 m (101×101) para a física
  colliders: RAPIER.Collider[];
  trees: THREE.Object3D[];
  treeData: { x: number; y: number; z: number; s: number; r: number; kind: TreeKind }[] | null;
  rocks: { x: number; y: number; z: number; s: number }[] | null;
  decoLod: number;
}

const _q: RoadHit = { road: null, i: 0, t: 0, d: 1e9, y: 0, side: 0, bridge: false };

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export class OpenTerrain {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  private near: THREE.MeshStandardMaterial;
  private farMat: THREE.MeshStandardMaterial;
  private far: THREE.Mesh;
  private farCells = 0;
  private farDirty = true;
  private treeGeo = makeTreeGeometries();
  private treeMats: Record<TreeKind, THREE.Material>;
  private billboard: { geos: Record<TreeKind, THREE.BufferGeometry>; mat: THREE.Material };
  private rockGeo = makeRockGeometry();
  private rockMat: THREE.MeshStandardMaterial;
  stats = { built: 0, buildMs: 0, colliders: 0, trees: 0, lod: [0, 0, 0, 0] };

  constructor(private physics: Physics, mats: Materials, private stream: ColliderStreamer) {
    this.group.name = 'mundo-aberto-terreno';
    const rockTex = rockTexture();
    this.near = terrainMaterial(mats, rockTex, false);
    this.farMat = terrainMaterial(mats, rockTex, true);
    this.rockMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0xb9b3a8, roughness: 0.92 });
    const tm = this.treeGeo;
    this.treeMats = {
      araucaria: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }),
      pinheiro: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }),
      folhosa: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }),
    };
    void tm;
    this.billboard = makeBillboardGeometry();
    for (let j = 0; j < CHUNKS; j++) for (let i = 0; i < CHUNKS; i++) {
      this.chunks.push({ i, j, x0: -WORLD_HALF + i * CHUNK, z0: -WORLD_HALF + j * CHUNK, lod: -1, mesh: null, job: null, grid0: null, colliders: [], trees: [], treeData: null, rocks: null, decoLod: -1 });
    }
    this.far = this.buildFar();
    this.group.add(this.far);
  }

  // ------------------------------------------------------------ malha distante (mundo inteiro)
  farHeights!: Float32Array;
  readonly farN = (WORLD_HALF * 2) / FAR_STEP;
  readonly farStep = FAR_STEP;

  private buildFar() {
    const n = (WORLD_HALF * 2) / FAR_STEP; // 160 células
    const N = n + 1;
    const h = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) h[j * N + i] = worldHeight(-WORLD_HALF + i * FAR_STEP, -WORLD_HALF + j * FAR_STEP);
    this.farHeights = h;
    const g = this.gridGeometry(-WORLD_HALF, -WORLD_HALF, n, FAR_STEP, h, false);
    const m = new THREE.Mesh(g, this.farMat);
    m.receiveShadow = false;
    m.name = 'terreno-distante';
    m.frustumCulled = false;
    this.farCells = n;
    return m;
  }

  private rebuildFarIndex() {
    const n = this.farCells;
    const per = CHUNK / FAR_STEP; // 10
    const idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const c = this.chunks[Math.floor(j / per) * CHUNKS + Math.floor(i / per)];
      if (c.mesh) continue;
      const x = -WORLD_HALF + (i + 0.5) * FAR_STEP, z = -WORLD_HALF + (j + 0.5) * FAR_STEP;
      if (Math.abs(x) < HOLE - FAR_STEP && Math.abs(z) < HOLE - FAR_STEP) continue;
      const a = j * (n + 1) + i, b = a + 1, cc = a + n + 1, d = cc + 1;
      idx.push(a, cc, b, b, cc, d);
    }
    this.far.geometry.setIndex(idx);
    this.farDirty = false;
  }

  // ------------------------------------------------------------ geometria de grade
  /** Grade (n×n células) com borda extra para normais contínuas; saias opcionais. */
  private gridGeometry(x0: number, z0: number, n: number, step: number, heights: Float32Array | null, skirts: boolean, hole = true) {
    const N = n + 1, B = n + 3; // com borda
    const hb = new Float32Array(B * B);
    for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) {
      const ii = i - 1, jj = j - 1;
      if (heights && ii >= 0 && jj >= 0 && ii < N && jj < N) hb[j * B + i] = heights[jj * N + ii];
      else hb[j * B + i] = worldHeight(x0 + ii * step, z0 + jj * step);
    }
    const nv = N * N + (skirts ? 4 * N : 0);
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), spl = new Float32Array(nv * 4);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i;
      const x = x0 + i * step, z = z0 + j * step;
      const h = hb[(j + 1) * B + i + 1];
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      const hx = (hb[(j + 1) * B + i + 2] - hb[(j + 1) * B + i]) / (2 * step);
      const hz = (hb[(j + 2) * B + i + 1] - hb[j * B + i + 1]) / (2 * step);
      const l = Math.hypot(hx, 1, hz);
      const ny = 1 / l;
      nor[k * 3] = -hx / l; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = -hz / l;
      splat(x, z, h, ny, spl, k * 4);
    }
    const idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      if (hole) {
        const cx = x0 + (i + 0.5) * step, cz = z0 + (j + 0.5) * step;
        if (Math.abs(cx) < HOLE && Math.abs(cz) < HOLE) continue;
      }
      const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    if (skirts) {
      const drop = Math.max(3, step * 1.6);
      let v = N * N;
      const edges: number[][] = [[], [], [], []];
      for (let t = 0; t < N; t++) { edges[0].push(t); edges[1].push((N - 1) * N + t); edges[2].push(t * N); edges[3].push(t * N + N - 1); }
      for (let e = 0; e < 4; e++) {
        const base = v;
        for (const k of edges[e]) {
          pos[v * 3] = pos[k * 3]; pos[v * 3 + 1] = pos[k * 3 + 1] - drop; pos[v * 3 + 2] = pos[k * 3 + 2];
          nor[v * 3] = nor[k * 3]; nor[v * 3 + 1] = nor[k * 3 + 1]; nor[v * 3 + 2] = nor[k * 3 + 2];
          spl.set(spl.subarray(k * 4, k * 4 + 4), v * 4);
          v++;
        }
        const flip = e === 0 || e === 3;
        for (let t = 0; t < N - 1; t++) {
          const a = edges[e][t], b = edges[e][t + 1], c = base + t, d = base + t + 1;
          if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('splat', new THREE.BufferAttribute(spl, 4));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  private idxCache = new Map<string, number[]>();
  /** Monta a malha a partir de alturas/normais/pesos já calculados (barato), com saias nas bordas. */
  private assemble(x0: number, z0: number, n: number, step: number, h: Float32Array, nor: Float32Array, spl: Float32Array) {
    const N = n + 1;
    const nv = N * N + 4 * N;
    const pos = new Float32Array(nv * 3), nr = new Float32Array(nv * 3), sp = new Float32Array(nv * 4);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i;
      pos[k * 3] = x0 + i * step; pos[k * 3 + 1] = h[k]; pos[k * 3 + 2] = z0 + j * step;
    }
    nr.set(nor); sp.set(spl);
    const touchesCity = Math.abs(x0 + CHUNK / 2) < HOLE + CHUNK && Math.abs(z0 + CHUNK / 2) < HOLE + CHUNK;
    const ck = `${n}`;
    let base = touchesCity ? null : this.idxCache.get(ck);
    if (!base) {
      base = [];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        if (touchesCity) {
          const cx = x0 + (i + 0.5) * step, cz = z0 + (j + 0.5) * step;
          if (Math.abs(cx) < HOLE && Math.abs(cz) < HOLE) continue;
        }
        const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
        base.push(a, c, b, b, c, d);
      }
      // saias
      const drop = Math.max(3, step * 1.6);
      let v = N * N;
      const edges: number[][] = [[], [], [], []];
      for (let t = 0; t < N; t++) { edges[0].push(t); edges[1].push((N - 1) * N + t); edges[2].push(t * N); edges[3].push(t * N + N - 1); }
      for (let e = 0; e < 4; e++) {
        const b0 = v;
        v += N;
        const flip = e === 0 || e === 3;
        for (let t = 0; t < N - 1; t++) {
          const a = edges[e][t], b = edges[e][t + 1], c = b0 + t, d = b0 + t + 1;
          if (flip) base.push(a, b, c, b, d, c); else base.push(a, c, b, b, c, d);
        }
      }
      void drop;
      if (!touchesCity) this.idxCache.set(ck, base);
    }
    // vértices das saias
    const drop = Math.max(3, step * 1.6);
    let v = N * N;
    const edgesV: number[][] = [[], [], [], []];
    for (let t = 0; t < N; t++) { edgesV[0].push(t); edgesV[1].push((N - 1) * N + t); edgesV[2].push(t * N); edgesV[3].push(t * N + N - 1); }
    for (let e = 0; e < 4; e++) for (const k of edgesV[e]) {
      pos[v * 3] = pos[k * 3]; pos[v * 3 + 1] = pos[k * 3 + 1] - drop; pos[v * 3 + 2] = pos[k * 3 + 2];
      nr[v * 3] = nr[k * 3]; nr[v * 3 + 1] = nr[k * 3 + 1]; nr[v * 3 + 2] = nr[k * 3 + 2];
      sp[v * 4] = sp[k * 4]; sp[v * 4 + 1] = sp[k * 4 + 1]; sp[v * 4 + 2] = sp[k * 4 + 2]; sp[v * 4 + 3] = sp[k * 4 + 3];
      v++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nr, 3));
    g.setAttribute('splat', new THREE.BufferAttribute(sp, 4));
    g.setIndex(base);
    g.computeBoundingSphere();
    return g;
  }

  // ------------------------------------------------------------ atualização por quadro
  update(camX: number, camZ: number, carX: number, carZ: number, budgetMs = 5, force = false) {
    const t0 = performance.now();
    // 1) metas de LOD
    const want: { c: Chunk; lod: number; d: number }[] = [];
    for (const c of this.chunks) {
      const dx = Math.max(c.x0 - camX, 0, camX - (c.x0 + CHUNK));
      const dz = Math.max(c.z0 - camZ, 0, camZ - (c.z0 + CHUNK));
      const d = Math.hypot(dx, dz);
      const hyst = c.lod >= 0 ? 40 : 0;
      let lod = -1;
      for (let k = 0; k < 3; k++) if (d <= LOD_DIST[k] + (c.lod === k ? hyst : 0)) { lod = k; break; }
      // setores detalhados também precisam existir onde o carro está (física)
      if (lod !== c.lod || (c.job && c.job.lod !== lod)) want.push({ c, lod, d });
    }
    want.sort((a, b) => a.d - b.d);
    // 2) processa trabalhos dentro do orçamento (no máximo 1 malha nova por quadro: espalha os envios à GPU)
    let finished = 0;
    for (const w of want) {
      if (!force && finished >= 1) break;
      if (!force && performance.now() - t0 > budgetMs) break;
      const c = w.c;
      if (w.lod < 0) { this.dropMesh(c); continue; }
      if (!c.job || c.job.lod !== w.lod) {
        const step = STEPS[w.lod], n = Math.round(CHUNK / step), N = n + 1, B = n + 3;
        this.decoTmp.delete(c);
        c.job = { lod: w.lod, n, step, h: new Float32Array(N * N), hb: new Float32Array(B * B), row: 0, nor: new Float32Array(N * N * 3), spl: new Float32Array(N * N * 4), srow: 0, deco: 0 };
      }
      const job = c.job;
      const N = job.n + 1, B = job.n + 3;
      const ok = () => force || performance.now() - t0 < budgetMs;
      // etapa 1: alturas (com borda)
      while (job.row < B && ok()) {
        const jj = job.row - 1, z = c.z0 + jj * job.step;
        for (let i = 0; i < B; i++) {
          const ii = i - 1;
          const hv = (job.lod === 0 && c.grid0 && ii >= 0 && jj >= 0 && ii < N && jj < N) ? c.grid0[jj * N + ii] : worldHeight(c.x0 + ii * job.step, z);
          job.hb[job.row * B + i] = hv;
          if (ii >= 0 && jj >= 0 && ii < N && jj < N) job.h[jj * N + ii] = hv;
        }
        job.row++;
      }
      // etapa 2: normais e pesos de textura
      while (job.row >= B && job.srow < N && ok()) {
        const j = job.srow;
        for (let i = 0; i < N; i++) {
          const k = j * N + i;
          const hx = (job.hb[(j + 1) * B + i + 2] - job.hb[(j + 1) * B + i]) / (2 * job.step);
          const hz = (job.hb[(j + 2) * B + i + 1] - job.hb[j * B + i + 1]) / (2 * job.step);
          const l = Math.hypot(hx, 1, hz);
          job.nor[k * 3] = -hx / l; job.nor[k * 3 + 1] = 1 / l; job.nor[k * 3 + 2] = -hz / l;
          splat(c.x0 + i * job.step, c.z0 + j * job.step, job.h[k], 1 / l, job.spl, k * 4);
        }
        job.srow++;
      }
      // etapa 3: decoração (árvores/rochas), também fatiada
      if (job.srow >= N && job.lod <= 1 && !c.treeData) {
        while (job.deco < CHUNK && ok()) { this.placeDecoRow(c, job, job.deco); job.deco += 7.5; }
        if (job.deco >= CHUNK) this.finishDeco(c);
      }
      if (job.srow >= N && (job.lod > 1 || c.treeData) && ok()) { this.finishJob(c); finished++; }
    }
    // 3) física perto do carro
    for (const c of this.chunks) {
      const dx = Math.max(c.x0 - carX, 0, carX - (c.x0 + CHUNK));
      const dz = Math.max(c.z0 - carZ, 0, carZ - (c.z0 + CHUNK));
      const d = Math.hypot(dx, dz);
      if (d < PHYS_IN && !c.colliders.length) {
        if (!c.grid0) {
          if (!force && performance.now() - t0 > budgetMs * 2) continue;
          c.grid0 = this.computeGrid0(c);
        }
        this.addColliders(c);
      } else if (d > PHYS_OUT && c.colliders.length) this.removeColliders(c);
    }
    if (this.farDirty) this.rebuildFarIndex();
    // sombras das árvores só nos setores perto da câmera (o mapa de sombra cobre ~75 m)
    for (const c of this.chunks) {
      if (c.decoLod !== 0) continue;
      const dx = Math.max(c.x0 - camX, 0, camX - (c.x0 + CHUNK)), dz = Math.max(c.z0 - camZ, 0, camZ - (c.z0 + CHUNK));
      const near = Math.hypot(dx, dz) < 110;
      for (const o of c.trees) (o as THREE.Mesh).castShadow = near;
    }
    this.stats.buildMs = this.stats.buildMs * 0.9 + (performance.now() - t0) * 0.1;
    this.stats.lod = [0, 1, 2].map((k) => this.chunks.filter((c) => c.lod === k).length).concat(this.chunks.filter((c) => c.lod < 0).length);
  }

  private computeGrid0(c: Chunk) {
    const n = Math.round(CHUNK / STEPS[0]), N = n + 1;
    const h = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) h[j * N + i] = worldHeight(c.x0 + i * STEPS[0], c.z0 + j * STEPS[0]);
    return h;
  }

  private finishJob(c: Chunk) {
    const job = c.job!;
    c.job = null;
    if (job.lod === 0) c.grid0 = job.h;
    const g = this.assemble(c.x0, c.z0, job.n, job.step, job.h, job.nor, job.spl);
    const m = new THREE.Mesh(g, this.near);
    m.receiveShadow = true;
    m.castShadow = false;
    m.name = `setor-${c.i}-${c.j}-lod${job.lod}`;
    if (c.mesh) { this.group.remove(c.mesh); c.mesh.geometry.dispose(); }
    c.mesh = m;
    c.lod = job.lod;
    this.group.add(m);
    this.farDirty = true;
    this.stats.built++;
    this.updateDeco(c, job);
  }

  private dropMesh(c: Chunk) {
    if (c.mesh) { this.group.remove(c.mesh); c.mesh.geometry.dispose(); c.mesh = null; this.farDirty = true; }
    c.job = null;
    c.lod = -1;
    this.clearDeco(c);
  }

  // ------------------------------------------------------------ árvores e rochas
  private sampleGrid(job: Job, c: Chunk, x: number, z: number) {
    const N = job.n + 1;
    const fx = (x - c.x0) / job.step, fz = (z - c.z0) / job.step;
    const i = Math.min(job.n - 1, Math.max(0, Math.floor(fx))), j = Math.min(job.n - 1, Math.max(0, Math.floor(fz)));
    const tx = fx - i, tz = fz - j;
    const h00 = job.h[j * N + i], h10 = job.h[j * N + i + 1], h01 = job.h[(j + 1) * N + i], h11 = job.h[(j + 1) * N + i + 1];
    const h = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
    const sx = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / job.step;
    const sz = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / job.step;
    return { h, slope: Math.hypot(sx, sz) };
  }

  private decoTmp = new Map<Chunk, { trees: NonNullable<Chunk['treeData']>; rocks: NonNullable<Chunk['rocks']>; r: () => number }>();
  private placeDeco(c: Chunk, job: Job) {
    for (let gz = 0; gz < CHUNK; gz += 7.5) this.placeDecoRow(c, job, gz);
    this.finishDeco(c);
  }
  private placeDecoRow(c: Chunk, job: Job, gz: number) {
    let st = this.decoTmp.get(c);
    if (!st) { st = { trees: [], rocks: [], r: rng(c.i * 7919 + c.j * 104729 + 17) }; this.decoTmp.set(c, st); }
    const r = st.r, trees = st.trees, rocks = st.rocks;
    const sp = 7.5;
    for (let gx = 0; gx < CHUNK; gx += sp) {
      const x = c.x0 + gx + r() * sp, z = c.z0 + gz + r() * sp;
      if (Math.abs(x) < 215 && Math.abs(z) < 215) continue; // cidade e arredores urbanos (árvores próprias)
      const { h, slope } = this.sampleGrid(job, c, x, z);
      const u = r();
      // rochas em encostas íngremes
      if (slope > 0.7 && u < 0.05 + (slope - 0.7) * 0.12) {
        const sz = 0.8 + r() * 2.4;
        rocks.push({ x, y: worldHeight(x, z) - sz * 0.15, z, s: sz });
        continue;
      }
      let dens = forestMask(x, z);
      if (slope > 0.9) continue; // sem árvores em barrancos
      if (h > 300) dens *= 0.4;
      dens = Math.max(dens, 0.035); // árvores esparsas nos campos
      if (u > dens) continue;
      const q = roadQuery(x, z, false, _q);
      if (q.road && q.d < q.road.half + 6) continue;
      const rv = riverQuery(x, z);
      if (rv.d < rv.half + 5) continue;
      if (lakeDist(x, z) < 1.12) continue;
      let inF = false;
      for (const f of world().fields) if (inField(f, x, z)) { inF = true; break; }
      if (inF) continue;
      if (world().pads.some((p) => Math.hypot(p.x - x, p.z - z) < Math.max(p.rx, p.rz) + 8)) continue;
      // mirantes: vista livre (sem árvores no setor de 120° à frente, até 170 m)
      if (world().pads.some((p) => {
        if (p.kind !== 'mirante') return false;
        const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
        if (d > 170) return false;
        const view = p.name.includes('Norte') ? Math.PI : 0;
        const ang = Math.atan2(dx, dz) - view;
        return Math.abs(Math.atan2(Math.sin(ang), Math.cos(ang))) < Math.PI / 3;
      })) continue;
      const kind: TreeKind = h > 55 && r() < 0.5 ? 'araucaria' : h > 120 || r() < 0.35 ? 'pinheiro' : 'folhosa';
      trees.push({ x, y: worldHeight(x, z), z, s: 0.75 + r() * 0.55, r: r() * Math.PI * 2, kind });
    }
  }
  private finishDeco(c: Chunk) {
    const st = this.decoTmp.get(c) ?? { trees: [], rocks: [] };
    this.decoTmp.delete(c);
    const trees = st.trees, rocks = st.rocks;
    c.treeData = trees;
    c.rocks = rocks;
    // troncos e rochas grandes: colisores sob demanda (só perto do carro)
    const owner = c.j * CHUNKS + c.i + 1;
    for (const t of trees) {
      const r = (t.kind === 'folhosa' ? 0.32 : 0.28) * t.s;
      this.stream.add(t.x, t.z, () => RAPIER.ColliderDesc.cylinder(2.5, r).setTranslation(t.x, t.y + 2.3, t.z).setFriction(0.6), 'map', owner);
    }
    for (const rk of rocks) {
      if (rk.s < 1.3) continue;
      this.stream.add(rk.x, rk.z, () => RAPIER.ColliderDesc.ball(rk.s * 0.62).setTranslation(rk.x, rk.y + rk.s * 0.05, rk.z).setFriction(0.8), 'gravel', owner);
    }
  }

  private updateDeco(c: Chunk, job: Job) {
    if (job.lod > 1) { this.clearDeco(c); return; }
    if (!c.treeData) this.placeDeco(c, job);
    if (c.decoLod === job.lod) return;
    this.clearDeco(c);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3(), pv = new THREE.Vector3(), col = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    if (job.lod === 0) {
      for (const kind of ['araucaria', 'pinheiro', 'folhosa'] as TreeKind[]) {
        const list = c.treeData!.filter((t) => t.kind === kind);
        if (!list.length) continue;
        const im = new THREE.InstancedMesh(this.treeGeo[kind], this.treeMats[kind], list.length);
        list.forEach((t, k) => {
          q.setFromAxisAngle(up, t.r);
          m4.compose(pv.set(t.x, t.y - 0.2, t.z), q, sv.setScalar(t.s));
          im.setMatrixAt(k, m4);
          col.setHSL(0.27 + (Math.sin(t.x * 0.37 + t.z) * 0.03), 0.35 + Math.cos(t.z * 0.21) * 0.08, 0.95 + Math.sin(t.x) * 0.08);
          im.setColorAt(k, col);
        });
        im.castShadow = true;
        im.receiveShadow = false;
        im.computeBoundingSphere();
        this.group.add(im);
        c.trees.push(im);
      }
      if (c.rocks!.length) {
        const im = new THREE.InstancedMesh(this.rockGeo, this.rockMat, c.rocks!.length);
        c.rocks!.forEach((rk, k) => {
          q.setFromEuler(new THREE.Euler(rk.x * 0.3, rk.z * 0.7, rk.x * 0.11));
          m4.compose(pv.set(rk.x, rk.y - rk.s * 0.25, rk.z), q, sv.set(rk.s, rk.s * (0.6 + (Math.abs(Math.sin(rk.z)) * 0.5)), rk.s * 1.1));
          im.setMatrixAt(k, m4);
        });
        im.castShadow = true;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        this.group.add(im);
        c.trees.push(im);
      }
    } else {
      for (const kind of ['araucaria', 'pinheiro', 'folhosa'] as TreeKind[]) {
        const list = c.treeData!.filter((t) => t.kind === kind);
        if (!list.length) continue;
        const im = new THREE.InstancedMesh(this.billboard.geos[kind], this.billboard.mat, list.length);
        list.forEach((t, k) => {
          q.setFromAxisAngle(up, t.r);
          m4.compose(pv.set(t.x, t.y - 0.2, t.z), q, sv.setScalar(t.s));
          im.setMatrixAt(k, m4);
        });
        im.computeBoundingSphere();
        this.group.add(im);
        c.trees.push(im);
      }
    }
    c.decoLod = job.lod;
    this.stats.trees = this.chunks.reduce((a, ch) => a + (ch.decoLod >= 0 && ch.treeData ? ch.treeData.length : 0), 0);
  }

  private clearDeco(c: Chunk) {
    for (const o of c.trees) { this.group.remove(o); (o as THREE.InstancedMesh).dispose?.(); }
    c.trees = [];
    c.decoLod = -1;
  }

  // ------------------------------------------------------------ física
  private addColliders(c: Chunk) {
    const n = Math.round(CHUNK / STEPS[0]), N = n + 1;
    const g = c.grid0!;
    const hf = new Float32Array(N * N);
    for (let ix = 0; ix < N; ix++) for (let jz = 0; jz < N; jz++) hf[ix * N + jz] = g[jz * N + ix];
    const desc = RAPIER.ColliderDesc.heightfield(n, n, hf, { x: CHUNK, y: 1, z: CHUNK })
      .setTranslation(c.x0 + CHUNK / 2, 0, c.z0 + CHUNK / 2)
      .setFriction(0.9)
      .setCollisionGroups(GROUP_STATIC);
    const col = this.physics.world.createCollider(desc);
    this.physics.surfaceOf.set(col.handle, 'map');
    c.colliders.push(col);
    if (!c.treeData) {
      const job: Job = { lod: 0, n, step: STEPS[0], h: g, row: N + 2, hb: new Float32Array(0), nor: new Float32Array(0), spl: new Float32Array(0), srow: N, deco: 0 };
      this.placeDeco(c, job);
    }
    this.stats.colliders += c.colliders.length;
  }

  private removeColliders(c: Chunk) {
    for (const col of c.colliders) { this.physics.surfaceOf.delete(col.handle); this.physics.world.removeCollider(col, false); }
    this.stats.colliders -= c.colliders.length;
    c.colliders = [];
  }

  /** Garante física pronta no ponto (ex.: antes de posicionar o carro). */
  ensurePhysicsAt(x: number, z: number) {
    for (const c of this.chunks) {
      const dx = Math.max(c.x0 - x, 0, x - (c.x0 + CHUNK));
      const dz = Math.max(c.z0 - z, 0, z - (c.z0 + CHUNK));
      if (Math.hypot(dx, dz) < PHYS_IN && !c.colliders.length) {
        if (!c.grid0) c.grid0 = this.computeGrid0(c);
        this.addColliders(c);
      }
    }
  }
}

// ======================================================================= pesos de textura
function splat(x: number, z: number, h: number, ny: number, out: Float32Array, o: number) {
  let rock = ss(0.86, 0.66, ny) + ss(250, 330, h) * 0.55;
  const n1 = simplex(x * 0.011, z * 0.011) * 0.6 + simplex(x * 0.045, z * 0.045) * 0.4;
  let dirt = ss(0.35, 0.75, n1) * 0.7;
  if (inOldMap(x, z)) dirt = Math.max(dirt, oldDirt(x, z));
  const q = roadQuery(x, z, false, _q);
  if (q.road) {
    const edge = q.road.half + (q.road.kind === 'rodovia' || q.road.kind === 'serra' ? 3.5 : 4.5);
    if (q.d < edge) dirt = Math.max(dirt, 1 - ss(edge - 2.5, edge, q.d));
    // taludes de corte/aterro: rocha exposta
    if (q.road.kind !== 'terra' && q.d < q.road.half + 26) rock = Math.max(rock, ss(0.9, 0.72, ny) * 1.2);
  }
  const rv = riverQuery(x, z);
  if (rv.d < rv.half + 10) dirt = Math.max(dirt, 1 - ss(rv.half + 4, rv.half + 10, rv.d));
  const ld = lakeDist(x, z);
  if (ld < 1.15) dirt = Math.max(dirt, 1 - ss(1.05, 1.15, ld));
  for (const f of world().fields) if (inField(f, x, z)) { dirt = 1; break; }
  const forest = forestMask(x, z) * (1 - rock);
  rock = Math.min(1, rock);
  dirt = Math.min(1, dirt) * (1 - rock);
  const grass = Math.max(0, 1 - rock - dirt);
  out[o] = grass; out[o + 1] = dirt; out[o + 2] = rock; out[o + 3] = forest;
}

// ======================================================================= materiais
function rockTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const img = g.createImageData(s, s);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    // estratos + fissuras + granulação (periódico em 256 px para repetir sem emenda)
    const u = (x / s) * Math.PI * 2, v = (y / s) * Math.PI * 2;
    const n = simplex(Math.cos(u) * 2 + 5, Math.sin(u) * 2 + Math.cos(v) * 2) * 0.5
      + simplex(Math.cos(u) * 6, Math.sin(v) * 6 + Math.sin(u) * 6) * 0.3
      + simplex(Math.cos(u) * 18 + Math.sin(v) * 18, Math.sin(u) * 18) * 0.2;
    const strata = Math.sin(v * 9 + n * 3) * 0.12;
    const crack = Math.abs(simplex(Math.cos(u) * 4 + 9, Math.sin(v) * 4 - Math.cos(v) * 4)) < 0.05 ? -0.25 : 0;
    const l = 0.55 + n * 0.25 + strata + crack;
    const k = (y * s + x) * 4;
    img.data[k] = Math.max(0, Math.min(255, l * 205));
    img.data[k + 1] = Math.max(0, Math.min(255, l * 196));
    img.data[k + 2] = Math.max(0, Math.min(255, l * 184));
    img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function terrainMaterial(mats: Materials, rock: THREE.Texture, far: boolean) {
  const grass = mats.grass.map ?? null, dirt = mats.dirt.map ?? null;
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0 });
  const useTex = !!(grass && dirt);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGrass = { value: grass };
    sh.uniforms.uDirt = { value: dirt };
    sh.uniforms.uRock = { value: rock };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 splat;\nvarying vec4 vSplat;\nvarying vec3 vWPos;\nvarying vec3 vWNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat;\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;\nvWNrm = normalize(mat3(modelMatrix) * normal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uGrass; uniform sampler2D uDirt; uniform sampler2D uRock;
varying vec4 vSplat; varying vec3 vWPos; varying vec3 vWNrm;`)
      .replace('#include <map_fragment>', `
vec4 w = vSplat;
float wsum = max(0.001, w.x + w.y + w.z);
vec3 grassC = vec3(0.36, 0.45, 0.2), dirtC = vec3(0.46, 0.36, 0.25);
${useTex ? `
grassC = texture2D(uGrass, vWPos.xz * 0.11).rgb * 0.62 + texture2D(uGrass, vWPos.xz * 0.023 + 0.37).rgb * 0.38;
grassC *= vec3(0.82, 1.0, 0.7); // grama mais verde (campos de altitude de SC)
dirtC = texture2D(uDirt, vWPos.xz * 0.14).rgb * 0.7 + texture2D(uDirt, vWPos.xz * 0.031).rgb * 0.3;` : ''}
vec3 an = abs(normalize(vWNrm)); an = pow(an, vec3(3.0)); an /= (an.x + an.y + an.z);
vec3 rockC = texture2D(uRock, vWPos.zy * 0.07).rgb * an.x + texture2D(uRock, vWPos.xz * 0.07).rgb * an.y + texture2D(uRock, vWPos.xy * 0.07).rgb * an.z;
rockC = mix(rockC, rockC * vec3(0.9, 0.87, 0.82), 0.5);
vec3 col = (grassC * w.x + dirtC * w.y + rockC * w.z) / wsum;
// variação macro (evita repetição)
float macro = 0.86 + 0.28 * texture2D(uGrass, vWPos.xz * 0.0021).g;
col *= macro;
${far ? 'col = mix(col, vec3(0.055, 0.095, 0.04), clamp(w.w * 0.88, 0.0, 0.88));' : 'col = mix(col, col * vec3(0.62, 0.6, 0.46), clamp(w.w * 0.5, 0.0, 0.5));'}
diffuseColor.rgb *= col;
`);
  };
  m.customProgramCacheKey = () => `open-terrain-${far ? 'far' : 'near'}-${useTex}`;
  return m;
}
