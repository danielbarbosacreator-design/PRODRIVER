import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Physics } from '../physics/physics';
import type { Materials } from './materials';
import {
  BLOCKS, CITY_HALF, CONNECTORS, CURB, EDGES, HIGHWAY, MAP_HALF, NODES, ROUNDABOUT, SIDEWALK, LANE_W,
  dirtMask, terrainHeight, type Block, type RoadEdge, type RoadNode,
} from './layout';

/** Forma de retângulo com cantos arredondados (coordenadas da forma: x = X, y = -Z). */
function roundedRect(x0: number, z0: number, x1: number, z1: number, r: [number, number, number, number]) {
  const s = new THREE.Shape();
  const [rNW, rNE, rSE, rSW] = r;
  // y = -z: norte (z0) fica em y = -z0 (maior y)
  s.moveTo(x0 + rNW, -z0);
  s.lineTo(x1 - rNE, -z0);
  s.absarc(x1 - rNE, -z0 - rNE, rNE, Math.PI / 2, 0, true);
  s.lineTo(x1, -z1 + rSE);
  s.absarc(x1 - rSE, -z1 + rSE, rSE, 0, -Math.PI / 2, true);
  s.lineTo(x0 + rSW, -z1);
  s.absarc(x0 + rSW, -z1 + rSW, rSW, -Math.PI / 2, -Math.PI, true);
  s.lineTo(x0, -z0 - rNW);
  s.absarc(x0 + rNW, -z0 - rNW, rNW, Math.PI, Math.PI / 2, true);
  return s;
}

function extrudeFlat(shape: THREE.Shape, depth: number, y0 = 0) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2); // (x, y, z) -> (x, z, -y)
  g.translate(0, y0, 0);
  return g;
}

/** Separa os grupos de material de uma geometria não indexada (ex.: ExtrudeGeometry: 0 = tampas, 1 = laterais). */
function splitGroups(g: THREE.BufferGeometry): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const grp of g.groups) {
    const ng = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv'] as const) {
      const a = g.attributes[name] as THREE.BufferAttribute;
      ng.setAttribute(name, new THREE.BufferAttribute((a.array as Float32Array).slice(grp.start * a.itemSize, (grp.start + grp.count) * a.itemSize), a.itemSize));
    }
    out[grp.materialIndex ?? 0] = out[grp.materialIndex ?? 0] ? mergeGeometries([out[grp.materialIndex ?? 0], ng]) : ng;
  }
  return out;
}

function quad(arr: number[], cx: number, cz: number, dx: number, dz: number, len: number, wid: number, y = 0.012) {
  const hx = (dx * len) / 2, hz = (dz * len) / 2;
  const px = (-dz * wid) / 2, pz = (dx * wid) / 2;
  const p = [
    [cx - hx - px, cz - hz - pz], [cx + hx - px, cz + hz - pz], [cx + hx + px, cz + hz + pz],
    [cx - hx - px, cz - hz - pz], [cx + hx + px, cz + hz + pz], [cx - hx + px, cz - hz + pz],
  ];
  // garante normal para cima
  const cross = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
  if (cross > 0) { [p[1], p[2]] = [p[2], p[1]]; [p[4], p[5]] = [p[5], p[4]]; }
  for (const [x, z] of p) arr.push(x, y, z);
}

