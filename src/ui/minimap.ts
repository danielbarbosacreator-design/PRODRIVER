import { BLOCKS, CITY_HALF, CONNECTORS, EDGES, HIGHWAY, MAP_HALF, NODES, POIS, ROUNDABOUT, blockSdf, dirtMask } from '../world/layout';

const PX_PER_M = 2;
const POI_ICON: Record<string, string> = { mirante: '🔭', posto: '⛽', vila: '⛪', fazenda: '🌾', lago: '💧', ponte: '🌉' };

/** Mapa base pré-renderizado (uma vez) a partir da mesma rede viária usada pelo trânsito/GPS. */
function renderBaseMap() {
  const size = MAP_HALF * 2 * PX_PER_M;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const X = (x: number) => (x + MAP_HALF) * PX_PER_M;
  // terreno
  g.fillStyle = '#0f1a14';
  g.fillRect(0, 0, size, size);
  const step = 4;
  for (let z = -MAP_HALF; z < MAP_HALF; z += step) for (let x = -MAP_HALF; x < MAP_HALF; x += step) {
    if (Math.abs(x) < CITY_HALF && Math.abs(z) < CITY_HALF) continue;
    if (dirtMask(x, z) > 0.5) { g.fillStyle = '#3a2f22'; g.fillRect(X(x), X(z), step * PX_PER_M, step * PX_PER_M); }
  }
  // asfalto
  g.fillStyle = '#566173';
  g.fillRect(X(-CITY_HALF), X(-CITY_HALF), CITY_HALF * 2 * PX_PER_M, CITY_HALF * 2 * PX_PER_M);
  g.fillRect(X(-MAP_HALF), X(HIGHWAY.z - HIGHWAY.half), size, HIGHWAY.half * 2 * PX_PER_M);
  for (const cn of CONNECTORS) g.fillRect(X(cn.x - 5), X(cn.z0), 10 * PX_PER_M, (cn.z1 - cn.z0 + 2) * PX_PER_M);
  // quadras
  for (const b of BLOCKS) {
    const img = g.createImageData(Math.ceil((b.x1 - b.x0) * PX_PER_M), Math.ceil((b.z1 - b.z0) * PX_PER_M));
    const col = b.type === 'praca' ? [46, 96, 52] : b.type === 'residencial' ? [32, 39, 50] : b.type === 'industrial' || b.type === 'oficina' ? [40, 42, 46] : [36, 42, 54];
    for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
      const x = b.x0 + i / PX_PER_M, z = b.z0 + j / PX_PER_M;
      const d = blockSdf(b, x, z);
      if (d > 0) continue;
      const k = (j * img.width + i) * 4;
      const edge = d > -3;
      img.data[k] = edge ? 24 : col[0]; img.data[k + 1] = edge ? 30 : col[1]; img.data[k + 2] = edge ? 40 : col[2]; img.data[k + 3] = 255;
    }
    g.putImageData(img, X(b.x0), X(b.z0));
  }
  g.fillStyle = '#2c5a35';
  g.beginPath(); g.arc(X(ROUNDABOUT.x), X(ROUNDABOUT.z), ROUNDABOUT.island * PX_PER_M, 0, Math.PI * 2); g.fill();
  // eixos das vias
  g.strokeStyle = 'rgba(120,170,255,0.18)';
  g.lineWidth = 1.5;
  for (const e of EDGES) { const a = NODES[e.a], b = NODES[e.b]; g.beginPath(); g.moveTo(X(a.x), X(a.z)); g.lineTo(X(b.x), X(b.z)); g.stroke(); }
  return c;
}

export class Minimap {
  readonly el: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  readonly base: HTMLCanvasElement;
  private size = 250;
  private zoom = 1.1; // px de tela por px do mapa
  /** mapa do mundo aberto (4 × 4 km, 0,5 px/m) e seus pontos de interesse */
  private world: HTMLCanvasElement | null = null;
  private worldHalf = 2000;
  private worldPois: { x: number; z: number; label: string; kind: string }[] = [];
  setWorld(canvas: HTMLCanvasElement, half: number, pois: { x: number; z: number; label: string; kind: string }[]) {
    this.world = canvas; this.worldHalf = half; this.worldPois = pois;
  }

