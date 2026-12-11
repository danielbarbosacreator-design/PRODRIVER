import * as THREE from 'three';
import type { Assets } from '../assets/assets';
import type { AtlasRect, SignAtlas } from '../world/signs';

export interface WheelRig { steer: THREE.Group; spin: THREE.Group }

/** Representação visual de um veículo: carroceria, rodas independentes, luzes e placas. */
export class CarRig {
  root = new THREE.Group();
  body = new THREE.Group();
  wheels: WheelRig[] = []; // FL, FR, RL, RR
  wheelRadius = 0.3;
  track = 1.46;
  wheelbase = 2.47;
  frontAxleZ = 1.2; // no espaço do modelo (após escala)
  wheelY = 0.3;
  length = 4;
  width = 1.7;
  height = 1.5;
  temporary = false;
  /** cambagem visual por roda (rad, rotação em Z; definida pela garagem) */
  camberRad = [0, 0, 0, 0];
  private tailMat: THREE.MeshStandardMaterial;
  private headMat: THREE.MeshStandardMaterial;
  private reverseMat: THREE.MeshStandardMaterial;
  spot: THREE.SpotLight | null = null;
  /** materiais de luz do próprio modelo (quando existem, substituem as lâmpadas genéricas) */
  modelTail: THREE.MeshStandardMaterial[] = [];
  modelHead: THREE.MeshStandardMaterial[] = [];

  constructor() {
    this.root.add(this.body);
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1a1a, emissiveIntensity: 0.35, roughness: 0.4 });
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xfff4e0, emissiveIntensity: 0.2, roughness: 0.2 });
    this.reverseMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.3 });
  }

  setLights(braking: boolean, headlights: boolean, reversing: boolean) {
    this.tailMat.emissiveIntensity = braking ? 3.2 : headlights ? 1.0 : 0.35;
    this.headMat.emissiveIntensity = headlights ? 2.5 : 0.2;
    this.reverseMat.emissiveIntensity = reversing ? 2 : 0;
    for (const m of this.modelTail) m.emissiveIntensity = braking ? 3.5 : headlights ? 1.2 : 0.4;
    for (const m of this.modelHead) m.emissiveIntensity = headlights ? 3 : 0.25;
    if (this.spot) this.spot.intensity = headlights ? 60 : 0; // sem alternar visibilidade (evita recompilar shaders)
  }

  /** Atualiza rodas: compressão (posição vertical no espaço do chassi), esterço e giro. */
  updateWheel(i: number, x: number, y: number, z: number, steer: number, spin: number) {
    const w = this.wheels[i];
    if (!w) return;
    w.steer.position.set(x, y, z);
    w.steer.rotation.y = steer;
    w.steer.rotation.z = this.camberRad[i];
    w.spin.rotation.x = spin;
  }

  addLightsAndPlates(atlas: SignAtlas | null, plate: string | null) {
    const L = this.length, W = this.width, H = this.height;
    const zr = -L / 2 + 0.03 + this.bodyOffsetZ, zf = L / 2 - 0.03 + this.bodyOffsetZ;
    const yl = this.bodyOffsetY + H * 0.5;
    const g = new THREE.PlaneGeometry(0.26, 0.12);
    for (const sx of this.modelTail.length ? [] : [-1, 1]) {
      const t = new THREE.Mesh(g, this.tailMat);
      t.position.set(sx * (W / 2 - 0.2), yl, zr - 0.01);
      t.rotation.y = Math.PI;
      const r = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.08), this.reverseMat);
      r.position.set(sx * (W / 2 - 0.42), yl - 0.02, zr - 0.012);
      r.rotation.y = Math.PI;
      const h = new THREE.Mesh(g, this.headMat);
      h.position.set(sx * (W / 2 - 0.22), yl - 0.05, zf + 0.01);
      this.root.add(t, r, h);
    }
    if (atlas && plate) {
      const rect = atlas.plate(plate);
      const mat = new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.4 });
      for (const front of [true, false]) {
        const p = new THREE.Mesh(plateGeo(rect, 0.4, 0.13), mat);
        p.position.set(0, this.bodyOffsetY + H * 0.3, (front ? zf + 0.02 : zr - 0.02));
        if (!front) p.rotation.y = Math.PI;
        this.root.add(p);
      }
    }
  }

  private blinkL: THREE.SpriteMaterial | null = null;
  private blinkR: THREE.SpriteMaterial | null = null;

  /** Setas (piscas): brilho âmbar nos quatro cantos; lado esquerdo do carro = +X local. */
  addIndicators() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.25, 'rgba(255,190,80,0.9)');
    gr.addColorStop(1, 'rgba(255,140,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    const mk = () => new THREE.SpriteMaterial({ map: tex, color: 0xffa21a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
    this.blinkL = mk();
    this.blinkR = mk();
    const L = this.length, W = this.width, H = this.height;
    const zr = -L / 2 + 0.12 + this.bodyOffsetZ, zf = L / 2 - 0.14 + this.bodyOffsetZ;
    for (const side of [1, -1]) {
      const m = side > 0 ? this.blinkL : this.blinkR;
      for (const [z, y] of [[zf, this.bodyOffsetY + H * 0.47], [zr, this.bodyOffsetY + H * 0.6]]) {
        const sp = new THREE.Sprite(m);
        sp.position.set(side * (W / 2 - 0.3), y, z);
        sp.scale.setScalar(0.36);
        sp.renderOrder = 3;
        this.root.add(sp);
      }
    }
  }

  setIndicators(left: boolean, right: boolean) {
    if (this.blinkL) this.blinkL.opacity = left ? 1 : 0;
    if (this.blinkR) this.blinkR.opacity = right ? 1 : 0;
  }

  addHeadlightSpot() {
    const s = new THREE.SpotLight(0xfff1dd, 60, 70, 0.55, 0.5, 1.6);
    s.position.set(0, this.bodyOffsetY + this.height * 0.45, this.length / 2 + this.bodyOffsetZ);
    s.target.position.set(0, -1.5, 25);
    s.intensity = 0;
    this.root.add(s, s.target);
    this.spot = s;
  }

  bodyOffsetY = 0;
  bodyOffsetZ = 0;

  /** Alinha o modelo ao centro de gravidade físico: comHeight (m) e distância CG→eixo dianteiro (a). */
  alignToCom(comHeight: number, a: number) {
    this.bodyOffsetY = -(this.wheelY - this.wheelRadius + comHeight);
    this.bodyOffsetZ = -(this.frontAxleZ - a);
    this.body.position.set(0, this.bodyOffsetY, this.bodyOffsetZ);
  }

  /** Rodas em repouso (para veículos sem simulação de suspensão, ex.: trânsito). */
  staticWheels(spin: number) {
    const hw = this.track / 2;
    const zf = this.frontAxleZ + this.bodyOffsetZ, zr = this.frontAxleZ - this.wheelbase + this.bodyOffsetZ;
    const y = this.wheelY + this.bodyOffsetY;
    this.updateWheel(0, hw, y, zf, 0, spin);
    this.updateWheel(1, -hw, y, zf, 0, spin);
    this.updateWheel(2, hw, y, zr, 0, spin);
    this.updateWheel(3, -hw, y, zr, 0, spin);
  }
}

