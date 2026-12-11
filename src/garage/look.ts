import * as THREE from 'three';
import type { Assets } from '../assets/assets';
import type { CarRig } from '../vehicle/carVisual';
import type { Finish, VehicleSetup } from './setup';

/**
 * Personalização visual sobre os materiais REAIS do modelo.
 * - Modelos com materiais separados (ex.: SUV Esportivo): pintura = material "Car Paint", rodas = "Rims",
 *   vidros = materiais "Glass", pinças = "Red metal" (vértices concentrados nas quatro rodas).
 * - Modelos do Car Kit (Kenney): um único material com paleta de cores (colormap). A pintura troca só a
 *   cor da paleta usada pela carroceria; o acabamento usa máscaras por pixel (só a pintura muda de brilho).
 *   Vidros e pinças não são separados nesses modelos → opções desativadas.
 */
export interface LookCaps { paint: boolean; finish: boolean; rim: boolean; wheelModels: string[]; wheelSize: boolean; tint: boolean; caliper: boolean; notes: string[] }

export const FINISHES: Record<Finish, { label: string; rough: number; metal: number; coat: number; pearl: number }> = {
  metalica: { label: 'Metálica', rough: 0.3, metal: 0.75, coat: 1, pearl: 0 },
  fosca: { label: 'Fosca', rough: 0.72, metal: 0.15, coat: 0, pearl: 0 },
  brilhante: { label: 'Brilhante', rough: 0.14, metal: 0.05, coat: 1, pearl: 0 },
  perolizada: { label: 'Perolizada', rough: 0.24, metal: 0.45, coat: 1, pearl: 1 },
};

export const WHEEL_MODELS: Record<string, string> = { original: 'Original do modelo', 'wheel-default': 'Kit Clássica', 'wheel-racing': 'Kit Racing', 'wheel-dark': 'Kit Dark' };

type Palette = { img: ImageData; w: number; h: number; tex: THREE.Texture };

export class CarLook {
  caps: LookCaps;
  private kenney: boolean;
  private paintMats: THREE.MeshPhysicalMaterial[] = [];
  private glassMats: THREE.MeshStandardMaterial[] = [];
  private glassBase: { color: THREE.Color; opacity: number }[] = [];
  private rimMats: THREE.MeshStandardMaterial[] = [];
  private caliperMats: THREE.MeshStandardMaterial[] = [];
  // Car Kit
  private pal: Palette | null = null;
  private bodyColor = -1; // índice RGB empacotado da cor de pintura na paleta
  private rimColor = -1;
  private canvas: HTMLCanvasElement | null = null;
  private maskCanvas: HTMLCanvasElement | null = null;
  private mapTex: THREE.CanvasTexture | null = null;
  private rmTex: THREE.CanvasTexture | null = null;
  private coatTex: THREE.CanvasTexture | null = null;
  private kitMat: THREE.MeshPhysicalMaterial | null = null;
  private wheelOrig: THREE.Object3D[] = [];
  private wheelAlt: (THREE.Object3D | null)[] = [];
  private wheelModel = 'original';
  private applied = '';
  camber: [number, number] = [0, 0];

