import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

export interface KitInfo { source: string; license: string; author: string; models: string[]; path: string }
export interface TexInfo { id: string; name: string; source: string; authors: string[]; license: string; maps: Record<string, string> }
export interface Manifest {
  kenney: Record<string, KitInfo>;
  textures: Record<string, TexInfo>;
  hdri: { id: string; name: string; source: string; license: string; files: Record<string, string> } | null;
  failures: string[];
  /** Caminhos substituídos na versão publicada (ex.: .glb → .gltf.json, .hdr → .rgbe.png). */
  remap?: Record<string, string>;
}

export type TexSet = { map?: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture; aoMap?: THREE.Texture };

/** Carregamento e cache de recursos; registra o que está faltando (fallback identificado). */
export class Assets {
  manifest: Manifest | null = null;
  missing: string[] = [];
  private gltf = new GLTFLoader();
  private tex = new THREE.TextureLoader();
  private modelCache = new Map<string, Promise<THREE.Group | null>>();
  textures: Record<string, TexSet> = {};
  anisotropy = 8;

  async loadManifest() {
    try {
      const r = await fetch('assets/manifest.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error(String(r.status));
      this.manifest = await r.json();
    } catch {
      this.manifest = null;
      this.missing.push('manifest de assets (rode `npm run assets`)');
    }
  }

  /** Lista modelos de um kit cujo nome (sem extensão) casa com o padrão. */
  list(kit: string, pattern: RegExp): string[] {
    const k = this.manifest?.kenney[kit];
    if (!k) return [];
    return k.models.filter((m) => !m.includes('/')).map((m) => m.replace(/\.glb$/, '')).filter((n) => pattern.test(n)).sort();
  }

  has(kit: string, name: string) {
    return !!this.manifest?.kenney[kit]?.models.includes(`${name}.glb`);
  }

  model(kit: string, name: string): Promise<THREE.Group | null> {
    const key = `${kit}/${name}`;
    if (!this.modelCache.has(key)) {
      const p = this.has(kit, name)
        ? this.gltf.loadAsync(this.remapped(`assets/kenney/${kit}/${name}.glb`)).then((g) => {
            g.scene.traverse((o) => {
              const m = o as THREE.Mesh;
              if (m.isMesh) {
                m.castShadow = true;
                m.receiveShadow = true;
                const mat = m.material as THREE.MeshStandardMaterial;
                if (mat?.isMeshStandardMaterial) {
                  mat.roughness = Math.max(0.55, mat.roughness ?? 1);
                  mat.metalness = Math.min(0.1, mat.metalness ?? 0);
                  if (mat.map) mat.map.anisotropy = this.anisotropy;
                }
              }
            });
            return g.scene;
          }).catch((e) => { console.warn('[assets] falha', key, e); this.missing.push(key); return null; })
        : Promise.resolve(null).then(() => { this.missing.push(key); return null; });
      this.modelCache.set(key, p);
    }
    return this.modelCache.get(key)!;
  }

  remapped(p: string) { return this.manifest?.remap?.[p] ?? p; }

  /** GLB fora dos kits (ex.: carros convertidos em public/assets/cars). */
  url(original: string): Promise<THREE.Group | null> {
    const url = this.manifest?.remap?.[original] ?? original;
    if (!this.modelCache.has(url)) {
      this.modelCache.set(url, this.gltf.loadAsync(url).then((g) => {
        g.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        return g.scene;
      }).catch((e) => { console.warn('[assets] falha', url, e); this.missing.push(url); return null; }));
    }
    return this.modelCache.get(url)!;
  }

  async loadTextures(slots: string[]) {
    await Promise.all(slots.map(async (slot) => {
      const info = this.manifest?.textures[slot];
      const set: TexSet = {};
      if (!info) { this.missing.push(`textura ${slot}`); this.textures[slot] = set; return; }
      const load = async (key: string, srgb: boolean) => {
        const url = info.maps[key];
        if (!url) return undefined;
        const t = await this.tex.loadAsync(url).catch(() => undefined);
        if (!t) return undefined;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = this.anisotropy;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        return t;
      };
      [set.map, set.normalMap, set.roughnessMap, set.aoMap] = await Promise.all([load('diff', true), load('nor', false), load('rough', false), load('ao', false)]);
      this.textures[slot] = set;
    }));
  }

  async loadHdri(res: '1k' | '2k'): Promise<THREE.DataTexture | null> {
    const files = this.manifest?.hdri?.files ?? {};
    for (const f of [files[res], files['1k']].filter(Boolean) as string[]) {
      try {
        const t = f.endsWith('.png') ? await loadRgbePng(f) : await new RGBELoader().loadAsync(f);
        t.mapping = THREE.EquirectangularReflectionMapping;
        return t;
      } catch { /* tenta a próxima resolução */ }
    }
    this.missing.push('HDRI');
    return null;
  }
}

/**
 * HDR em PNG opaco (versão publicada, onde .hdr não é servido): metade de cima = mantissas RGB,
 * metade de baixo = expoente no canal R. Mesmo dado do .hdr original (RGBE), sem perdas.
 */
async function loadRgbePng(url: string): Promise<THREE.DataTexture> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight / 2;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h * 2;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, w, h * 2).data;
  const out = new Uint16Array(w * h * 4); // meia precisão, como o RGBELoader (filtro linear garantido no WebGL2)
  const half = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < w * h; i++) {
    const e = px[(w * h + i) * 4];
    const f = e === 0 ? 0 : Math.pow(2, e - 128) / 255; // mesma conversão do RGBELoader
    out[i * 4] = half(px[i * 4] * f);
    out[i * 4 + 1] = half(px[i * 4 + 1] * f);
    out[i * 4 + 2] = half(px[i * 4 + 2] * f);
    out[i * 4 + 3] = half(1);
  }
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.flipY = true;
  t.colorSpace = THREE.LinearSRGBColorSpace;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
