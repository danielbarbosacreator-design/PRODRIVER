import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import type { SurfaceId } from '../physics/surfaces';

/**
 * Efeitos de pneu dirigidos pela física (nada é disparado por animação ou evento arbitrário):
 * - por roda: deslizamento combinado normalizado (sN, 1 = pico de aderência), velocidade de
 *   deslizamento do contato, κ, α, carga, roda travada, superfície;
 * - derivados: intensidade de drift (ângulo de deriva da carroceria + deslize lateral traseiro),
 *   frenagem com travamento, patinada das rodas motrizes, ABS;
 * - saídas: fumaça/poeira/spray/detritos (partículas), marcas no chão e estado para o áudio.
 */

export type FxKind = 'nenhum' | 'lateral' | 'travada' | 'patinando' | 'arrancada';
export interface WheelFx { e: number; mark: number; squeal: number; kind: FxKind; surface: SurfaceId }
export interface TireFxState {
  wheels: WheelFx[];
  drift: number; // 0..1
  driftLevel: 0 | 1 | 2 | 3; // nenhum, leve, médio, forte
  brakeSkid: number; // 0..1
  spin: number; // 0..1
  abs: number;
  squeal: number; // pneu cantando (asfalto seco)
  lock: number; // pneu travando
  spinAudio: number; // patinada na arrancada
  wet: number; // spray (asfalto molhado)
  offroad: number; // deslize em grama/terra/cascalho
  offroadKind: 'grass' | 'dirt' | 'gravel' | null;
  recovery: number; // evento: retomada de aderência (0 = nada)
}

export const DRIFT_LABEL = ['—', 'leve', 'médio', 'forte'] as const;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

// ---------------------------------------------------------------- textura procedural de fumaça
function puffTexture() {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  // vários lóbulos suaves sobrepostos = nuvem irregular
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 14; i++) {
    const r = s * (0.16 + rnd() * 0.18);
    const x = s / 2 + (rnd() - 0.5) * s * 0.34;
    const y = s / 2 + (rnd() - 0.5) * s * 0.34;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.34)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

const VERT = /* glsl */ `
  attribute vec4 aColor;
  attribute float aSize;
  attribute float aRot;
  uniform float uScale;
  varying vec4 vColor;
  varying float vRot;
  #include <fog_pars_vertex>
  void main() {
    vColor = aColor;
    vRot = aRot;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(0.1, -mvPosition.z);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
const FRAG = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uHard;
  uniform vec3 uLight;
  varying vec4 vColor;
  varying float vRot;
  #include <fog_pars_fragment>
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float c = cos(vRot), s = sin(vRot);
    p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + 0.5;
    float a;
    if (uHard > 0.5) a = 1.0 - smoothstep(0.32, 0.5, length(p - 0.5));
    else a = texture2D(uTex, p).a * 2.2;
    a *= vColor.a;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vColor.rgb * uLight, a);
    #include <fog_fragment>
  }`;

/** Pool de partículas (um único draw call), atualizado na CPU. */
class Particles {
  readonly points: THREE.Points;
  private n: number;
  private next = 0;
  private pos: Float32Array; private vel: Float32Array;
  private col: Float32Array; private size: Float32Array; private rot: Float32Array;
  private age: Float32Array; private life: Float32Array;
  private s0: Float32Array; private s1: Float32Array; private a0: Float32Array;
  private rotV: Float32Array; private drag: Float32Array; private grav: Float32Array;
  private rgb: Float32Array;
  private geo: THREE.BufferGeometry;
  private mat: THREE.ShaderMaterial;
  alive = 0;