function plateGeo(r: AtlasRect, w: number, h: number) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  uv.setXY(0, r.u0, r.v1); uv.setXY(1, r.u1, r.v1); uv.setXY(2, r.u0, r.v0); uv.setXY(3, r.u1, r.v0);
  return g;
}

/**
 * Monta o rig a partir de um GLB do car-kit (CC0). Se o modelo não existir,
 * usa uma carroceria provisória claramente marcada como TEMPORÁRIA.
 */
export async function buildCarRig(assets: Assets, modelName: string, targetLength: number, modelYaw = 0, tint?: THREE.Color, modelUrl?: string): Promise<CarRig> {
  const rig = new CarRig();
  const src = modelUrl ? await assets.url(modelUrl) : await assets.model('car-kit', modelName);
  if (!src) return fallbackRig(rig, targetLength);
  const model = src.clone(true);
  if (tint) {
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !/wheel/i.test(m.name) && !/wheel/i.test(m.parent?.name ?? '')) {
        m.material = (m.material as THREE.MeshStandardMaterial).clone();
        (m.material as THREE.MeshStandardMaterial).color.copy(tint);
      }
    });
  }
  const holder = new THREE.Group();
  holder.rotation.y = modelYaw;
  holder.add(model);
  const box0 = new THREE.Box3().setFromObject(holder);
  const size0 = box0.getSize(new THREE.Vector3());
  const s = targetLength / size0.z;
  holder.scale.setScalar(s);
  holder.updateMatrixWorld(true);
  const pre = new THREE.Box3().setFromObject(holder);
  const pc = pre.getCenter(new THREE.Vector3());
  holder.position.set(-pc.x, -pre.min.y, -pc.z); // centrado em X/Z, base em y=0
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const size = box.getSize(new THREE.Vector3());
  rig.length = size.z; rig.width = size.x; rig.height = size.y;

  // rodas: nós cujo nome contém "wheel"
  const wheelObjs: THREE.Object3D[] = [];
  holder.traverse((o) => { if (/wheel/i.test(o.name) && !wheelObjs.some((w) => isAncestor(w, o))) wheelObjs.push(o); });
  const centers = wheelObjs.map((w) => new THREE.Box3().setFromObject(w).getCenter(new THREE.Vector3()));
  rig.body.add(holder);
  if (wheelObjs.length >= 4) {
    const idx = [0, 1, 2, 3].map((k) => {
      const front = k < 2, left = k % 2 === 0;
      let best = -1, bestScore = -Infinity;
      centers.forEach((c, i) => {
        const score = (front ? c.z : -c.z) * 2 + (left ? c.x : -c.x);
        if (score > bestScore) { bestScore = score; best = i; }
      });
      return best;
    });
    if (new Set(idx).size === 4) {
      const wb = new THREE.Box3().setFromObject(wheelObjs[idx[0]]).getSize(new THREE.Vector3());
      rig.wheelRadius = wb.y / 2;
      rig.track = Math.abs(centers[idx[0]].x - centers[idx[1]].x);
      rig.wheelbase = Math.abs(centers[idx[0]].z - centers[idx[2]].z);
      rig.frontAxleZ = (centers[idx[0]].z + centers[idx[1]].z) / 2;
      rig.wheelY = centers[idx[0]].y;
      for (const i of idx) {
        const steer = new THREE.Group();
        const spin = new THREE.Group();
        steer.position.copy(centers[i]);
        steer.add(spin);
        rig.root.add(steer);
        rig.root.updateMatrixWorld(true);
        spin.attach(wheelObjs[i]);
        rig.wheels.push({ steer, spin });
      }
    }
  }
  if (rig.wheels.length !== 4) addSimpleWheels(rig, box);
  rig.root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m?.isMeshStandardMaterial) return;
    if (/tail.*emission/i.test(m.name) && !rig.modelTail.includes(m)) rig.modelTail.push(m);
    else if (/head.*emissi/i.test(m.name) && !rig.modelHead.includes(m)) rig.modelHead.push(m);
  });
  rig.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return rig;
}

