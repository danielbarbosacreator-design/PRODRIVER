import * as THREE from 'three';

export interface Part { geometry: THREE.BufferGeometry; material: THREE.Material }

interface Proto {
  parts: Part[];
  matrices: THREE.Matrix4[];
  colors: (THREE.Color | null)[];
  castShadow: boolean;
  box: THREE.Box3;
}

/**
 * Instanced rendering: cada protótipo (modelo GLB ou geometria procedural) vira
 * um InstancedMesh por material, com todas as ocorrências em uma única chamada de desenho.
 */
export class Batcher {
  private protos = new Map<string, Proto>();

  has(key: string) { return this.protos.has(key); }
  box(key: string) { return this.protos.get(key)?.box; }

  /** Registra um modelo; com normalize, a base fica em y=0 e o centro do contorno em x=z=0. */
  fromObject(key: string, obj: THREE.Object3D, castShadow = true, normalize = false) {
    if (this.protos.has(key)) return this.protos.get(key)!;
    obj.updateMatrixWorld(true);
    const inv = obj.matrixWorld.clone().invert();
    const parts: Part[] = [];
    const rel = new THREE.Matrix4();
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      rel.multiplyMatrices(inv, m.matrixWorld);
      const g = m.geometry.clone().applyMatrix4(rel);
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      if (mats.length === 1 || !g.groups.length) parts.push({ geometry: g, material: mats[0] });
      else for (const grp of g.groups) {
        const sub = g.clone();
        sub.clearGroups();
        sub.setDrawRange(0, Infinity);
        const idx = g.index!;
        sub.setIndex(Array.from(idx.array.slice(grp.start, grp.start + grp.count)));
        parts.push({ geometry: sub, material: mats[grp.materialIndex ?? 0] });
      }
    });
    if (normalize) {
      const b = new THREE.Box3();
      for (const p of parts) { p.geometry.computeBoundingBox(); b.union(p.geometry.boundingBox!); }
      const c = b.getCenter(new THREE.Vector3());
      for (const p of parts) p.geometry.translate(-c.x, -b.min.y, -c.z);
    }
    return this.fromParts(key, parts, castShadow);
  }

  fromParts(key: string, parts: Part[], castShadow = true) {
    parts = parts.filter((p) => (p.geometry.attributes.position?.count ?? 0) > 0);
    const box = new THREE.Box3();
    for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox!); }
    const proto: Proto = { parts, matrices: [], colors: [], castShadow, box };
    this.protos.set(key, proto);
    return proto;
  }

  add(key: string, matrix: THREE.Matrix4, color?: THREE.Color | number | string) {
    const p = this.protos.get(key);
    if (!p) return;
    p.matrices.push(matrix.clone());
    p.colors.push(color !== undefined ? new THREE.Color(color) : null);
  }

  /** Atalho: posição + rotação em Y + escala uniforme/por eixo. */
  place(key: string, x: number, y: number, z: number, yaw = 0, scale: number | THREE.Vector3 = 1, color?: THREE.Color | number | string) {
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), s);
    this.add(key, m, color);
  }

  build(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'instanced';
    for (const [key, p] of this.protos) {
      if (!p.matrices.length) continue;
      const anyColor = p.colors.some((c) => c);
      for (const part of p.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, p.matrices.length);
        im.name = key;
        p.matrices.forEach((m, i) => im.setMatrixAt(i, m));
        if (anyColor) p.colors.forEach((c, i) => im.setColorAt(i, c ?? new THREE.Color(1, 1, 1)));
        im.castShadow = p.castShadow;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        group.add(im);
      }
    }
    return group;
  }

  stats() {
    let instances = 0, meshes = 0;
    for (const p of this.protos.values()) if (p.matrices.length) { instances += p.matrices.length; meshes += p.parts.length; }
    return { instances, meshes };
  }
}

/** Caixa com UV em metros (projeção planar por face) — para paredes e muros procedurais. */
export function metricBox(w: number, h: number, d: number, cx = 0, cy = 0, cz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(cx, cy, cz);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const nrm = g.attributes.normal as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (ny > 0.5) uv.setXY(i, x, z);
    else if (nx > 0.5) uv.setXY(i, z, y);
    else uv.setXY(i, x, y);
  }
  return g;
}
