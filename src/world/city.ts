import * as THREE from 'three';
import type { Assets } from '../assets/assets';
import type { Physics } from '../physics/physics';
import { Batcher, metricBox } from './batcher';
import type { Materials } from './materials';
import { nodeClearance } from './ground';
import {
  BLOCKS, CURB, EDGES, HIGHWAY, CONNECTORS, LINES, MAP_HALF, NODES, ROUNDABOUT, SIDEWALK, STREET_NAMES_X, STREET_NAMES_Z,
  roadHalf, type Block,
} from './layout';
import {
  HOUSE_VARIANTS, WALL_COLORS, houseParts, fallbackTree, fallbackPalm, streetLightParts, trafficLightParts, busShelterParts,
  benchParts, guardrailParts, canopyParts, pumpParts, fountainParts, fallbackBuildingParts, merge,
} from './props';
import { SignAtlas, SignBuilder } from './signs';

/** Gerador determinístico (mesma cidade a cada carregamento). */
export function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SignalHead { node: number; horizontal: boolean; lampBase: number } // lampBase: índice da 1ª lâmpada (6 por cabeça: 3 × 2 focos)
export interface CityResult {
  group: THREE.Group;
  signals: SignalHead[];
  lamps: THREE.InstancedMesh | null;
  atlas: SignAtlas;
  plates: SignAtlas; // atlas separado para placas de veículos
  stats: { instances: number; meshes: number; colliders: number };
  kenneyUsed: string[];
}

const SHOPS = ['Padaria Pão Dourado', 'Farmácia Vida+', 'Lanchonete da Esquina', 'Casa & Cia Utilidades', 'Ótica Visão Clara', 'Açougue Boi Bom', 'Pro Celular', 'Bazar Estrela', 'Pet Shop Amigo Fiel', 'Academia Força Total', 'Sorveteria Gelato Sul', 'Pro Banco', 'Papelaria Arco-Íris', 'Salão Bela Vida'];
const SHOP_COLORS = [['#b3261e', '#fff'], ['#0b6e4f', '#fff'], ['#f2c14e', '#222'], ['#1d3557', '#fff'], ['#6a4c93', '#fff'], ['#e76f51', '#fff']];