  constructor(private rig: CarRig, private assets: Assets) {
    const mats = new Map<THREE.Material, THREE.Material>();
    let colormap = false;
    // só as peças do modelo (carroceria e rodas); lanternas genéricas, placas e setas ficam como estão
    const parts: THREE.Object3D[] = [rig.body, ...rig.wheels.map((w) => w.steer)];
    for (const part of parts) part.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const arr = Array.isArray(m.material) ? m.material : [m.material];
      const out = arr.map((mat) => {
        if (!mats.has(mat)) mats.set(mat, this.cloneFor(mat as THREE.MeshStandardMaterial));
        return mats.get(mat)!;
      });
      m.material = Array.isArray(m.material) ? out : out[0];
      if (arr.some((x) => /colormap/i.test(x.name))) colormap = true;
    });
    rig.modelTail = rig.modelTail.map((m) => (mats.get(m) as THREE.MeshStandardMaterial | undefined) ?? m);
    rig.modelHead = rig.modelHead.map((m) => (mats.get(m) as THREE.MeshStandardMaterial | undefined) ?? m);
    this.kenney = colormap && this.paintMats.length === 0;
    for (const w of rig.wheels) this.wheelOrig.push(w.spin.children[0] ?? new THREE.Object3D());
    if (this.kenney) this.initPalette();
    const notes: string[] = [];
    if (this.kenney) notes.push('Modelo com material único (paleta): vidros e pinças não são peças separadas — opções desativadas.');
    if (!this.kenney && this.caliperMats.length) notes.push('Pinças: material "Red metal" do modelo (inclui um pequeno detalhe vermelho na traseira).');
    if (!this.kenney) notes.push('Apenas um modelo de roda no arquivo deste veículo.');
    this.caps = {
      paint: this.paintMats.length > 0 || this.bodyColor >= 0,
      finish: this.paintMats.length > 0 || this.bodyColor >= 0,
      rim: this.rimMats.length > 0 || this.rimColor >= 0,
      wheelModels: this.kenney ? Object.keys(WHEEL_MODELS) : ['original'],
      wheelSize: rig.wheels.length === 4 && !rig.temporary,
      tint: this.glassMats.length > 0,
      caliper: this.caliperMats.length > 0,
      notes,
    };
  }

  private cloneFor(mat: THREE.MeshStandardMaterial): THREE.Material {
    const n = mat.name ?? '';
    if (/car ?paint/i.test(n)) {
      const p = new THREE.MeshPhysicalMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(p, mat);
      p.name = n;
      this.paintMats.push(p);
      return p;
    }
    const c = mat.clone();
    if (/glass/i.test(n) && !/black/i.test(n)) { this.glassMats.push(c); this.glassBase.push({ color: c.color.clone(), opacity: c.opacity }); }
    else if (/rim/i.test(n)) this.rimMats.push(c);
    else if (/red metal|caliper/i.test(n)) this.caliperMats.push(c);
    return c;
  }

  /** Car Kit: descobre na paleta a cor da carroceria (maior área) e a do aro (a mais clara das rodas). */
  private initPalette() {
    let tex: THREE.Texture | null = null;
    let bodyMesh: THREE.Mesh | null = null;
    this.rig.body.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && /body/i.test(m.name + (m.parent?.name ?? '')) && !bodyMesh) bodyMesh = m; });
    if (!bodyMesh) this.rig.body.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.isWheelMesh(m) && !bodyMesh) bodyMesh = m; });
    const bm = bodyMesh as THREE.Mesh | null;
    tex = (bm?.material as THREE.MeshStandardMaterial | undefined)?.map ?? null;
    const image = tex?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!bm || !tex || !image?.width) return;
    const w = image.width, h = image.height;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(image, 0, 0);
    const img = g.getImageData(0, 0, w, h);
    this.pal = { img, w, h, tex };
    // a carroceria usa vários tons do mesmo matiz (luz/sombra pintadas na paleta): escolhe o matiz
    // dominante por área, favorecendo cores saturadas (cinzas costumam ser frisos, chassi e para-choques)
    const body = this.areaByColor([bm], tex.flipY);
    this.bodyColor = dominantFamily(body, (k) => 0.05 + sat(k) * sat(k));
    this.rimColor = this.rimOf(this.wheelOrig);

    // material próprio deste carro: mapa recolorível + máscaras de rugosidade/metal/verniz
    this.canvas = cv;
    this.mapTex = new THREE.CanvasTexture(cv);
    this.mapTex.colorSpace = THREE.SRGBColorSpace;
    this.copySampler(tex, this.mapTex);
    this.maskCanvas = document.createElement('canvas');
    this.maskCanvas.width = w; this.maskCanvas.height = h;
    this.rmTex = new THREE.CanvasTexture(this.maskCanvas);
    this.copySampler(tex, this.rmTex);
    const cc = document.createElement('canvas');
    cc.width = w; cc.height = h;
    this.coatTex = new THREE.CanvasTexture(cc);
    this.copySampler(tex, this.coatTex);
    const base = bm.material as THREE.MeshStandardMaterial;
    const k = new THREE.MeshPhysicalMaterial({ map: this.mapTex, roughnessMap: this.rmTex, metalnessMap: this.rmTex, roughness: 1, metalness: 1, clearcoatMap: this.coatTex, iridescenceMap: this.coatTex, clearcoatRoughness: 0.08, iridescenceIOR: 1.6 });
    k.name = base.name;
    this.kitMat = k;
    for (const part of [this.rig.body, ...this.rig.wheels.map((w) => w.steer)]) part.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && /colormap/i.test((m.material as THREE.Material).name ?? '')) m.material = k;
    });
  }

  private copySampler(a: THREE.Texture, b: THREE.Texture) {
    b.flipY = a.flipY; b.magFilter = a.magFilter; b.minFilter = a.minFilter; b.wrapS = a.wrapS; b.wrapT = a.wrapT; b.generateMipmaps = a.generateMipmaps;
  }

  private isWheelMesh(m: THREE.Object3D) {
    let p: THREE.Object3D | null = m;
    while (p) { if (/wheel/i.test(p.name)) return true; p = p.parent; }
    return false;
  }

  /** Cor do aro na paleta: família dominante na parte interna da roda (raio < 62%), excluindo o pneu escuro. */
  private rimOf(objs: THREE.Object3D[]) {
    if (!this.pal) return -1;
    const meshes: THREE.Mesh[] = [];
    for (const o of objs) o.traverse((x) => { if ((x as THREE.Mesh).isMesh) meshes.push(x as THREE.Mesh); });
    const inner = this.areaByColor(meshes, this.pal.tex.flipY, 0.62);
    const k = dominantFamily(inner.filter(([c]) => lum(c) > 70), () => 1);
    return k >= 0 && !sameFamily(k, this.bodyColor) ? k : -1;
  }

  private pickRim(objs: THREE.Object3D[], v: VehicleSetup['visual']) {
    if (!this.kitMat) return;
    this.rimColor = this.rimOf(objs);
    this.applied = '';
    this.apply(v, this.camber[0], this.camber[1]);
  }

  /** Área (m² no espaço do modelo) por cor da paleta, ordenada da maior para a menor. */
  private areaByColor(meshes: THREE.Mesh[], flipY: boolean, innerFrac = 0): [number, number][] {
    const P = this.pal!;
    const acc = new Map<number, number>();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (const m of meshes) {
      const g = m.geometry as THREE.BufferGeometry;
      const pos = g.attributes.position, uv = g.attributes.uv;
      if (!pos || !uv) continue;
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      if (!g.boundingBox) g.computeBoundingBox();
      const bb = g.boundingBox!, cy = (bb.min.y + bb.max.y) / 2, cz = (bb.min.z + bb.max.z) / 2, R = (bb.max.y - bb.min.y) / 2;
      for (let t = 0; t + 2 < n; t += 3) {
        const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
        a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
        if (innerFrac > 0) {
          const my = (a.y + b.y + c.y) / 3 - cy, mz = (a.z + b.z + c.z) / 3 - cz;
          if (Math.hypot(my, mz) > R * innerFrac) continue;
        }
        const area = b.sub(a).cross(c.sub(a)).length() * 0.5;
        const u = (uv.getX(i0) + uv.getX(i1) + uv.getX(i2)) / 3, v = (uv.getY(i0) + uv.getY(i1) + uv.getY(i2)) / 3;
        const px = Math.min(P.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * P.w)));
        const vv = v - Math.floor(v);
        const py = Math.min(P.h - 1, Math.max(0, Math.floor((flipY ? 1 - vv : vv) * P.h)));
        const o = (py * P.w + px) * 4;
        const key = (P.img.data[o] << 16) | (P.img.data[o + 1] << 8) | P.img.data[o + 2];
        acc.set(key, (acc.get(key) ?? 0) + area);
      }
    }
    return [...acc.entries()].sort((x, y) => y[1] - x[1]);
  }

  /** Aplica o visual (idempotente; só refaz texturas quando algo mudou). */
  apply(v: VehicleSetup['visual'], camberF = 0, camberR = 0) {
    const f = FINISHES[v.finish] ?? FINISHES.metalica;
    const paint = new THREE.Color(v.paint);
    for (const m of this.paintMats) {
      m.color.copy(paint);
      m.roughness = f.rough; m.metalness = f.metal;
      m.clearcoat = f.coat; m.clearcoatRoughness = 0.06;
      m.iridescence = f.pearl * 0.55; m.iridescenceIOR = 1.5; m.iridescenceThicknessRange = [250, 480];
      m.sheen = f.pearl * 0.15; m.sheenColor.set(0xffffff); m.sheenRoughness = 0.4;
    }
    for (const m of this.rimMats) m.color.set(v.rim);
    for (const m of this.caliperMats) m.color.set(v.caliper);
    this.glassMats.forEach((m, i) => {
      const b = this.glassBase[i];
      m.transparent = true;
      m.opacity = THREE.MathUtils.clamp(b.opacity * 0.55 + v.tint * 0.5, 0.2, 0.97);
      m.color.copy(b.color).multiplyScalar(1 - v.tint * 0.85);
    });
    if (this.kitMat && this.pal) {
      const key = `${v.paint}|${v.finish}|${v.rim}`;
      if (key !== this.applied) { this.applied = key; this.paintPalette(v.paint, v.rim, f); }
      this.kitMat.clearcoat = f.coat; this.kitMat.iridescence = f.pearl * 0.55;
    }
    // rodas: modelo, diâmetro e largura (escala do grupo de giro), cambagem visual
    this.setWheelModel(this.caps.wheelModels.includes(v.wheel) ? v.wheel : 'original', v);
    this.rig.wheels.forEach((w) => w.spin.scale.set(v.wheelWidth, v.wheelScale, v.wheelScale));
    this.camber = [camberF, camberR];
    this.rig.camberRad = [camberF, camberF, camberR, camberR].map((c, i) => THREE.MathUtils.degToRad(c) * (i % 2 === 0 ? -1 : 1));
  }

  private paintPalette(hex: string, rimHex: string, f: { rough: number; metal: number }) {
    const P = this.pal!;
    const g = this.canvas!.getContext('2d')!;
    const out = g.createImageData(P.w, P.h);
    const mk = this.maskCanvas!.getContext('2d')!;
    const mask = mk.createImageData(P.w, P.h);
    const coat = (this.coatTex!.image as HTMLCanvasElement).getContext('2d')!;
    const cm = coat.createImageData(P.w, P.h);
    const pc = new THREE.Color(hex), rc = new THREE.Color(rimHex);
    const pr = Math.round(pc.r * 255), pg = Math.round(pc.g * 255), pb = Math.round(pc.b * 255);
    const rr = Math.round(rc.r * 255), rg = Math.round(rc.g * 255), rb = Math.round(rc.b * 255);
    const d = P.img.data;
    const lb = lum(this.bodyColor), lr = lum(this.rimColor);
    for (let i = 0; i < d.length; i += 4) {
      const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      let r = d[i], gg = d[i + 1], b = d[i + 2];
      let rough = 0.62, metal = 0.05, c = 0;
      // tons da mesma família recebem a nova cor preservando o claro/escuro original
      if (this.bodyColor >= 0 && sameFamily(key, this.bodyColor)) { const k = lum(key) / Math.max(1, lb); r = cl(pr * k); gg = cl(pg * k); b = cl(pb * k); rough = f.rough; metal = f.metal; c = 255; }
      else if (this.rimColor >= 0 && sameFamily(key, this.rimColor)) { const k = lum(key) / Math.max(1, lr); r = cl(rr * k); gg = cl(rg * k); b = cl(rb * k); rough = 0.3; metal = 0.8; }
      out.data[i] = r; out.data[i + 1] = gg; out.data[i + 2] = b; out.data[i + 3] = d[i + 3];
      mask.data[i] = 255; mask.data[i + 1] = Math.round(rough * 255); mask.data[i + 2] = Math.round(metal * 255); mask.data[i + 3] = 255;
      cm.data[i] = c; cm.data[i + 1] = c; cm.data[i + 2] = c; cm.data[i + 3] = 255;
    }
    g.putImageData(out, 0, 0);
    mk.putImageData(mask, 0, 0);
    coat.putImageData(cm, 0, 0);
    this.mapTex!.needsUpdate = true;
    this.rmTex!.needsUpdate = true;
    this.coatTex!.needsUpdate = true;
  }

  /** Libera materiais clonados e texturas próprias (os modelos/geometrias são compartilhados com o cache). */
  dispose() {
    const seen = new Set<THREE.Material>();
    for (const part of [this.rig.body, ...this.rig.wheels.map((w) => w.steer)]) part.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      for (const x of Array.isArray(m.material) ? m.material : [m.material]) if (!seen.has(x)) { seen.add(x); x.dispose(); }
    });
    this.mapTex?.dispose(); this.rmTex?.dispose(); this.coatTex?.dispose();
  }

  /** Troca o modelo de roda (somente Car Kit: rodas separadas no pacote). */
  private setWheelModel(name: string, v: VehicleSetup['visual']) {
    if (name === this.wheelModel) return;
    this.wheelModel = name;
    this.rig.wheels.forEach((w, i) => {
      this.wheelOrig[i].visible = name === 'original';
      if (this.wheelAlt[i]) { w.spin.remove(this.wheelAlt[i]!); this.wheelAlt[i] = null; }
    });
    if (name === 'original') { this.pickRim(this.wheelOrig, v); return; }
    void this.assets.model('car-kit', name).then((src) => {
      if (!src || this.wheelModel !== name) return;
      this.rig.wheels.forEach((w, i) => {
        const orig = this.wheelOrig[i];
        const sc = w.spin.scale.clone();
        w.spin.scale.set(1, 1, 1);
        w.spin.updateMatrixWorld(true);
        const ob = boxIn(orig, w.spin);
        const os = ob.getSize(new THREE.Vector3()), oc = ob.getCenter(new THREE.Vector3());
        const m = src.clone(true);
        const holder = new THREE.Group();
        holder.add(m);
        const nb = new THREE.Box3().setFromObject(m);
        const ns = nb.getSize(new THREE.Vector3()), nc = nb.getCenter(new THREE.Vector3());
        m.position.sub(nc);
        holder.scale.set(os.x / ns.x, os.y / ns.y, os.z / ns.z);
        if (i % 2 === 1) holder.rotation.y = Math.PI; // rodas do lado direito: face do aro para fora (−X)
        holder.position.copy(oc);
        m.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) { mm.castShadow = true; if (this.kitMat) mm.material = this.kitMat; } });
        w.spin.add(holder);
        w.spin.scale.copy(sc);
        this.wheelAlt[i] = holder;
      });
      this.pickRim(this.wheelAlt.filter((x): x is THREE.Object3D => !!x), v);
    });
  }
}

