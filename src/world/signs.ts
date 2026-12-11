import * as THREE from 'three';

/**
 * Atlas único de placas e letreiros (1 textura, 1 draw call para todas as placas).
 * Todos os nomes de ruas e estabelecimentos são fictícios.
 */
export interface AtlasRect { u0: number; v0: number; u1: number; v1: number; aspect: number }

export class SignAtlas {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  private shelves: { y: number; h: number; x: number }[] = [];
  private nextY = 0;
  private cache = new Map<string, AtlasRect>();

  constructor(readonly size = 2048) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = this.size;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
  }

  private alloc(key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void): AtlasRect {
    const hit = this.cache.get(key);
    if (hit) return hit;
    const pad = 4;
    // prateleiras (first-fit): reaproveita linhas de altura compatível
    let shelf = this.shelves.find((sh) => sh.h >= h && sh.h <= h * 2 && sh.x + w <= this.size);
    if (!shelf) {
      if (this.nextY + h > this.size) {
        // sem espaço: reaproveita um item já desenhado em vez de interromper o carregamento
        console.warn('[atlas] cheio, reaproveitando item existente:', key);
        const any = this.cache.values().next().value;
        if (any) return any;
        throw new Error('Atlas de placas cheio');
      }
      shelf = { y: this.nextY, h, x: 0 };
      this.shelves.push(shelf);
      this.nextY += h + pad;
    }
    const ax = shelf.x, ay = shelf.y;
    shelf.x += w + pad;
    const c = this.ctx;
    c.save();
    c.translate(ax, ay);
    c.beginPath();
    c.rect(0, 0, w, h);
    c.clip();
    draw(c, w, h);
    c.restore();
    const r: AtlasRect = { u0: (ax + 1) / this.size, v0: 1 - (ay + h - 1) / this.size, u1: (ax + w - 1) / this.size, v1: 1 - (ay + 1) / this.size, aspect: w / h };
    this.cache.set(key, r);
    this.texture.needsUpdate = true;
    return r;
  }

  stop() {
    return this.alloc('pare', 128, 128, (c, w) => {
      c.scale(0.5, 0.5); w = 256;
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, w, w);
      const oct = (r: number, fill: string) => {
        c.beginPath();
        for (let i = 0; i < 8; i++) {
          const a = Math.PI / 8 + (i * Math.PI) / 4;
          c.lineTo(w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r);
        }
        c.closePath();
        c.fillStyle = fill;
        c.fill();
      };
      c.clearRect(0, 0, w, w);
      oct(126, '#ffffff');
      oct(114, '#c8102e');
      c.fillStyle = '#ffffff';
      c.font = 'bold 84px Helvetica, Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('PARE', w / 2, w / 2 + 4);
    });
  }

  speed(limit: number) {
    return this.alloc(`vel${limit}`, 128, 128, (c, w) => {
      c.scale(0.5, 0.5); w = 256;
      c.clearRect(0, 0, w, w);
      c.beginPath(); c.arc(w / 2, w / 2, 124, 0, Math.PI * 2); c.fillStyle = '#c8102e'; c.fill();
      c.beginPath(); c.arc(w / 2, w / 2, 96, 0, Math.PI * 2); c.fillStyle = '#ffffff'; c.fill();
      c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = 'bold 96px Helvetica, Arial, sans-serif';
      c.fillText(String(limit), w / 2, w / 2 - 10);
      c.font = 'bold 30px Helvetica, Arial, sans-serif';
      c.fillText('km/h', w / 2, w / 2 + 56);
    });
  }

  street(name: string) {
    return this.alloc(`rua:${name}`, 384, 84, (c, w, h) => {
      c.fillStyle = '#0b4ea2'; c.fillRect(0, 0, w, h);
      c.strokeStyle = '#ffffff'; c.lineWidth = 4; c.strokeRect(6, 6, w - 12, h - 12);
      c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = 'bold 36px Helvetica, Arial, sans-serif';
      c.fillText(name, w / 2, h / 2 + 2, w - 30);
    });
  }

  board(key: string, lines: string[], bg: string, fg: string, w = 512, h = 128, font = 'bold 56px Helvetica, Arial, sans-serif') {
    // resolução reduzida à metade (suficiente para o tamanho no mundo)
    w = Math.round(w / 2); h = Math.round(h / 2);
    font = font.replace(/(\d+)px/, (_, n) => `${Math.round(Number(n) / 2)}px`);
    return this.alloc(`board:${key}`, w, h, (c) => {
      c.fillStyle = bg; c.fillRect(0, 0, w, h);
      c.fillStyle = fg; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = font;
      const lh = h / (lines.length + 0.2);
      lines.forEach((l, i) => c.fillText(l, w / 2, lh * (i + 0.6), w - 30));
    });
  }

  yieldSign() {
    return this.alloc('preferencia', 128, 128, (c, w) => {
      c.scale(0.5, 0.5); w = 256;
      c.clearRect(0, 0, w, w);
      const tri = (inset: number, fill: string) => {
        c.beginPath(); c.moveTo(inset, 20 + inset * 0.6); c.lineTo(w - inset, 20 + inset * 0.6); c.lineTo(w / 2, w - 12 - inset * 1.2); c.closePath(); c.fillStyle = fill; c.fill();
      };
      tri(4, '#c8102e');
      tri(30, '#ffffff');
    });
  }

  busStop() {
    return this.alloc('onibus', 128, 128, (c, w) => {
      c.scale(0.5, 0.5); w = 256;
      c.fillStyle = '#0b4ea2'; c.fillRect(0, 0, w, w);
      c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = 'bold 40px Helvetica, Arial, sans-serif';
      c.fillText('PONTO DE', w / 2, 70);
      c.fillText('ÔNIBUS', w / 2, 118);
      c.fillRect(70, 150, 116, 64);
      c.fillStyle = '#0b4ea2'; c.fillRect(80, 160, 44, 26); c.fillRect(132, 160, 44, 26);
    });
  }

  /** Placa veicular fictícia em estilo Mercosul. */
  plate(code: string) {
    return this.alloc(`placa:${code}`, 256, 84, (c, w, h) => {
      c.fillStyle = '#f4f4f2'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#003a8c'; c.fillRect(0, 0, w, 20);
      c.fillStyle = '#fff'; c.font = 'bold 13px Helvetica, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('BRASIL', w / 2, 11);
      c.fillStyle = '#2b9348'; c.fillRect(w - 30, 4, 20, 12);
      c.fillStyle = '#f9d71c'; c.beginPath(); c.moveTo(w - 20, 5); c.lineTo(w - 11, 10); c.lineTo(w - 20, 15); c.lineTo(w - 29, 10); c.fill();
      c.strokeStyle = '#111'; c.lineWidth = 3; c.strokeRect(1.5, 1.5, w - 3, h - 3);
      c.fillStyle = '#111'; c.font = 'bold 48px "DIN Alternate", Helvetica, Arial, sans-serif';
      c.fillText(code, w / 2, 53, w - 20);
    });
  }
}