  constructor(n: number, hard: boolean, tex: THREE.Texture) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3);
    this.col = new Float32Array(n * 4); this.size = new Float32Array(n); this.rot = new Float32Array(n);
    this.age = new Float32Array(n).fill(1e9); this.life = new Float32Array(n).fill(1);
    this.s0 = new Float32Array(n); this.s1 = new Float32Array(n); this.a0 = new Float32Array(n);
    this.rotV = new Float32Array(n); this.drag = new Float32Array(n); this.grav = new Float32Array(n);
    this.rgb = new Float32Array(n * 3);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aRot', new THREE.BufferAttribute(this.rot, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTex: { value: tex }, uScale: { value: 400 }, uHard: { value: hard ? 1 : 0 }, uLight: { value: new THREE.Color(1, 1, 1) } }]),
    });
    this.mat.uniforms.uTex.value = tex;
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, s0: number, s1: number, alpha: number, r: number, g: number, b: number, drag: number, grav: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    this.rgb[k] = r; this.rgb[k + 1] = g; this.rgb[k + 2] = b;
    this.age[i] = 0; this.life[i] = life;
    this.s0[i] = s0; this.s1[i] = s1; this.a0[i] = alpha;
    this.rot[i] = Math.random() * 6.283; this.rotV[i] = (Math.random() - 0.5) * 1.2;
    this.drag[i] = drag; this.grav[i] = grav;
  }

  update(dt: number, scale: number, light: THREE.Color) {
    this.mat.uniforms.uScale.value = scale;
    (this.mat.uniforms.uLight.value as THREE.Color).copy(light);
    let alive = 0;
    for (let i = 0; i < this.n; i++) {
      const a = (this.age[i] += dt);
      const L = this.life[i];
      if (a >= L) { this.col[i * 4 + 3] = 0; this.size[i] = 0; continue; }
      alive++;
      const k = i * 3;
      const dk = Math.exp(-this.drag[i] * dt);
      this.vel[k] *= dk; this.vel[k + 2] *= dk;
      this.vel[k + 1] = this.vel[k + 1] * dk - this.grav[i] * dt;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.grav[i] > 1 && this.pos[k + 1] < -0.05) { this.age[i] = L; continue; } // detrito caiu no chão
      const t = a / L;
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      const fadeIn = clamp01(t / 0.08);
      const fadeOut = 1 - t * t;
      this.col[i * 4] = this.rgb[k]; this.col[i * 4 + 1] = this.rgb[k + 1]; this.col[i * 4 + 2] = this.rgb[k + 2];
      this.col[i * 4 + 3] = this.a0[i] * fadeIn * fadeOut;
      this.rot[i] += this.rotV[i] * dt;
    }
    this.alive = alive;
    for (const n of ['position', 'aColor', 'aSize', 'aRot']) (this.geo.attributes[n] as THREE.BufferAttribute).needsUpdate = true;
  }
}

// ---------------------------------------------------------------- marcas no chão
const MARK_RGB: Record<SurfaceId, [number, number, number, number]> = {
  asphalt: [0.025, 0.025, 0.025, 0.78],
  concrete: [0.04, 0.04, 0.04, 0.7],
  wet: [0.03, 0.03, 0.035, 0.22],
  grass: [0.16, 0.13, 0.07, 0.7],
  dirt: [0.2, 0.13, 0.07, 0.62],
  gravel: [0.25, 0.23, 0.2, 0.5],
};

interface Track { on: boolean; p: THREE.Vector3; l: THREE.Vector3; r: THREE.Vector3; hasEdge: boolean; a: number }

/** Faixas de pneu num anel de memória: seguem o contato real de cada roda e desbotam com o tempo. */
class SkidMarks {
  readonly mesh: THREE.Mesh;
  private max: number;
  private seg = 0;
  private count = 0;
  private pos: Float32Array; private col: Float32Array; private base: Float32Array; private birth: Float32Array;
  private geo: THREE.BufferGeometry;
  private tracks: Track[] = [];
  private fadeTimer = 0;
  private time = 0;
  static HOLD = 40; static FADE = 35;