  constructor(parent: HTMLElement) {
    this.base = renderBaseMap();
    this.el = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio);
    this.el.width = this.el.height = this.size * dpr;
    this.el.className = 'minimap';
    this.g = this.el.getContext('2d')!;
    this.g.scale(dpr, dpr);
    parent.appendChild(this.el);
  }

  draw(px: number, pz: number, fx: number, fz: number, speedKmh: number, npcs: { x: number; z: number }[]) {
    const g = this.g, s = this.size, r = s / 2;
    // px de tela por metro: afasta com a velocidade (rodovia)
    const pxm = this.zoom * PX_PER_M * (1 - Math.min(0.55, speedKmh / 260));
    const zoom = pxm / PX_PER_M;
    g.clearRect(0, 0, s, s);
    g.save();
    g.beginPath(); g.arc(r, r, r - 14, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#0a0f18'; g.fillRect(0, 0, s, s);
    g.translate(r, r + 22);
    const rot = -Math.PI / 2 - Math.atan2(fz, fx);
    g.rotate(rot);
    g.scale(pxm, pxm);
    g.translate(-px, -pz);
    if (this.world) g.drawImage(this.world, -this.worldHalf, -this.worldHalf, this.worldHalf * 2, this.worldHalf * 2);
    if (Math.abs(px) < MAP_HALF + 400 && Math.abs(pz) < MAP_HALF + 400) g.drawImage(this.base, -MAP_HALF, -MAP_HALF, MAP_HALF * 2, MAP_HALF * 2);
    g.fillStyle = '#f2b705';
    for (const n of npcs) { g.beginPath(); g.arc(n.x, n.z, 2.6 / pxm * 1.6, 0, Math.PI * 2); g.fill(); }
    g.font = `${14 / pxm}px system-ui`;
    g.textAlign = 'center';
    for (const p of POIS) g.fillText(p.icon, p.x, p.z);
    g.font = `${13 / pxm}px system-ui`;
    for (const p of this.worldPois) g.fillText(POI_ICON[p.kind] ?? '•', p.x, p.z);
    g.restore();
    // jogador
    g.save();
    g.translate(r, r + 22);
    g.shadowColor = '#2f8bff'; g.shadowBlur = 12;
    g.fillStyle = '#2f8bff'; g.strokeStyle = '#ffffff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 9); g.lineTo(0, 4); g.lineTo(-9, 9); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // aro neon
    g.save();
    g.lineWidth = 3; g.strokeStyle = '#2f8bff'; g.shadowColor = '#2f8bff'; g.shadowBlur = 14;
    g.beginPath(); g.arc(r, r, r - 12, 0, Math.PI * 2); g.stroke();
    g.shadowBlur = 0; g.lineWidth = 5; g.strokeStyle = 'rgba(8,12,20,0.95)';
    g.beginPath(); g.arc(r, r, r - 5.5, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 3; g.strokeStyle = '#5fc3ff'; g.shadowColor = '#5fc3ff'; g.shadowBlur = 10;
    for (const a0 of [Math.PI * 0.62, Math.PI * 1.62, Math.PI * 2.12]) { g.beginPath(); g.arc(r, r, r - 5.5, a0, a0 + 0.42); g.stroke(); }
    g.restore();
    // norte (gira com o mapa)
    const nAng = rot - Math.PI / 2;
    const nx = r + Math.cos(nAng) * (r - 8), ny = r + Math.sin(nAng) * (r - 8);
    g.fillStyle = '#070b12'; g.beginPath(); g.arc(nx, ny, 9, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#2f8bff'; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = '#e8eef8'; g.font = 'bold 11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', nx, ny + 0.5);
  }

  /** Mapa completo (tecla M). */
  drawFull(canvas: HTMLCanvasElement, px: number, pz: number, fx: number, fz: number) {
    const g = canvas.getContext('2d')!;
    const w = canvas.width, h = canvas.height;
    const half = this.world ? this.worldHalf : MAP_HALF;
    const sc = Math.min(w, h) / (half * 2); // px por metro
    g.clearRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h / 2);
    g.scale(sc, sc);
    if (this.world) g.drawImage(this.world, -half, -half, half * 2, half * 2);
    g.drawImage(this.base, -MAP_HALF, -MAP_HALF, MAP_HALF * 2, MAP_HALF * 2);
    g.textAlign = 'center';
    g.fillStyle = '#fff';
    if (!this.world) {
      g.font = `bold ${13 / sc}px system-ui`;
      for (const p of POIS) g.fillText(`${p.icon} ${p.label}`, p.x, p.z);
    } else {
      g.font = `bold ${15 / sc}px system-ui`;
      g.fillText('🏙️ Cidade', 0, -30);
      for (const p of this.worldPois) g.fillText(`${POI_ICON[p.kind] ?? '•'} ${p.label}`, p.x, p.z);
    }
    g.translate(px, pz);
    g.rotate(Math.atan2(fz, fx) + Math.PI / 2);
    g.fillStyle = '#2f8bff'; g.strokeStyle = '#fff'; g.lineWidth = 2 / sc;
    const k = 1 / sc;
    g.beginPath(); g.moveTo(0, -12 * k); g.lineTo(8 * k, 9 * k); g.lineTo(0, 4 * k); g.lineTo(-8 * k, 9 * k); g.closePath(); g.fill(); g.stroke();
    g.restore();
  }
}
