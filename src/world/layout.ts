import type { SurfaceId } from '../physics/surfaces';

/**
 * Bairro inicial (~500 × 500 m) — cidade fictícia inspirada em cidades médias do Sul do Brasil.
 * Uma única fonte de verdade para geometria, colisões, superfícies, trânsito, GPS e minimapa.
 * Eixos: +X = leste, +Z = sul (norte = -Z). Mão de direção: à direita.
 */
export const MAP_HALF = 250;
export const LINES = [-160, -80, 0, 80, 160];
export const CITY_HALF = 165;
export const CURB = 0.12;
export const SIDEWALK = 3;
export const LANE_W = 3.5;

export const roadHalf = (v: number) => (v === 0 ? 8 : 5);
export const lanesPerDir = (v: number) => (v === 0 ? 2 : 1);

export const STREET_NAMES_Z: Record<number, string> = { [-160]: 'R. Serra Dourada', [-80]: 'R. dos Ipês', 0: 'Av. Beira-Rio', 80: 'R. das Bromélias', 160: 'R. Lagoa Azul' };
export const STREET_NAMES_X: Record<number, string> = { [-160]: 'R. Pedra Branca', [-80]: 'R. Vale Verde', 0: 'Av. das Hortênsias', 80: 'R. Marechal Rocha', 160: 'R. Bela Vista' };

export const HIGHWAY = { z: 215, half: 9, x0: -246, x1: 246, lanes: 2, name: 'Rod. Litorânea', speed: 80 };
export const CONNECTORS = [
  { x: -80, z0: CITY_HALF, z1: HIGHWAY.z - HIGHWAY.half },
  { x: 160, z0: CITY_HALF, z1: HIGHWAY.z - HIGHWAY.half },
];
export const ROUNDABOUT = { x: 80, z: 0, island: 6.5, ringRadius: 10.5 };
export const SIGNALS: [number, number][] = [[0, -80], [0, 0], [0, 80], [-80, 0]];

export type BlockType = 'residencial' | 'praca' | 'comercial' | 'industrial' | 'mercado' | 'posto' | 'concessionaria' | 'estacionamento' | 'oficina';

export interface Block {
  i: number; j: number;
  x0: number; x1: number; z0: number; z1: number;
  type: BlockType;
  corner: [number, number, number, number]; // raios: NO, NE, SE, SO  (x0z0, x1z0, x1z1, x0z1)
  name?: string;
}

const TYPES: BlockType[][] = [
  // j = 0 (norte) ... 3 (sul); i = 0 (oeste) ... 3 (leste)
  ['residencial', 'residencial', 'oficina', 'industrial'],
  ['residencial', 'praca', 'comercial', 'residencial'],
  ['mercado', 'comercial', 'posto', 'residencial'],
  ['residencial', 'concessionaria', 'estacionamento', 'residencial'],
];
const NAMES: Partial<Record<BlockType, string>> = {
  praca: 'Praça das Flores', mercado: 'Mercado Bom Preço', posto: 'Auto Posto Avenida', concessionaria: 'Pro Motors Veículos', oficina: 'Oficina Zeca Motors', estacionamento: 'Estacionamento Central',
};

export const BLOCKS: Block[] = [];
for (let j = 0; j < 4; j++) {
  for (let i = 0; i < 4; i++) {
    const x0 = LINES[i] + roadHalf(LINES[i]);
    const x1 = LINES[i + 1] - roadHalf(LINES[i + 1]);
    const z0 = LINES[j] + roadHalf(LINES[j]);
    const z1 = LINES[j + 1] - roadHalf(LINES[j + 1]);
    const corner: [number, number, number, number] = [4, 4, 4, 4];
    const near = (x: number, z: number) => Math.abs(x - ROUNDABOUT.x) < 10 && Math.abs(z - ROUNDABOUT.z) < 10;
    if (near(LINES[i], LINES[j])) corner[0] = 12;
    if (near(LINES[i + 1], LINES[j])) corner[1] = 12;
    if (near(LINES[i + 1], LINES[j + 1])) corner[2] = 12;
    if (near(LINES[i], LINES[j + 1])) corner[3] = 12;
    const type = TYPES[j][i];
    BLOCKS.push({ i, j, x0, x1, z0, z1, type, corner, name: NAMES[type] });
  }
}

