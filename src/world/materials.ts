import * as THREE from 'three';
import type { Assets, TexSet } from '../assets/assets';

/**
 * Materiais PBR compartilhados. As geometrias procedurais usam UV em metros;
 * cada material define o tamanho do ladrilho da textura (tile, em metros).
 */
export interface Materials {
  asphalt: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  curb: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  dirt: THREE.MeshStandardMaterial;
  gravel: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  plaster: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  markingWhite: THREE.MeshStandardMaterial;
  markingYellow: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  frame: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  darkMetal: THREE.MeshStandardMaterial;
  terrain: THREE.MeshStandardMaterial;
  woodDoor: THREE.MeshStandardMaterial;
  gate: THREE.MeshStandardMaterial;
}

function tiled(t: THREE.Texture | undefined, tile: number) {
  if (!t) return undefined;
  const c = t.clone();
  c.repeat.set(1 / tile, 1 / tile);
  c.needsUpdate = true;
  return c;
}

function pbr(set: TexSet | undefined, fallback: number, rough: number, tile: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  const m = new THREE.MeshStandardMaterial({ color: set?.map ? 0xffffff : fallback, roughness: rough, metalness: 0, ...extra });
  m.map = tiled(set?.map, tile) ?? null;
  m.normalMap = tiled(set?.normalMap, tile) ?? null;
  if (m.normalMap) m.normalScale.set(0.8, 0.8);
  m.roughnessMap = tiled(set?.roughnessMap, tile) ?? null;
  if (m.roughnessMap) m.roughness = 1;
  return m;
}

export function createMaterials(assets: Assets): Materials {
  const t = assets.textures;
  const marking = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const terrain = pbr(t.grass, 0x5f7f3a, 0.95, 6);
  splatTerrain(terrain, tiled(t.dirt?.map, 6));
  const asphalt = pbr(t.asphalt, 0x3a3c40, 0.9, 7);
  asphalt.color.setScalar(t.asphalt?.map ? 0.82 : 1);
  return {
    asphalt,
    sidewalk: pbr(t.sidewalk, 0xa9a59c, 0.85, 2.5),
    curb: pbr(t.concrete, 0xbdbab3, 0.8, 1.5),
    grass: pbr(t.grass, 0x5d7d38, 0.95, 5),
    dirt: pbr(t.dirt, 0x7a5a3c, 0.95, 5),
    gravel: pbr(t.gravel, 0x8a8478, 0.95, 3),
    concrete: pbr(t.concrete, 0xb4b1aa, 0.85, 3),
    plaster: pbr(t.plaster, 0xf0ebe0, 0.9, 3),
    roof: pbr(t.roof, 0xb4532e, 0.75, 2.5, { side: THREE.DoubleSide }),
    markingWhite: marking(0xe9e9e4),
    markingYellow: marking(0xe3b322),
    glass: new THREE.MeshStandardMaterial({ color: 0x22313b, roughness: 0.06, metalness: 0.7 }),
    frame: new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.85 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.5, metalness: 0.6 }),
    terrain,
    woodDoor: new THREE.MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.7 }),
    gate: new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.45, metalness: 0.7 }),
  };
}

/** Mistura grama/terra no terreno via atributo de vértice `splat` (0 = grama, 1 = terra). */
function splatTerrain(mat: THREE.MeshStandardMaterial, dirtMap?: THREE.Texture) {
  const useTex = !!(dirtMap && mat.map);
  mat.onBeforeCompile = (shader) => {
    if (useTex) shader.uniforms.dirtMap = { value: dirtMap };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float splat;\nvarying float vSplat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vSplat;\n${useTex ? 'uniform sampler2D dirtMap;' : ''}`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        ${useTex ? 'vec3 dirtC = texture2D(dirtMap, vMapUv).rgb;' : 'vec3 dirtC = vec3(0.47, 0.36, 0.25);'}
        diffuseColor.rgb = mix(diffuseColor.rgb, dirtC, smoothstep(0.25, 0.75, vSplat));`,
      );
  };
  mat.customProgramCacheKey = () => `terrain-splat-${useTex}`;
}