export async function buildCity(assets: Assets, physics: Physics, mats: Materials, propDensity: number): Promise<CityResult> {
  const rand = rng(20261210);
  const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
  const B = new Batcher();
  const atlas = new SignAtlas();
  const signs = new SignBuilder(atlas);
  const group = new THREE.Group();
  group.name = 'city';
  let colliders = 0;
  const kenneyUsed: string[] = [];
  const col = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw = 0) => { physics.box(cx, cy, cz, hx, hy, hz, yaw); colliders++; };

  // ---------- protótipos procedurais ----------
  HOUSE_VARIANTS.forEach((v, i) => B.fromParts(`house${i}`, houseParts(mats, v)));
  B.fromParts('wall', [{ geometry: metricBox(1, 1, 1, 0, 0.5, 0), material: mats.plaster }], true);
  B.fromParts('gate', [{ geometry: metricBox(1, 1, 1, 0, 0.5, 0), material: mats.gate }], true);
  B.fromParts('slab', [{ geometry: metricBox(1, 1, 1, 0, 0.5, 0), material: mats.sidewalk }], false);
  B.fromParts('streetlight', streetLightParts());
  B.fromParts('shelter', busShelterParts(mats));
  B.fromParts('bench', benchParts(mats));
  B.fromParts('fountain', fountainParts(mats));
  B.fromParts('container', [{ geometry: metricBox(6, 2.6, 2.4, 0, 1.3, 0), material: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 }) }]);
  const tl = trafficLightParts(mats.darkMetal);
  B.fromParts('trafficlight', tl.parts);

  // ---------- modelos Kenney (CC0) ----------
  const load = async (kit: string, names: string[]) => {
    const out: string[] = [];
    await Promise.all(names.map(async (n) => {
      const obj = await assets.model(kit, n);
      if (obj) { B.fromObject(`${kit}/${n}`, obj, true, true); out.push(`${kit}/${n}`); }
    }));
    kenneyUsed.push(...out);
    return out.sort();
  };
  const commercial = await load('city-kit-commercial', assets.list('city-kit-commercial', /^building-[a-n]$/));
  const skyscrapers = await load('city-kit-commercial', assets.list('city-kit-commercial', /^building-skyscraper-[a-e]$/));
  const industrial = await load('city-kit-industrial', assets.list('city-kit-industrial', /^building-[a-t]$/));
  const palms = await load('nature-kit', assets.list('nature-kit', /^tree_palm(Tall|Bend)?$/));
  const trees = await load('nature-kit', assets.list('nature-kit', /^tree_(default|oak|fat|detailed|cone)$/));
  const bushes = await load('nature-kit', assets.list('nature-kit', /^plant_bush(Large|Detailed)?$/));
  if (!palms.length) B.fromParts('palm-fb', fallbackPalm());
  if (!trees.length) B.fromParts('tree-fb', fallbackTree());
  const palmKeys = palms.length ? palms : ['palm-fb'];
  const treeKeys = trees.length ? trees : ['tree-fb'];

  /** Ajusta um protótipo ao contorno desejado e devolve a escala e as dimensões finais. */
  const fit = (key: string, w: number, d: number, maxH = 60) => {
    const bx = B.box(key)!;
    const size = bx.getSize(new THREE.Vector3());
    let s = Math.min(w / size.x, d / size.z);
    if (size.y * s > maxH) s = maxH / size.y;
    return { s, w: size.x * s, h: size.y * s, d: size.z * s };
  };
  const scaledToHeight = (key: string, h: number) => h / B.box(key)!.getSize(new THREE.Vector3()).y;

  /** Prédio virado para `yaw` (frente +Z do modelo), fachada alinhada à linha (fx,fz). */
  const building = (key: string, fx: number, fz: number, yaw: number, w: number, d: number, maxH = 60) => {
    const f = fit(key, w, d, maxH);
    const nx = Math.sin(yaw), nz = Math.cos(yaw);
    const cx = fx - nx * (f.d / 2), cz = fz - nz * (f.d / 2);
    B.place(key, cx, CURB, cz, yaw, f.s);
    col(cx, CURB + f.h / 2, cz, f.w / 2, f.h / 2, f.d / 2, yaw);
    return { ...f, cx, cz };
  };

  const shopSign = (name: string, fx: number, fz: number, yaw: number, width: number, y: number) => {
    const [bg, fg] = pick(SHOP_COLORS);
    const r = atlas.board(name, [name.toUpperCase()], bg, fg, 640, 112, 'bold 52px Helvetica, Arial, sans-serif');
    const h = Math.min(1.1, width / r.aspect);
    signs.panel(r, fx + Math.sin(yaw) * 0.12, y, fz + Math.cos(yaw) * 0.12, yaw, h, false);
  };

  // muro reto: segmento de (x0,z0) a (x1,z1)
  const wall = (x0: number, z0: number, x1: number, z1: number, h: number, color: string, key = 'wall', t = 0.16) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.3) return;
    const yaw = Math.atan2(x1 - x0, z1 - z0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    B.place(key, cx, CURB, cz, yaw, new THREE.Vector3(t, h, len), color);
    col(cx, CURB + h / 2, cz, t / 2, h / 2, len / 2, yaw);
  };

  // ---------- quadras ----------
  let shopIdx = 0;
  for (const b of BLOCKS) {
    const ix0 = b.x0 + SIDEWALK, ix1 = b.x1 - SIDEWALK, iz0 = b.z0 + SIDEWALK, iz1 = b.z1 - SIDEWALK;
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    const zm = (iz0 + iz1) / 2;
    switch (b.type) {
      case 'residencial': residential(b, ix0, ix1, iz0, iz1, zm); break;
      case 'comercial': {
        for (const [front, yaw] of [[iz0, Math.PI], [iz1, 0]] as [number, number][]) {
          let x = ix0 + 1;
          while (x < ix1 - 10) {
            const w = Math.min(14 + Math.floor(rand() * 6), ix1 - 1 - x);
            const tall = skyscrapers.length && rand() < 0.25 && Math.abs(b.x0) < 20;
            const key = tall ? pick(skyscrapers) : commercial.length ? pick(commercial) : null;
            if (key) building(key, x + w / 2, front, yaw, w - 1, 15, tall ? 40 : 16);
            else {
              const h = 6 + rand() * 10;
              if (!B.has(`fbb${w}`)) B.fromParts(`fbb${w}`, fallbackBuildingParts(mats, w - 1, 1, 14));
              B.place(`fbb${w}`, x + w / 2, CURB, front - Math.cos(yaw) * 7, yaw, new THREE.Vector3(1, h, 1), pick(WALL_COLORS));
              col(x + w / 2, CURB + h / 2, front - Math.cos(yaw) * 7, (w - 1) / 2, h / 2, 7);
            }
            shopSign(SHOPS[shopIdx++ % SHOPS.length], x + w / 2, front, yaw === 0 ? 0 : Math.PI, w - 2, CURB + 3.6);
            x += w;
          }
        }
        break;
      }
      case 'praca': {
        B.place('fountain', cx, CURB, cz);
        physics.cylinder(cx, CURB + 0.4, cz, 0.4, 4.4); colliders++;
        for (let a = 0; a < 8; a++) {
          const ang = (a / 8) * Math.PI * 2 + Math.PI / 8;
          B.place('bench', cx + Math.cos(ang) * 17.5, CURB, cz + Math.sin(ang) * 17.5, -ang - Math.PI / 2);
        }
        for (let i = 0; i < 28 * propDensity; i++) {
          const x = ix0 + 3 + rand() * (ix1 - ix0 - 6), z = iz0 + 3 + rand() * (iz1 - iz0 - 6);
          const r = Math.hypot(x - cx, z - cz);
          if (Math.abs(x - cx) < 4 || Math.abs(z - cz) < 4 || (r > 10 && r < 18)) continue;
          tree(x, z, rand() < 0.5);
        }
        for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) B.place('streetlight', cx + sx * 20, CURB, cz + sz * 3.5, sz > 0 ? Math.PI : 0, 0.6);
        break;
      }
      case 'industrial':
      case 'oficina': {
        const key = industrial.length ? pick(industrial) : null;
        if (key) {
          building(key, cx - 10, iz1 - 26, Math.PI, 30, 24, 14);
          if (industrial.length > 1) building(pick(industrial), ix1 - 14, iz1 - 20, Math.PI, 20, 18, 12);
        } else {
          B.fromParts('ind-fb', fallbackBuildingParts(mats, 30, 1, 22));
          B.place('ind-fb', cx - 8, CURB, iz1 - 13, 0, new THREE.Vector3(1, 9, 1), '#d9d6cf');
          col(cx - 8, CURB + 4.5, iz1 - 13, 15, 4.5, 11);
        }
        for (let i = 0; i < 5; i++) B.place('container', ix0 + 6 + i * 3, CURB, iz0 + 10 + (i % 2) * 7, Math.PI / 2, 1, pick(['#1f6f8b', '#b23a48', '#e09f3e', '#3c6e47']));
        for (let i = 0; i < 5; i++) col(ix0 + 6 + i * 3, CURB + 1.3, iz0 + 10 + (i % 2) * 7, 1.2, 1.3, 3);
        // muro de divisa com portão aberto para a rua norte
        wall(ix0, iz1, ix1, iz1, 2.2, '#cfcac0');
        wall(ix0, iz0, ix0, iz1, 2.2, '#cfcac0');
        wall(ix1, iz0, ix1, iz1, 2.2, '#cfcac0');
        if (b.type === 'oficina') {
          const r = atlas.board('oficina', ['OFICINA ZECA MOTORS', 'MECÂNICA • SUSPENSÃO • FREIOS'], '#1b1f24', '#f2b705', 768, 192);
          signs.panel(r, cx + 14, CURB + 3.4, iz0 + 0.5, Math.PI, 2.2);
          signs.pole(cx + 12.2, iz0 + 0.5, CURB, 2.3, 0.07);
          signs.pole(cx + 15.8, iz0 + 0.5, CURB, 2.3, 0.07);
        }
        break;
      }
      case 'mercado': {
        const key = industrial.length ? pick(industrial) : commercial.length ? pick(commercial) : null;
        const fz = iz1 - 22;
        if (key) building(key, cx, fz, Math.PI, ix1 - ix0 - 10, 20, 11);
        const r = atlas.board('mercado', ['MERCADO BOM PREÇO'], '#c1121f', '#ffffff', 1024, 160, 'bold 96px Helvetica, Arial, sans-serif');
        signs.panel(r, cx, CURB + 7, fz - 0.4, Math.PI, 2.4, false);
        for (let x = ix0 + 6; x < ix1 - 4; x += 16) B.place('streetlight', x, CURB, iz0 + 26, 0, 0.9);
        break;
      }
      case 'posto': {
        const gx = cx - 8, gz = iz0 + 12;
        const stripe = new THREE.MeshStandardMaterial({ color: 0x0b4ea2, roughness: 0.4 });
        const pumpMat = new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.4 });
        if (!B.has('canopy')) { B.fromParts('canopy', canopyParts(mats, 22, 13, 5.4, stripe)); B.fromParts('pump', pumpParts(mats, pumpMat)); }
        B.place('canopy', gx, CURB, gz);
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) col(gx + sx * 9, CURB + 2.7, gz + sz * 4.5, 0.25, 2.7, 0.25);
        for (const px of [-5, 5]) { B.place('pump', gx + px, CURB, gz, 0); col(gx + px, CURB + 0.6, gz, 2.1, 0.6, 0.6); }
        const r = atlas.board('posto', ['AUTO POSTO AVENIDA', 'GASOLINA  6,19', 'ETANOL  4,29', 'DIESEL  5,89'], '#0b4ea2', '#ffffff', 512, 512, 'bold 52px Helvetica, Arial, sans-serif');
        signs.panel(r, ix0 + 3, CURB + 4.5, iz0 + 2, Math.PI * 0.75, 3);
        signs.pole(ix0 + 3, iz0 + 2, CURB, 3.0, 0.12);
        col(ix0 + 3, CURB + 3, iz0 + 2, 0.2, 3, 0.2);
        const store = commercial.length ? pick(commercial) : null;
        if (store) building(store, gx + 22, iz0 + 6, Math.PI, 14, 12, 7);
        for (let x = cx + 18; x < ix1 - 10; x += 16) {
          const k = commercial.length ? pick(commercial) : null;
          if (k) building(k, x + 7, iz1, 0, 14, 14, 14);
          shopSign(SHOPS[shopIdx++ % SHOPS.length], x + 7, iz1, 0, 12, CURB + 3.6);
        }
        break;
      }
      case 'concessionaria': {
        // showroom envidraçado procedural
        if (!B.has('showroom')) {
          const w = 34, d = 16, h = 7.5;
          B.fromParts('showroom', [
            { geometry: merge([metricBox(w, 0.6, d, 0, h - 0.3, 0), metricBox(w, 0.3, d, 0, 0.15, 0), metricBox(0.6, h, d, -w / 2, h / 2, 0), metricBox(w, h, 0.4, 0, h / 2, -d / 2)]), material: mats.frame },
            { geometry: merge([metricBox(w - 0.6, h - 0.9, 0.08, 0, (h - 0.6) / 2 + 0.15, d / 2), metricBox(0.08, h - 0.9, d, w / 2, (h - 0.6) / 2 + 0.15, 0)]), material: mats.glass },
          ]);
        }
        const sx = cx, sz = iz0 + 22;
        B.place('showroom', sx, CURB, sz, Math.PI);
        col(sx, CURB + 3.75, sz, 17, 3.75, 8);
        const r = atlas.board('concessionaria', ['PRO MOTORS VEÍCULOS'], '#0a0f1a', '#2f8bff', 1024, 160, 'bold 92px Helvetica, Arial, sans-serif');
        signs.panel(r, sx, CURB + 8.6, sz - 8.3, Math.PI, 2.2, false);
        break;
      }
      case 'estacionamento': {
        B.fromParts('booth', [{ geometry: metricBox(2.2, 2.6, 2.2, 0, 1.3, 0), material: mats.plaster }]);
        B.place('booth', ix0 + 4, CURB, iz0 + 3, 0, 1, '#f1dca0');
        col(ix0 + 4, CURB + 1.3, iz0 + 3, 1.1, 1.3, 1.1);
        const r = atlas.board('estac', ['ESTACIONAMENTO', 'CENTRAL  •  R$ 8/h'], '#f2c14e', '#1b1f24', 512, 192);
        signs.panel(r, ix0 + 8, CURB + 2.8, iz0 + 0.6, Math.PI, 1.4);
        signs.pole(ix0 + 8, iz0 + 0.6, CURB, 2.1, 0.05);
        for (let x = ix0 + 6; x < ix1 - 4; x += 18) B.place('streetlight', x, CURB, iz0 + 26, 0, 0.9);
        break;
      }
    }
  }

  function tree(x: number, z: number, palm: boolean) {
    const key = palm ? pick(palmKeys) : pick(treeKeys);
    const h = palm ? 6.5 + rand() * 3 : 5 + rand() * 2.5;
    B.place(key, x, CURB, z, rand() * Math.PI * 2, scaledToHeight(key, h));
    physics.cylinder(x, CURB + 1.5, z, 1.5, palm ? 0.22 : 0.3); colliders++;
  }

  function residential(b: Block, ix0: number, ix1: number, iz0: number, iz1: number, zm: number) {
    const n = Math.max(3, Math.floor((ix1 - ix0) / 12));
    const lotW = (ix1 - ix0) / n;
    for (const north of [true, false]) {
      const front = north ? iz0 : iz1;
      const dir = north ? 1 : -1; // para dentro do lote
      const yaw = north ? Math.PI : 0;
      for (let k = 0; k < n; k++) {
        const lx0 = ix0 + k * lotW;
        const vi = Math.floor(rand() * HOUSE_VARIANTS.length);
        const v = HOUSE_VARIANTS[vi];
        const color = pick(WALL_COLORS);
        const gateLeft = rand() < 0.5;
        const hx = lx0 + lotW / 2 + (gateLeft ? 1 : -1) * Math.max(0, (lotW - v.w) / 2 - 0.6);
        const hz = front + dir * (4.2 + v.d / 2);
        B.place(`house${vi}`, hx, CURB, hz, yaw, 1, color);
        col(hx, CURB + (v.h + v.rise) / 2, hz, v.w / 2, (v.h + v.rise) / 2, v.d / 2);
        // muro frontal com portão (garagem) e portão social
        const wallColor = rand() < 0.4 ? color : pick(['#e8e4da', '#d8d3c7', '#cfc7b8']);
        const gw = 3.2;
        const gx0 = gateLeft ? lx0 + 0.6 : lx0 + lotW - 0.6 - gw;
        const fz = front + dir * 0.1;
        wall(lx0, fz, gx0, fz, 1.7, wallColor);
        wall(gx0 + gw, fz, lx0 + lotW, fz, 1.7, wallColor);
        B.place('gate', gx0 + gw / 2, CURB, fz, 0, new THREE.Vector3(gw, 1.6, 0.06));
        col(gx0 + gw / 2, CURB + 0.8, fz, gw / 2, 0.8, 0.05);
        // entrada de garagem
        B.place('slab', gx0 + gw / 2, CURB - 0.11, front + dir * 2.3, 0, new THREE.Vector3(gw - 0.2, 0.125, 4.2));
        // divisa lateral
        if (k === 0) wall(lx0, front + dir * 0.2, lx0, zm, 1.9, '#d8d3c7');
        wall(lx0 + lotW, front + dir * 0.2, lx0 + lotW, zm, 1.9, '#d8d3c7');
        if (rand() < 0.5 * propDensity && bushes.length) {
          const bk = pick(bushes);
          B.place(bk, hx + (gateLeft ? -1 : 1) * (v.w / 2 - 0.5), CURB, front + dir * 1.6, rand() * 6, scaledToHeight(bk, 1.1));
        }
      }
    }
    wall(ix0, zm, ix1, zm, 1.9, '#d8d3c7');
  }

  // ---------- calçadas: postes, árvores, pontos de ônibus ----------
  const busStops: [number, number, number][] = [[-40, 8 + 1.6, 0], [40, -8 - 1.6, Math.PI], [8 + 1.6, -40, Math.PI / 2], [-8 - 1.6, 40, -Math.PI / 2]];
  for (const [x, z, yaw] of busStops) {
    B.place('shelter', x, CURB, z, yaw + Math.PI);
    col(x, CURB + 1.3, z, Math.abs(Math.sin(yaw)) > 0.5 ? 0.9 : 1.9, 1.3, Math.abs(Math.sin(yaw)) > 0.5 ? 1.9 : 0.9);
    const r = atlas.busStop();
    const ox = Math.cos(yaw) * 2.6, oz = -Math.sin(yaw) * 2.6;
    signs.panel(r, x + ox, CURB + 2.6, z + oz, yaw, 0.7);
    signs.pole(x + ox, z + oz, CURB, 2.25, 0.04);
  }
  const nearBus = (x: number, z: number) => busStops.some(([bx, bz]) => Math.hypot(bx - x, bz - z) < 5);
  for (const b of BLOCKS) {
    const sides: [number, number, number, number, number][] = [
      // x0, z0, x1, z1, yaw (frente do poste = para a rua)
      [b.x0 + b.corner[0] + 2, b.z0 + 0.55, b.x1 - b.corner[1] - 2, b.z0 + 0.55, Math.PI],
      [b.x0 + b.corner[3] + 2, b.z1 - 0.55, b.x1 - b.corner[2] - 2, b.z1 - 0.55, 0],
      [b.x0 + 0.55, b.z0 + b.corner[0] + 2, b.x0 + 0.55, b.z1 - b.corner[3] - 2, -Math.PI / 2],
      [b.x1 - 0.55, b.z0 + b.corner[1] + 2, b.x1 - 0.55, b.z1 - b.corner[2] - 2, Math.PI / 2],
    ];
    for (const [x0, z0, x1, z1, yaw] of sides) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const avenue = (yaw === 0 || yaw === Math.PI) ? Math.abs((yaw === 0 ? b.z1 + 8 : b.z0 - 8)) < 1 : Math.abs((yaw > 0 ? b.x1 + 8 : b.x0 - 8)) < 1;
      for (let s = 4; s < len - 2; s += 30) {
        const t = s / len;
        const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        if (nearBus(x, z)) continue;
        B.place('streetlight', x, CURB, z, yaw);
        physics.cylinder(x, CURB + 2, z, 2, 0.13); colliders++;
        const t2 = (s + 15) / len;
        if (t2 < 1 && rand() < propDensity) {
          const tx = x0 + (x1 - x0) * t2, tz = z0 + (z1 - z0) * t2;
          if (!nearBus(tx, tz)) tree(tx + Math.sin(yaw) * -0.5, tz + Math.cos(yaw) * -0.5, avenue || rand() < 0.3);
        }
      }
    }
  }

  // ---------- cruzamentos: semáforos, PARE, preferência, nomes de rua ----------
  const signals: SignalHead[] = [];
  const lampPositions: { pos: THREE.Vector3; head: number; slot: number }[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (const node of NODES) {
    if (node.deadEnd || node.z === HIGHWAY.z) continue;
    const incident = EDGES.filter((e) => e.a === node.id || e.b === node.id);
    for (const e of incident) {
      const other = NODES[e.a === node.id ? e.b : e.a];
      const len = Math.hypot(other.x - node.x, other.z - node.z);
      const dx = (node.x - other.x) / len, dz = (node.z - other.z) / len; // sentido de chegada ao nó
      const rx = -dz, rz = dx; // direita de quem chega
      const clr = nodeClearance(node, e);
      const horizontal = Math.abs(dz) < 0.5;
      const sx = node.x - dx * (clr + 5.6) + rx * (e.half + 0.9);
      const sz = node.z - dz * (clr + 5.6) + rz * (e.half + 0.9);
      const faceYaw = Math.atan2(-dx, -dz);
      if (node.signal) {
        const yaw = faceYaw;
        B.place('trafficlight', sx, CURB, sz, yaw);
        physics.cylinder(sx, CURB + 3, sz, 3, 0.14); colliders++;
        const head = signals.length;
        signals.push({ node: node.id, horizontal, lampBase: lampPositions.length });
        const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
        tl.lamps.forEach((pair, slot) => pair.forEach((p) => lampPositions.push({ pos: p.clone().applyQuaternion(q).add(new THREE.Vector3(sx, CURB, sz)), head, slot })));
      } else if (node.roundabout) {
        signs.panel(atlas.yieldSign(), sx, CURB + 2.3, sz, faceYaw, 0.8);
        signs.pole(sx, sz, CURB, 2.0);
      } else if (!horizontal) {
        signs.panel(atlas.stop(), sx, CURB + 2.3, sz, faceYaw, 0.75);
        signs.pole(sx, sz, CURB, 2.0);
      }
    }
    // placas com nomes das ruas (esquina NE)
    if (LINES.includes(node.x) && LINES.includes(node.z) && !node.roundabout) {
      const px = node.x + roadHalf(node.x) + 1.2, pz = node.z - roadHalf(node.z) - 1.2;
      signs.pole(px, pz, CURB, 3.1, 0.05);
      signs.panel(atlas.street(STREET_NAMES_Z[node.z]), px - 0.9, CURB + 3.0, pz, 0, 0.42);
      signs.panel(atlas.street(STREET_NAMES_X[node.x]), px, CURB + 2.5, pz + 0.9, Math.PI / 2, 0.42);
    }
  }
  // limites de velocidade (um por aresta)
  for (const e of EDGES) {
    const A = NODES[e.a], Bn = NODES[e.b];
    const len = Math.hypot(Bn.x - A.x, Bn.z - A.z);
    const dx = (Bn.x - A.x) / len, dz = (Bn.z - A.z) / len;
    const s = nodeClearance(A, e) + 14;
    if (s > len - 10) continue;
    const off = e.half + (e.name === HIGHWAY.name ? 2.2 : 0.9);
    const x = A.x + dx * s - dz * off, z = A.z + dz * s + dx * off;
    const y = e.name === HIGHWAY.name ? 0 : CURB;
    signs.panel(atlas.speed(e.speed), x, y + 2.3, z, Math.atan2(-dx, -dz), 0.7);
    signs.pole(x, z, y, 2.0);
  }
  // rotatória: palmeiras na ilha
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const k = pick(palmKeys);
    B.place(k, ROUNDABOUT.x + Math.cos(a) * 2.5, CURB, ROUNDABOUT.z + Math.sin(a) * 2.5, a, scaledToHeight(k, 8));
  }
  physics.cylinder(ROUNDABOUT.x, CURB + 1.5, ROUNDABOUT.z, 1.5, 3.2); colliders++;

  // ---------- rodovia: defensas e bloqueios ----------
  const gaps = CONNECTORS.map((c) => c.x);
  const railZ = [HIGHWAY.z - HIGHWAY.half - 0.6, HIGHWAY.z + HIGHWAY.half + 0.6];
  for (const [ri, rz] of railZ.entries()) {
    let x = HIGHWAY.x0;
    while (x < HIGHWAY.x1) {
      let x1 = Math.min(x + 24, HIGHWAY.x1);
      if (ri === 0) for (const g of gaps) if (x < g + 9 && x1 > g - 9) x1 = Math.min(x1, g - 9);
      if (x1 - x > 2) {
        const key = `rail${Math.round(x1 - x)}`;
        if (!B.has(key)) B.fromParts(key, guardrailParts(mats, Math.round(x1 - x)));
        B.place(key, (x + x1) / 2, 0, rz, ri === 0 ? Math.PI : 0);
        col((x + x1) / 2, 0.5, rz, (x1 - x) / 2, 0.5, 0.1);
      }
      x = x1;
      if (ri === 0) for (const g of gaps) if (x >= g - 9.5 && x < g + 9) x = g + 9;
    }
  }
  for (const ex of [HIGHWAY.x0 - 1, HIGHWAY.x1 + 1]) {
    B.place('wall', ex, -CURB, HIGHWAY.z, 0, new THREE.Vector3(0.6, 1.0, HIGHWAY.half * 2 + 2), '#e8e4da');
    col(ex, 0.6, HIGHWAY.z, 0.3, 0.8, HIGHWAY.half + 1);
    const r = atlas.board('interd', ['VIA INTERDITADA', 'OBRAS — DESVIO'], '#f77f00', '#111', 512, 192);
    signs.panel(r, ex - Math.sign(ex) * 0.4, 1.9, HIGHWAY.z, ex > 0 ? -Math.PI / 2 : Math.PI / 2, 1.3);
  }
  // limites do mapa (muros invisíveis atrás da berma)
  for (const [x, z, hx, hz] of [[MAP_HALF + 1, 0, 1, MAP_HALF], [-MAP_HALF - 1, 0, 1, MAP_HALF], [0, MAP_HALF + 1, MAP_HALF, 1], [0, -MAP_HALF - 1, MAP_HALF, 1]]) {
    col(x, 10, z, hx, 20, hz);
  }

  // ---------- montagem ----------
  group.add(B.build());
  group.add(signs.build(mats.metal));
  let lamps: THREE.InstancedMesh | null = null;
  if (lampPositions.length) {
    lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }), lampPositions.length);
    const m = new THREE.Matrix4();
    lampPositions.forEach((l, i) => {
      m.makeTranslation(l.pos.x, l.pos.y, l.pos.z);
      lamps!.setMatrixAt(i, m);
      lamps!.setColorAt(i, new THREE.Color(0x222222));
    });
    lamps.computeBoundingSphere();
    group.add(lamps);
  }
  return { group, signals, lamps, atlas, plates: new SignAtlas(1024), stats: { ...B.stats(), colliders }, kenneyUsed };
}