/** Distância assinada a um retângulo com cantos arredondados (negativa = dentro). */
export function blockSdf(b: Block, x: number, z: number) {
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  const hx = (b.x1 - b.x0) / 2;
  const hz = (b.z1 - b.z0) / 2;
  const east = x > cx;
  const south = z > cz;
  const r = b.corner[!south ? (east ? 1 : 0) : east ? 2 : 3];
  const qx = Math.abs(x - cx) - (hx - r);
  const qz = Math.abs(z - cz) - (hz - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r;
}

export function blockAt(x: number, z: number): Block | null {
  if (Math.abs(x) > CITY_HALF || Math.abs(z) > CITY_HALF) return null;
  for (const b of BLOCKS) {
    if (x < b.x0 - 0.1 || x > b.x1 + 0.1 || z < b.z0 - 0.1 || z > b.z1 + 0.1) continue;
    if (blockSdf(b, x, z) <= 0) return b;
  }
  return null;
}

export function inHighway(x: number, z: number) {
  if (Math.abs(z - HIGHWAY.z) <= HIGHWAY.half && x >= HIGHWAY.x0 - 4 && x <= HIGHWAY.x1 + 4) return true;
  for (const c of CONNECTORS) if (Math.abs(x - c.x) <= 5 && z >= c.z0 - 1 && z <= c.z1 + 1) return true;
  return false;
}

export function inRoundaboutIsland(x: number, z: number) {
  return Math.hypot(x - ROUNDABOUT.x, z - ROUNDABOUT.z) < ROUNDABOUT.island;
}

// ---------------- terreno externo ----------------
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Pista de terra oval nas colinas a leste. */
export const DIRT_TRACK = { cx: 208, cz: -20, rx: 24, rz: 150, half: 4 };

export function dirtTrackDist(x: number, z: number) {
  const dx = (x - DIRT_TRACK.cx) / DIRT_TRACK.rx;
  const dz = (z - DIRT_TRACK.cz) / DIRT_TRACK.rz;
  const d = Math.hypot(dx, dz);
  return Math.abs(d - 1) * Math.min(DIRT_TRACK.rx, DIRT_TRACK.rz) * 1.0;
}

/** Altura do terreno fora da área urbana (m). */
export function terrainHeight(x: number, z: number) {
  const cityFalloff = Math.max(smooth(CITY_HALF + 6, CITY_HALF + 40, Math.abs(x)), smooth(CITY_HALF + 6, CITY_HALF + 40, Math.abs(z)));
  // a máscara da rodovia antiga vale só dentro do mapa urbano (fora dele, o recorte vem do mundo aberto)
  const highwayMask = (1 - smooth(14, 30, Math.abs(z - HIGHWAY.z))) * (1 - smooth(250, 300, Math.abs(x)));
  let connMask = 0;
  if (z > CITY_HALF - 5) for (const c of CONNECTORS) connMask = Math.max(connMask, 1 - smooth(8, 22, Math.abs(x - c.x)));
  let h = 0;
  // colinas a leste e ao norte
  const hills = Math.sin(x * 0.045) * Math.cos(z * 0.031) * 2.2 + Math.sin(z * 0.07 + x * 0.02) * 1.3 + 2.4;
  const east = smooth(CITY_HALF + 8, CITY_HALF + 36, x);
  const north = smooth(CITY_HALF + 8, CITY_HALF + 40, -z);
  h += Math.max(east, north * 0.7) * Math.max(0, hills);
  // (sem berma nas bordas: o mapa continua no mundo aberto)
  // pista de terra levemente nivelada
  const td = dirtTrackDist(x, z);
  h *= 1 - 0.55 * (1 - smooth(DIRT_TRACK.half, DIRT_TRACK.half + 8, td));
  h *= cityFalloff;
  h *= 1 - Math.max(highwayMask, connMask);
  return h - 0.02;
}

export function dirtMask(x: number, z: number) {
  const td = dirtTrackDist(x, z);
  const track = 1 - smooth(DIRT_TRACK.half - 1, DIRT_TRACK.half + 1.5, td);
  const patches = smooth(0.55, 0.75, Math.sin(x * 0.06) * Math.cos(z * 0.05) * 0.5 + Math.sin((x - z) * 0.021) * 0.5);
  const outside = Math.max(smooth(CITY_HALF + 2, CITY_HALF + 12, Math.abs(x)), smooth(CITY_HALF + 2, CITY_HALF + 12, Math.abs(z)));
  return Math.max(track, patches * outside * 0.9);
}

// ---------------- superfícies ----------------
export function surfaceAt(x: number, z: number): SurfaceId {
  if (inHighway(x, z)) return 'asphalt';
  if (Math.abs(x) <= CITY_HALF && Math.abs(z) <= CITY_HALF) {
    if (inRoundaboutIsland(x, z)) return 'grass';
    const b = blockAt(x, z);
    if (!b) return 'asphalt';
    if (blockSdf(b, x, z) > -SIDEWALK) return 'concrete';
    return interiorSurface(b, x, z);
  }
  return dirtMask(x, z) > 0.5 ? 'dirt' : 'grass';
}

export function interiorSurface(b: Block, x: number, z: number): SurfaceId {
  switch (b.type) {
    case 'praca': {
      const cx = (b.x0 + b.x1) / 2;
      const cz = (b.z0 + b.z1) / 2;
      if (Math.abs(x - cx) < 2.5 || Math.abs(z - cz) < 2.5 || Math.abs(Math.hypot(x - cx, z - cz) - 14) < 2) return 'concrete';
      return 'grass';
    }
    case 'mercado':
    case 'estacionamento':
      return 'asphalt';
    case 'comercial':
    case 'posto':
    case 'concessionaria':
      return 'concrete';
    case 'industrial':
    case 'oficina':
      return 'gravel';
    default:
      return 'grass';
  }
}

/** Altura do piso (para posicionar objetos): calçada/lotes elevados pelo meio-fio. */
export function groundHeight(x: number, z: number) {
  if (inHighway(x, z)) return 0;
  if (Math.abs(x) <= CITY_HALF && Math.abs(z) <= CITY_HALF) {
    if (inRoundaboutIsland(x, z)) return CURB;
    return blockAt(x, z) ? CURB : 0;
  }
  return terrainHeight(x, z);
}

// ---------------- rede viária (base do trânsito e do GPS) ----------------
export interface RoadNode { id: number; x: number; z: number; signal: boolean; roundabout: boolean; deadEnd: boolean }
export interface RoadEdge { a: number; b: number; lanes: number; half: number; speed: number; name: string }

export const NODES: RoadNode[] = [];
export const EDGES: RoadEdge[] = [];
const nodeIndex = new Map<string, number>();
function node(x: number, z: number, deadEnd = false) {
  const k = `${x},${z}`;
  if (!nodeIndex.has(k)) {
    const signal = SIGNALS.some(([sx, sz]) => sx === x && sz === z);
    const roundabout = x === ROUNDABOUT.x && z === ROUNDABOUT.z;
    nodeIndex.set(k, NODES.length);
    NODES.push({ id: NODES.length, x, z, signal, roundabout, deadEnd });
  }
  return nodeIndex.get(k)!;
}
for (const z of LINES) {
  for (let i = 0; i < LINES.length - 1; i++) {
    EDGES.push({ a: node(LINES[i], z), b: node(LINES[i + 1], z), lanes: lanesPerDir(z), half: roadHalf(z), speed: z === 0 ? 60 : 40, name: STREET_NAMES_Z[z] });
  }
}
for (const x of LINES) {
  for (let j = 0; j < LINES.length - 1; j++) {
    EDGES.push({ a: node(x, LINES[j]), b: node(x, LINES[j + 1]), lanes: lanesPerDir(x), half: roadHalf(x), speed: x === 0 ? 60 : 40, name: STREET_NAMES_X[x] });
  }
}
for (const c of CONNECTORS) {
  EDGES.push({ a: node(c.x, 160), b: node(c.x, HIGHWAY.z), lanes: 1, half: 5, speed: 50, name: STREET_NAMES_X[c.x] });
}
{
  const hx = [HIGHWAY.x0, ...CONNECTORS.map((c) => c.x).sort((a, b) => a - b), HIGHWAY.x1];
  for (let i = 0; i < hx.length - 1; i++) {
    const a = node(hx[i], HIGHWAY.z, i === 0);
    const b = node(hx[i + 1], HIGHWAY.z, i + 1 === hx.length - 1);
    EDGES.push({ a, b, lanes: HIGHWAY.lanes, half: HIGHWAY.half, speed: HIGHWAY.speed, name: HIGHWAY.name });
  }
}

/** Pontos de interesse (minimapa, futuras missões). */
export interface POI { id: string; label: string; x: number; z: number; icon: string }
export const POIS: POI[] = BLOCKS.filter((b) => b.name).map((b) => ({
  id: b.type, label: b.name!, x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2,
  icon: { praca: '🌳', mercado: '🛒', posto: '⛽', concessionaria: '🚗', oficina: '🔧', estacionamento: 'P' }[b.type as string] ?? '•',
}));

/** Bairros fictícios (placa de localização do HUD). */
export function districtAt(x: number, z: number) {
  if (x >= -222 && x <= -176 && Math.abs(z) <= 152) return 'Pista de Testes';
  if (inHighway(x, z)) return 'Rodovia Litorânea';
  if (Math.abs(x) <= CITY_HALF && Math.abs(z) <= CITY_HALF) {
    if (z < 0) return x < 0 ? 'Jardim das Acácias' : 'Vila Industrial';
    return x < 0 ? 'Centro' : 'Bela Vista';
  }
  return x > CITY_HALF ? 'Colinas do Leste' : 'Zona Rural';
}

export const SPAWN = { x: -40, z: 5.25, yaw: Math.PI / 2 }; // faixa externa, sentido leste