const cl = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const lum = (c: number) => (c < 0 ? 0 : ((c >> 16) & 255) * 0.3 + ((c >> 8) & 255) * 0.59 + (c & 255) * 0.11);
function hsv(c: number): [number, number, number] {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-6) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, mx > 0 ? d / mx : 0, mx];
}
const sat = (c: number) => hsv(c)[1];
/** Agrupa as cores por família (sameFamily) somando as áreas e devolve a cor-semente da família de maior peso. */
function dominantFamily(areas: [number, number][], weight: (c: number) => number) {
  const fam: { seed: number; area: number }[] = [];
  for (const [k, a] of areas) {
    const f = fam.find((x) => sameFamily(k, x.seed));
    if (f) f.area += a; else fam.push({ seed: k, area: a });
  }
  let best = -1, score = 0;
  for (const f of fam) { const sc = f.area * weight(f.seed); if (sc > score) { score = sc; best = f.seed; } }
  return best;
}
/** Mesma família de cor: matiz próximo (cores saturadas) ou cinza parecido (cores neutras). */
function sameFamily(a: number, b: number) {
  if (a === b) return true;
  if (a < 0 || b < 0) return false;
  const [ha, sa, va] = hsv(a), [hb, sb, vb] = hsv(b);
  if (sb > 0.2) { const dh = Math.min(Math.abs(ha - hb), 360 - Math.abs(ha - hb)); return sa > 0.15 && dh < 16 && Math.abs(sa - sb) < 0.3 && va > 0.12; }
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255), dg = ((a >> 8) & 255) - ((b >> 8) & 255), db = (a & 255) - (b & 255);
  return sa < 0.22 && Math.hypot(dr, dg, db) < 26 && Math.abs(va - vb) < 0.12;
}

function boxIn(obj: THREE.Object3D, space: THREE.Object3D) {
  const inv = new THREE.Matrix4().copy(space.matrixWorld).invert();
  const box = new THREE.Box3();
  obj.updateMatrixWorld(true);
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry as THREE.BufferGeometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    box.union(b);
  });
  return box;
}