  constructor(max = 4000) {
    this.max = max;
    this.pos = new Float32Array(max * 12);
    this.col = new Float32Array(max * 16);
    this.base = new Float32Array(max * 4);
    this.birth = new Float32Array(max);
    const idx = new Uint32Array(max * 6);
    for (let i = 0; i < max; i++) {
      const v = i * 4, o = i * 6;
      idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2; idx[o + 3] = v; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    for (let i = 0; i < 4; i++) this.tracks.push({ on: false, p: new THREE.Vector3(), l: new THREE.Vector3(), r: new THREE.Vector3(), hasEdge: false, a: 0 });
  }

  get segments() { return this.count; }

  clear() { this.count = 0; this.seg = 0; this.geo.setDrawRange(0, 0); for (const t of this.tracks) t.on = false; }

  private static _d = new THREE.Vector3();
  private static _s = new THREE.Vector3();

  /** Ponto de contato atual da roda i; intensidade 0 encerra a faixa. */
  add(i: number, p: THREE.Vector3, n: THREE.Vector3, intensity: number, surface: SurfaceId, halfWidth: number) {
    const tr = this.tracks[i];
    if (intensity < 0.06) { tr.on = false; return; }
    if (!tr.on) { tr.on = true; tr.hasEdge = false; tr.p.copy(p); tr.a = intensity; return; }
    const d = SkidMarks._d.subVectors(p, tr.p);
    d.addScaledVector(n, -d.dot(n));
    const len = d.length();
    if (len < 0.14) return;
    if (len > 3) { tr.p.copy(p); tr.hasEdge = false; return; } // reposicionado / salto
    d.divideScalar(len);
    const side = SkidMarks._s.crossVectors(n, d).normalize().multiplyScalar(halfWidth);
    const lift = 0.018;
    if (!tr.hasEdge) {
      tr.l.copy(tr.p).add(side).addScaledVector(n, lift);
      tr.r.copy(tr.p).sub(side).addScaledVector(n, lift);
      tr.hasEdge = true;
    }
    const nl = new THREE.Vector3().copy(p).add(side).addScaledVector(n, lift);
    const nr = new THREE.Vector3().copy(p).sub(side).addScaledVector(n, lift);
    const [cr, cg, cb, ca] = MARK_RGB[surface];
    const a0 = ca * clamp01(tr.a), a1 = ca * clamp01(intensity);
    const s = this.seg;
    const P = this.pos, C = this.col, k = s * 12, c = s * 16;
    P.set([tr.l.x, tr.l.y, tr.l.z, tr.r.x, tr.r.y, tr.r.z, nr.x, nr.y, nr.z, nl.x, nl.y, nl.z], k);
    C.set([cr, cg, cb, a0, cr, cg, cb, a0, cr, cg, cb, a1, cr, cg, cb, a1], c);
    this.base.set([a0, a0, a1, a1], s * 4);
    this.birth[s] = this.time;
    this.seg = (s + 1) % this.max;
    this.count = Math.min(this.max, this.count + 1);
    tr.l.copy(nl); tr.r.copy(nr); tr.p.copy(p); tr.a = intensity;
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, this.count * 6);
  }

  update(dt: number) {
    this.time += dt;
    this.fadeTimer -= dt;
    if (this.fadeTimer > 0) return;
    this.fadeTimer = 0.5;
    let changed = false;
    for (let s = 0; s < this.count; s++) {
      const age = this.time - this.birth[s];
      if (age < SkidMarks.HOLD) continue;
      const f = Math.max(0, 1 - (age - SkidMarks.HOLD) / SkidMarks.FADE);
      for (let v = 0; v < 4; v++) this.col[s * 16 + v * 4 + 3] = this.base[s * 4 + v] * f;
      changed = true;
    }
    if (changed) (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }
}

// ---------------------------------------------------------------- sistema completo
const _up = new THREE.Vector3(0, 1, 0);
const _fw = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _sv = new THREE.Vector3();
const _cv = new THREE.Vector3();
const _w = new THREE.Vector3();
const _r = new THREE.Vector3();

export class TireFx {
  readonly group = new THREE.Group();
  private soft: Particles;
  private debris: Particles;
  readonly marks: SkidMarks;
  private carry = new Float32Array(4 * 3);
  private prevDrift = 0;
  private recoveryCool = 0;
  private light = new THREE.Color(1, 1, 1);
  enabled = true;
  /** fumaça de pneu no asfalto: desligada por padrão (pedido do usuário); marcas, poeira, detritos e spray continuam */
  smoke = false;
  particleScale = 1; // qualidade gráfica
  state: TireFxState = {
    wheels: [0, 1, 2, 3].map(() => ({ e: 0, mark: 0, squeal: 0, kind: 'nenhum' as FxKind, surface: 'asphalt' as SurfaceId })),
    drift: 0, driftLevel: 0, brakeSkid: 0, spin: 0, abs: 0, squeal: 0, lock: 0, spinAudio: 0, wet: 0, offroad: 0, offroadKind: null, recovery: 0,
  };