function isAncestor(a: THREE.Object3D, b: THREE.Object3D) {
  let p = b.parent;
  while (p) { if (p === a) return true; p = p.parent; }
  return false;
}

function addSimpleWheels(rig: CarRig, box: THREE.Box3) {
  rig.wheels = [];
  const r = 0.3;
  const geo = new THREE.CylinderGeometry(r, r, 0.22, 16);
  geo.rotateZ(Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.8 });
  const L = box.max.z - box.min.z;
  rig.wheelRadius = r;
  rig.track = (box.max.x - box.min.x) - 0.25;
  rig.wheelbase = L * 0.62;
  rig.frontAxleZ = rig.wheelbase / 2;
  rig.wheelY = box.min.y + r;
  for (const [f, l] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const steer = new THREE.Group();
    const spin = new THREE.Group();
    spin.add(new THREE.Mesh(geo, mat));
    steer.add(spin);
    steer.position.set((l * rig.track) / 2, rig.wheelY, (f * rig.wheelbase) / 2);
    rig.root.add(steer);
    rig.wheels.push({ steer, spin });
  }
}

function fallbackRig(rig: CarRig, L: number) {
  rig.temporary = true;
  const paint = new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.35, metalness: 0.5 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1b252d, roughness: 0.1, metalness: 0.6 });
  const lower = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, L), paint);
  lower.position.y = 0.55;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.5, L * 0.5), glass);
  cabin.position.set(0, 1.1, -0.15);
  rig.body.add(lower, cabin);
  rig.length = L; rig.width = 1.7; rig.height = 1.4;
  addSimpleWheels(rig, new THREE.Box3(new THREE.Vector3(-0.85, 0, -L / 2), new THREE.Vector3(0.85, 1.4, L / 2)));
  rig.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return rig;
}