function flatGeo(positions: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const n = new Float32Array(positions.length);
  for (let i = 1; i < n.length; i += 3) n[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  const uv = new Float32Array((positions.length / 3) * 2);
  for (let i = 0, k = 0; i < positions.length; i += 3, k += 2) { uv[k] = positions[i]; uv[k + 1] = -positions[i + 2]; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Recuo (m) entre o nó e o início da via livre, por aresta. */
export function nodeClearance(n: RoadNode, e: RoadEdge) {
  if (n.deadEnd) return 0;
  if (n.roundabout) return ROUNDABOUT.ringRadius + 6;
  const a = NODES[e.a], b = NODES[e.b];
  const horizontal = Math.abs(a.z - b.z) < 0.1;
  let perp = 0;
  for (const o of EDGES) {
    if (o === e || (o.a !== n.id && o.b !== n.id)) continue;
    const oh = Math.abs(NODES[o.a].z - NODES[o.b].z) < 0.1;
    if (oh !== horizontal) perp = Math.max(perp, o.half);
  }
  return perp;
}

export interface GroundResult { group: THREE.Group }

export function buildGround(physics: Physics, mats: Materials): GroundResult {
  const group = new THREE.Group();
  group.name = 'ground';

  // ---- asfalto urbano (plano único) + rodovia + acessos ----
  const asphaltPos: number[] = [];
  quad(asphaltPos, 0, 0, 1, 0, CITY_HALF * 2, CITY_HALF * 2, 0);
  quad(asphaltPos, 0, HIGHWAY.z, 1, 0, MAP_HALF * 2, HIGHWAY.half * 2 + 2, 0);
  for (const c of CONNECTORS) quad(asphaltPos, c.x, (c.z0 + c.z1) / 2 + 1, 0, 1, c.z1 - c.z0 + 4, 10, 0);
  const asphalt = new THREE.Mesh(flatGeo(asphaltPos), mats.asphalt);
  asphalt.receiveShadow = true;
  group.add(asphalt);
  physics.box(0, -0.5, 0, CITY_HALF, 0.5, CITY_HALF, 0, 'map');
  physics.box(0, -0.5, HIGHWAY.z, MAP_HALF, 0.5, HIGHWAY.half + 1, 0, 'asphalt');
  for (const c of CONNECTORS) physics.box(c.x, -0.5, (c.z0 + c.z1) / 2 + 1, 5, 0.5, (c.z1 - c.z0) / 2 + 2, 0, 'asphalt');

  // ---- quadras: calçada (anel) + miolo ----
  const sidewalkTop: THREE.BufferGeometry[] = [];
  const curbSides: THREE.BufferGeometry[] = [];
  const interiorGeos: Record<string, THREE.BufferGeometry[]> = {};
  for (const b of BLOCKS) {
    const outer = roundedRect(b.x0, b.z0, b.x1, b.z1, b.corner);
    const ins: [number, number, number, number] = b.corner.map((r) => Math.max(r - SIDEWALK, 0.6)) as never;
    const inner = roundedRect(b.x0 + SIDEWALK, b.z0 + SIDEWALK, b.x1 - SIDEWALK, b.z1 - SIDEWALK, ins);
    const ring = roundedRect(b.x0, b.z0, b.x1, b.z1, b.corner);
    ring.holes.push(new THREE.Path(inner.getPoints(6).reverse()));
    const [top, sides] = splitGroups(extrudeFlat(ring, CURB));
    sidewalkTop.push(top);
    curbSides.push(sides);
    const key = interiorKey(b);
    (interiorGeos[key] ??= []).push(splitGroups(extrudeFlat(inner, CURB - 0.004))[0]);
    // colisor convexo do bloco (meio-fio de 12 cm)
    const pts = outer.getPoints(4);
    const arr: number[] = [];
    for (const p of pts) arr.push(p.x, 0, -p.y, p.x, CURB, -p.y);
    physics.convex(new Float32Array(arr), 'map');
  }
  const sidewalk = new THREE.Mesh(mergeGeometries(sidewalkTop), mats.sidewalk);
  const curbs = new THREE.Mesh(mergeGeometries(curbSides), mats.curb);
  sidewalk.receiveShadow = curbs.receiveShadow = true;
  group.add(sidewalk, curbs);
  const interiorMat: Record<string, THREE.Material> = { grass: mats.grass, asphalt: mats.asphalt, concrete: mats.sidewalk, gravel: mats.gravel };
  for (const [k, geos] of Object.entries(interiorGeos)) {
    const m = new THREE.Mesh(mergeGeometries(geos), interiorMat[k]);
    m.receiveShadow = true;
    group.add(m);
  }

  // ---- rotatória: ilha central ----
  {
    const s = new THREE.Shape();
    s.absarc(ROUNDABOUT.x, -ROUNDABOUT.z, ROUNDABOUT.island, 0, Math.PI * 2, false);
    const island = new THREE.Mesh(extrudeFlat(s, CURB), [mats.grass, mats.curb]);
    island.receiveShadow = true;
    group.add(island);
    physics.cylinder(ROUNDABOUT.x, CURB / 2, ROUNDABOUT.z, CURB / 2, ROUNDABOUT.island);
  }

  // ---- sinalização horizontal ----
  const white: number[] = [];
  const yellow: number[] = [];
  for (const e of EDGES) {
    const A = NODES[e.a], B = NODES[e.b];
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    const dx = (B.x - A.x) / len, dz = (B.z - A.z) / len;
    const rx = -dz, rz = dx; // direita de A->B
    const s0 = nodeClearance(A, e) + (A.deadEnd ? 0 : 4.5);
    const s1 = len - nodeClearance(B, e) - (B.deadEnd ? 0 : 4.5);
    if (s1 <= s0) continue;
    const mid = (s0 + s1) / 2;
    const at = (s: number, off: number): [number, number] => [A.x + dx * s + rx * off, A.z + dz * s + rz * off];
    const isHwy = e.name === HIGHWAY.name;
    if (e.lanes >= 2) {
      for (const off of [-0.13, 0.13]) { const [x, z] = at(mid, off); quad(yellow, x, z, dx, dz, s1 - s0, 0.1); }
      for (let s = s0 + 1; s < s1 - 3; s += 9) {
        for (const off of [-LANE_W, LANE_W]) { const [x, z] = at(s + 1.5, off); quad(white, x, z, dx, dz, 3, 0.12); }
      }
      if (isHwy) for (const off of [-(e.half - 0.6), e.half - 0.6]) { const [x, z] = at(mid, off); quad(white, x, z, dx, dz, s1 - s0, 0.15); }
    } else {
      for (let s = s0 + 1; s < s1 - 3; s += 7) { const [x, z] = at(s + 1.5, 0); quad(yellow, x, z, dx, dz, 3, 0.12); }
    }
    // faixas de pedestres e linhas de retenção
    for (const [node, sign, sEdge] of [[A, 1, 0], [B, -1, len]] as [RoadNode, number, number][]) {
      if (node.deadEnd || isHwy || node.z === HIGHWAY.z) continue;
      const clr = nodeClearance(node, e);
      const half = e.half;
      // zebra
      const cs = sEdge + sign * (clr + 2.6);
      for (let off = -half + 0.7; off <= half - 0.5; off += 0.95) {
        const [x, z] = at(cs, off);
        quad(white, x, z, dx, dz, 3, 0.5);
      }
      // retenção: lado de quem chega ao nó (à direita do sentido de chegada)
      const sl = sEdge + sign * (clr + 5.3);
      const arriveSide = -sign; // chegando em A: sentido B->A, direita = -direita(A->B)
      const [x, z] = at(sl, (arriveSide * half) / 2);
      quad(white, x, z, rx, rz, half - 0.3, 0.4);
    }
  }
  // demarcação de vagas (mercado e estacionamento)
  for (const b of BLOCKS) {
    if (b.type !== 'mercado' && b.type !== 'estacionamento') continue;
    const zFront = b.z0 + SIDEWALK + 8;
    for (let row = 0; row < 3; row++) {
      const zr = zFront + row * 14;
      for (let x = b.x0 + SIDEWALK + 4; x < b.x1 - SIDEWALK - 4; x += 2.6) quad(white, x, zr, 0, 1, 5, 0.1, CURB + 0.01);
    }
  }
  const wGeo = flatGeo(white);
  const yGeo = flatGeo(yellow);
  group.add(new THREE.Mesh(wGeo, mats.markingWhite), new THREE.Mesh(yGeo, mats.markingYellow));
  group.children.slice(-2).forEach((m) => ((m as THREE.Mesh).receiveShadow = true));

  // ---- caminhos da praça ----
  for (const b of BLOCKS) {
    if (b.type !== 'praca') continue;
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    const p: number[] = [];
    quad(p, cx, cz, 1, 0, b.x1 - b.x0 - 2 * SIDEWALK, 5, CURB + 0.003);
    quad(p, cx, cz, 0, 1, b.z1 - b.z0 - 2 * SIDEWALK, 5, CURB + 0.003);
    const path = new THREE.Mesh(flatGeo(p), mats.sidewalk);
    path.receiveShadow = true;
    const ringG = new THREE.RingGeometry(12, 16, 48);
    ringG.rotateX(-Math.PI / 2);
    ringG.translate(cx, CURB + 0.004, cz);
    const uv = ringG.attributes.uv as THREE.BufferAttribute;
    const pos = ringG.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i), -pos.getZ(i));
    const ring = new THREE.Mesh(ringG, mats.sidewalk);
    ring.receiveShadow = true;
    group.add(path, ring);
  }

  // ---- terreno externo (colinas, terra e grama) ----
  // terreno: agora é do mundo aberto (setores com LOD e heightfield) — ver world/open/terrain.ts
  void buildTerrain;
  return { group };
}

function interiorKey(b: Block) {
  switch (b.type) {
    case 'mercado': case 'estacionamento': return 'asphalt';
    case 'comercial': case 'posto': case 'concessionaria': return 'concrete';
    case 'industrial': case 'oficina': return 'gravel';
    default: return 'grass';
  }
}

function buildTerrain(physics: Physics, mats: Materials) {
  const step = 2.5;
  const n = Math.round((MAP_HALF * 2) / step);
  const verts = new Float32Array((n + 1) * (n + 1) * 3);
  const uvs = new Float32Array((n + 1) * (n + 1) * 2);
  const splat = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = -MAP_HALF + i * step;
      const z = -MAP_HALF + j * step;
      const k = j * (n + 1) + i;
      verts[k * 3] = x;
      verts[k * 3 + 1] = terrainHeight(x, z);
      verts[k * 3 + 2] = z;
      uvs[k * 2] = x;
      uvs[k * 2 + 1] = -z;
      splat[k] = dirtMask(x, z);
    }
  }
  const idx: number[] = [];
  const inner = CITY_HALF - 3;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = -MAP_HALF + (i + 0.5) * step;
      const z = -MAP_HALF + (j + 0.5) * step;
      if (Math.abs(x) < inner && Math.abs(z) < inner) continue;
      const a = j * (n + 1) + i, b = a + 1, c = a + (n + 1), d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setAttribute('splat', new THREE.BufferAttribute(splat, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, mats.terrain);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  physics.trimesh(verts, new Uint32Array(idx), 'map');
  return mesh;
}