/** Acumula placas (quads com UV do atlas) e postes, e gera 2 malhas mescladas. */
export class SignBuilder {
  private pos: number[] = [];
  private uv: number[] = [];
  private nrm: number[] = [];
  private poles: THREE.BufferGeometry[] = [];

  constructor(readonly atlas: SignAtlas) {}

  /** Placa vertical centrada em (x,y,z), virada para `yaw` (direção da face). Dupla face opcional. */
  panel(r: AtlasRect, x: number, y: number, z: number, yaw: number, height: number, doubleSided = true) {
    const w = height * r.aspect;
    const nx = Math.sin(yaw), nz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw); // direita de quem olha a placa de frente
    const hw = w / 2, hh = height / 2;
    const add = (sx: number, flip: boolean) => {
      const o = flip ? -0.006 : 0.006;
      const c = [
        [x - rx * hw * sx + nx * o, y - hh, z - rz * hw * sx + nz * o, r.u0, r.v0],
        [x + rx * hw * sx + nx * o, y - hh, z + rz * hw * sx + nz * o, r.u1, r.v0],
        [x + rx * hw * sx + nx * o, y + hh, z + rz * hw * sx + nz * o, r.u1, r.v1],
        [x - rx * hw * sx + nx * o, y + hh, z - rz * hw * sx + nz * o, r.u0, r.v1],
      ];
      const order = [0, 1, 2, 0, 2, 3];
      for (const i of order) {
        this.pos.push(c[i][0], c[i][1], c[i][2]);
        this.uv.push(c[i][3], c[i][4]);
        this.nrm.push(flip ? -nx : nx, 0, flip ? -nz : nz);
      }
    };
    add(1, false);
    if (doubleSided) add(-1, true);
  }

  pole(x: number, z: number, y0: number, height: number, radius = 0.04) {
    const g = new THREE.CylinderGeometry(radius, radius, height, 8, 1, true);
    g.translate(x, y0 + height / 2, z);
    this.poles.push(g);
  }

  build(poleMat: THREE.Material) {
    const out = new THREE.Group();
    if (this.pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: this.atlas.texture, roughness: 0.55, transparent: true, alphaTest: 0.4, side: THREE.FrontSide }));
      m.castShadow = true;
      out.add(m);
    }
    if (this.poles.length) {
      const merged = mergeAll(this.poles);
      const p = new THREE.Mesh(merged, poleMat);
      p.castShadow = true;
      out.add(p);
    }
    return out;
  }
}

function mergeAll(geos: THREE.BufferGeometry[]) {
  let count = 0;
  for (const g of geos) count += (g.index ? g.index.count : g.attributes.position.count);
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  let o = 0;
  for (const g of geos) {
    const ng = g.index ? g.toNonIndexed() : g;
    pos.set(ng.attributes.position.array as Float32Array, o * 3);
    nrm.set(ng.attributes.normal.array as Float32Array, o * 3);
    o += ng.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return out;
}