  constructor(private vehicle: Vehicle, private tireHalfWidth = 0.14) {
    const tex = puffTexture();
    this.soft = new Particles(1400, false, tex);
    this.debris = new Particles(700, true, tex);
    this.marks = new SkidMarks(4000);
    this.group.add(this.marks.mesh, this.soft.points, this.debris.points);
    this.group.name = 'efeitos-de-pneu';
  }

  get particles() { return this.soft.alive + this.debris.alive; }

  /** Lê a física do carro, atualiza partículas e marcas e devolve o estado para áudio/HUD/câmera. */
  update(dt: number, camera: THREE.PerspectiveCamera, viewHeightPx: number) {
    const v = this.vehicle;
    const st = this.state;
    const spec = v.spec;
    const staticLoad = (spec.mass * 9.81) / 4;
    const speed = v.velocity.length();
    const dirSign = Math.sign(v.speed) || 1;
    _q.copy(v.quat);
    let lockSum = 0, spinSum = 0, spinN = 0, squeal = 0, lateralRear = 0, wet = 0, off = 0;
    let offKind: TireFxState['offroadKind'] = null;
    v.wheels.forEach((wh, i) => {
      const fx = st.wheels[i];
      fx.surface = wh.surface.id;
      if (!wh.grounded) { fx.e = fx.mark = fx.squeal = 0; fx.kind = 'nenhum'; this.marks.add(i, wh.contact, wh.normal, 0, fx.surface, this.tireHalfWidth); return; }
      const loadF = clamp01(wh.load / (staticLoad * 0.5));
      const excess = clamp01((wh.sN - 1.12) / 1.3); // abaixo disso o pneu está no limite, mas sem arrastar
      const slideF = clamp01((wh.slideV - 0.6) / 5);
      let e = Math.pow(excess, 0.8) * slideF * loadF;
      const kSigned = wh.slipRatio * (Math.sign(wh.vLong) || dirSign);
      let kind: FxKind = 'nenhum';
      if (wh.locked && Math.abs(wh.vLong) > 1.2) { kind = 'travada'; e = Math.max(e, clamp01(Math.abs(wh.vLong) / 6) * loadF); }
      else if (v.brake > 0.15 && kSigned < -0.25) kind = 'travada';
      else if (wh.driveShare > 0 && kSigned > 0.22 && v.throttle > 0.15) kind = 'patinando';
      else if (e > 0.02) kind = 'lateral';
      fx.e = e;
      fx.kind = e > 0.02 ? kind : 'nenhum';
      // "cantando": começa um pouco antes do limite e cresce de forma progressiva
      fx.squeal = clamp01((wh.sN - 0.82) / 0.6) * clamp01((wh.slideV - 0.3) / 3.5) * loadF;
      const sid = wh.surface.id;
      const dry = sid === 'asphalt' || sid === 'concrete';
      fx.mark = e * (sid === 'wet' ? 0.6 : 1) * (fx.kind === 'travada' && v.absActive ? 0.5 : 1);
      // arrancada forte: pneu motriz trabalhando no limite de tração deixa marca curta mesmo sem patinar
      // (força longitudinal ≥ ~70% da aderência disponível, acelerador alto, baixa velocidade)
      if (wh.driveShare > 0 && v.throttle > 0.6 && kSigned > 0 && speed < 16) {
        const util = Math.abs(wh.fx) / Math.max(1, spec.tire.mu * wh.surface.grip * v.tuning.gripMul * wh.load);
        const launch = clamp01((util - 0.7) / 0.25) * clamp01(1 - speed / 16) * 0.6;
        if (launch > fx.mark) { fx.mark = launch; if (fx.kind === 'nenhum') fx.kind = 'arrancada'; }
      }
      if (dry) squeal = Math.max(squeal, fx.squeal);
      else if (sid === 'wet') squeal = Math.max(squeal, fx.squeal * 0.3);
      if (fx.kind === 'travada') lockSum += e;
      if (wh.driveShare > 0) { spinN++; if (fx.kind === 'patinando') spinSum += e; }
      if (!wh.front && fx.kind === 'lateral') lateralRear += e / 2;
      if (sid === 'wet') wet = Math.max(wet, clamp01(speed / 25) * 0.6 + e * 0.6);
      if (sid === 'grass' || sid === 'dirt' || sid === 'gravel') {
        const o = Math.max(e, clamp01(wh.slideV / 6) * 0.5);
        if (o > off) { off = o; offKind = sid; }
      }
      this.marks.add(i, wh.contact, wh.normal, this.enabled ? fx.mark : 0, sid, this.tireHalfWidth * (1 + 0.5 * Math.abs(Math.sin(wh.slipLat))));
      // travamento produz fumaça leve/moderada; com ABS atuando o pneu fica perto do pico (pouca fumaça)
      const mul = fx.kind === 'travada' ? (v.absActive ? 0.25 : 0.45) : 1;
      if (this.enabled) this.emit(i, dt, e, speed, mul);
    });
    const betaI = clamp01((Math.abs(v.beta) - 0.1) / 0.45) * clamp01((speed - 3) / 6);
    st.drift = Math.max(betaI, clamp01(lateralRear * 1.2));
    st.driftLevel = st.drift < 0.08 ? 0 : st.drift < 0.35 ? 1 : st.drift < 0.7 ? 2 : 3;
    st.brakeSkid = clamp01(lockSum / 2);
    st.spin = spinN ? clamp01(spinSum / spinN) : 0;
    st.abs = v.absActive;
    st.squeal = squeal;
    st.lock = st.brakeSkid;
    st.spinAudio = st.spin;
    st.wet = wet;
    st.offroad = off;
    st.offroadKind = offKind;
    // retomada de aderência: a derrapagem cai rápido depois de ter sido forte
    this.recoveryCool -= dt;
    st.recovery = 0;
    if (this.prevDrift > 0.4 && st.drift < 0.15 && this.recoveryCool <= 0) { st.recovery = this.prevDrift; this.recoveryCool = 1.2; }
    this.prevDrift = st.drift > this.prevDrift ? st.drift : this.prevDrift * Math.exp(-3 * dt);

    const scale = viewHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    this.soft.update(dt, scale, this.light);
    this.debris.update(dt, scale, this.light);
    this.marks.update(dt);
    return st;
  }

  /** Emissão por roda, conforme superfície e intensidade física. */
  private emit(i: number, dt: number, e: number, speed: number, mul = 1) {
    const v = this.vehicle;
    const wh = v.wheels[i];
    const sid = wh.surface.id;
    const q = this.particleScale;
    // velocidade do ponto de contato no mundo e do "piso" da banda de rodagem
    _w.copy(v.angularVelocity);
    _r.subVectors(wh.contact, v.pos);
    _cv.copy(_w).cross(_r).add(v.velocity);
    _fw.set(0, 0, 1).applyQuaternion(_q).applyAxisAngle(_up, wh.steer);
    _sv.copy(_cv).addScaledVector(_fw, -wh.wheelSpeed); // deslizamento (mundo)
    const c = wh.contact;
    const rnd = (s: number) => (Math.random() - 0.5) * s;
    const out = (rateSoft: number, rateDebris: number, k: 0 | 1 | 2) => {
      const j = i * 3 + k;
      this.carry[j] += (rateSoft + rateDebris) * q * dt;
      let n = Math.floor(this.carry[j]);
      this.carry[j] -= n;
      const total = rateSoft + rateDebris || 1;
      while (n-- > 0) {
        const debris = Math.random() < rateDebris / total;
        const x = c.x + rnd(0.25), y = c.y + 0.08, z = c.z + rnd(0.25);
        switch (sid) {
          case 'asphalt': case 'concrete': {
            const g = 0.82 + Math.random() * 0.1;
            this.soft.emit(x, y + 0.1, z, _cv.x * 0.14 + rnd(1.2), 0.5 + Math.random() * 0.8, _cv.z * 0.14 + rnd(1.2),
              2.2 + Math.random() * 1.6, 0.5, 3.2 + e * 2.2, 0.28 + e * 0.3, g, g, g * 1.01, 1.1, -0.18);
            break;
          }
          case 'wet': {
            const vx = _cv.x * 0.55 - _sv.x * 0.2 + rnd(1.6), vz = _cv.z * 0.55 - _sv.z * 0.2 + rnd(1.6);
            if (debris) this.debris.emit(x, y, z, vx, 1.4 + Math.random() * 1.6, vz, 0.5 + Math.random() * 0.3, 0.035, 0.03, 0.55, 0.8, 0.86, 0.92, 0.6, 9.8);
            else this.soft.emit(x, y + 0.05, z, vx * 0.8, 0.6 + Math.random() * 0.6, vz * 0.8, 0.7 + Math.random() * 0.5, 0.3, 1.6, 0.2, 0.86, 0.9, 0.95, 2.2, 0.6);
            break;
          }
          case 'grass': {
            const vx = -_sv.x * 0.35 + rnd(1.4), vz = -_sv.z * 0.35 + rnd(1.4);
            if (debris) {
              const t = Math.random();
              this.debris.emit(x, y, z, vx, 1.8 + Math.random() * 2.2, vz, 0.8 + Math.random() * 0.5, 0.06, 0.05, 0.95,
                0.22 + t * 0.18, 0.36 + t * 0.2, 0.1, 0.9, 9.8);
            } else this.soft.emit(x, y, z, vx * 0.3, 0.4, vz * 0.3, 1.2, 0.4, 1.8, 0.16, 0.55, 0.5, 0.36, 1.6, -0.05);
            break;
          }
          case 'dirt': {
            const vx = -_sv.x * 0.3 + _cv.x * 0.1 + rnd(1.4), vz = -_sv.z * 0.3 + _cv.z * 0.1 + rnd(1.4);
            if (debris) this.debris.emit(x, y, z, vx, 1.5 + Math.random() * 2, vz, 0.7 + Math.random() * 0.4, 0.07, 0.06, 0.95, 0.34, 0.24, 0.14, 0.7, 9.8);
            else this.soft.emit(x, y + 0.1, z, vx * 0.35, 0.5 + Math.random() * 0.6, vz * 0.35, 2.4 + Math.random() * 1.4, 0.6, 3.8 + e * 2, 0.32 + e * 0.2, 0.62, 0.48, 0.33, 1.0, -0.12);
            break;
          }
          case 'gravel': {
            const vx = -_sv.x * 0.4 + rnd(1.6), vz = -_sv.z * 0.4 + rnd(1.6);
            if (debris) {
              const g = 0.42 + Math.random() * 0.2;
              this.debris.emit(x, y, z, vx, 1.6 + Math.random() * 2.4, vz, 0.8 + Math.random() * 0.4, 0.05, 0.05, 1, g, g * 0.95, g * 0.88, 0.5, 9.8);
            } else this.soft.emit(x, y + 0.1, z, vx * 0.3, 0.5 + Math.random() * 0.5, vz * 0.3, 2 + Math.random(), 0.5, 3.0, 0.24 + e * 0.15, 0.7, 0.67, 0.62, 1.1, -0.1);
            break;
          }
        }
      }
    };
    switch (sid) {
      case 'asphalt': case 'concrete': out(this.smoke && e > 0.04 ? (20 + 95 * e) * mul : 0, 0, 0); break;
      case 'wet': { const s = clamp01((speed - 8) / 20); out(s * 12 + e * 22 * mul, s * 22 + e * 45 * mul, 1); break; }
      case 'grass': out(e * 14, e * 90 + (e > 0.04 ? 10 : 0), 0); break;
      case 'dirt': { const s = clamp01((speed - 6) / 20) * 0.25; out(e * 55 + s * 18, e * 45, 2); break; }
      case 'gravel': { const s = clamp01((speed - 6) / 20) * 0.2; out(e * 40 + s * 12, e * 70, 2); break; }
    }
  }

  clear() { this.marks.clear(); }
}
