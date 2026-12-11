import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Assets } from '../assets/assets';
import type { CarRig } from '../vehicle/carVisual';
import { torqueAt, type DriveType, type VehicleSpec } from '../vehicle/spec';
import { CarLook, FINISHES, WHEEL_MODELS } from './look';
import {
  PRESETS, STAGES, TIRES, applySetup, defaultSetup, drivesFor, estimatePerf, presetSetup, sanitize,
  type Finish, type Perf, type TireType, type VehicleSetup,
} from './setup';
import type { SetupStore } from './store';

/** Geometria física a partir do modelo (mesma regra do jogo: no máximo ±15% do valor da ficha). */
export function rigGeometry(rig: CarRig, spec: VehicleSpec, wheelScale = 1) {
  const near = (v: number, ref: number) => THREE.MathUtils.clamp(v, ref * 0.85, ref * 1.15);
  if (rig.temporary) return undefined;
  return { radius: near(rig.wheelRadius, spec.wheelRadius) * wheelScale, track: near(rig.track, spec.track), wheelbase: near(rig.wheelbase, spec.wheelbase) };
}

export interface GarageHooks {
  specs: Record<string, VehicleSpec>;
  available(id: string): boolean;
  buildRig(spec: VehicleSpec): Promise<CarRig>;
  /** reconstrói o veículo do jogador com a preparação (física + visual) */
  apply(specId: string, setup: VehicleSetup): Promise<void>;
  activeSpec(): string;
  toast(msg: string, ms?: number): void;
  onToggle(open: boolean): void;
}

type Cat = 'veiculos' | 'visual' | 'rodas' | 'motor' | 'suspensao' | 'transmissao' | 'pneus' | 'setups';
const CATS: [Cat, string, string][] = [
  ['veiculos', 'Veículos', 'M3 13l2-5h14l2 5v5h-2a2 2 0 0 1-4 0H9a2 2 0 0 1-4 0H3zM6 13h12'],
  ['visual', 'Pintura e visual', 'M4 20l5-5m0 0l8-8 3 3-8 8m-3-3l3 3M14 6l3 3'],
  ['rodas', 'Rodas', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'],
  ['motor', 'Motor', 'M4 10h3l2-3h6l2 3h3v7h-3l-2 2H9l-2-2H4zM12 7V4'],
  ['suspensao', 'Suspensão', 'M12 3v4m0 10v4M8 7h8l-8 3h8l-8 3h8l-8 3h8'],
  ['transmissao', 'Transmissão', 'M6 4v16M12 4v16M18 4v8M6 12h12'],
  ['pneus', 'Pneus', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14z'],
  ['setups', 'Setups salvos', 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6'],
];
const DRIVE_LABEL: Record<DriveType, string> = { fwd: 'Dianteira (FWD)', rwd: 'Traseira (RWD)', awd: 'Integral (AWD)' };
const SWATCHES = ['#16191f', '#f2f3f5', '#9aa1a9', '#c0182a', '#0b4fd8', '#1f7a4d', '#f2b705', '#ff6a00', '#5b2a86', '#7a4b2a'];

class Studio {
  scene = new THREE.Scene();
  cam = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  controls: OrbitControls;
  stage = new THREE.Group();
  private shadowBlob: THREE.Mesh;
  private key: THREE.DirectionalLight;

  constructor(private renderer: THREE.WebGLRenderer) {
    const pm = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();
    this.scene.environmentIntensity = 0.75;
    this.scene.background = gradientTexture();
    this.scene.fog = new THREE.Fog(0x07090d, 14, 32);
    // piso escuro e brilhante (reflexos do ambiente) + plataforma giratória com anel de luz
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 96), new THREE.MeshStandardMaterial({ color: 0x0b0d11, roughness: 0.42, metalness: 0.2, envMapIntensity: 0.18 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.75, 0.05, 128), new THREE.MeshStandardMaterial({ color: 0x151920, roughness: 0.3, metalness: 0.4, envMapIntensity: 0.3 }));
    disc.position.y = 0.025;
    disc.receiveShadow = true;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.74, 0.012, 8, 160), new THREE.MeshBasicMaterial({ color: 0x3f9bff }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.05;
    this.shadowBlob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.85 }));
    this.shadowBlob.rotation.x = -Math.PI / 2;
    this.shadowBlob.position.y = 0.052;
    this.scene.add(floor, disc, ring, this.shadowBlob, this.stage);
    // faixas de luz no teto (visual) e iluminação de estúdio
    const strip = new THREE.MeshBasicMaterial({ color: 0xffffff });
    for (const x of [-2.4, 0, 2.4]) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.03, 7), strip);
      s.position.set(x, 6, 0);
      this.scene.add(s);
    }
    this.key = new THREE.DirectionalLight(0xffffff, 2.4);
    this.key.position.set(3.5, 7, 4);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    const sc = this.key.shadow.camera;
    sc.left = sc.bottom = -4.5; sc.right = sc.top = 4.5; sc.near = 1; sc.far = 20;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.radius = 4;
    const fill = new THREE.DirectionalLight(0x9ab8ff, 0.7);
    fill.position.set(-6, 3, -3);
    const rim = new THREE.SpotLight(0xffffff, 90, 25, 0.55, 0.7, 1.5);
    rim.position.set(0, 5.5, -7);
    const hemi = new THREE.HemisphereLight(0xbcd2ff, 0x101216, 0.35);
    this.scene.add(this.key, fill, rim, rim.target, hemi);
    this.cam.position.set(5.6, 2.1, 6.4);
    this.controls = new OrbitControls(this.cam, renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, enablePan: false, minDistance: 3.6, maxDistance: 12, maxPolarAngle: 1.47, minPolarAngle: 0.25, autoRotate: true, autoRotateSpeed: 0.55, enabled: false });
    this.controls.target.set(0, 0.7, 0);
    this.controls.addEventListener('start', () => { this.controls.autoRotate = false; });
  }

  show(rig: CarRig | null) {
    this.stage.clear();
    if (!rig) return;
    this.stage.add(rig.root);
    rig.root.position.set(0, 0, 0);
    rig.root.quaternion.identity();
    this.shadowBlob.scale.set(rig.width * 1.5, rig.length * 1.25, 1);
  }

  frame() {
    const c = this.renderer.domElement;
    const a = c.clientWidth / Math.max(1, c.clientHeight);
    if (Math.abs(this.cam.aspect - a) > 1e-3) { this.cam.aspect = a; this.cam.updateProjectionMatrix(); }
    this.controls.update();
    this.renderer.render(this.scene, this.cam);
  }
}

function gradientTexture() {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#131824'); gr.addColorStop(0.55, '#0a0d13'); gr.addColorStop(1, '#050608');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function blobTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,0.9)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/** Pose estática na plataforma: rodas na posição de repouso calculada com a preparação (altura real). */
function poseOnStage(rig: CarRig, base: VehicleSpec, tuned: VehicleSpec, setup: VehicleSetup) {
  const g = rigGeometry(rig, base, setup.visual.wheelScale) ?? { radius: base.wheelRadius * setup.visual.wheelScale, track: base.track, wheelbase: base.wheelbase };
  const a = g.wheelbase * (1 - tuned.frontWeight), b = g.wheelbase * tuned.frontWeight;
  const sus = tuned.suspension;
  const mountY = g.radius + sus.restLength - 0.1 - tuned.comHeight;
  rig.alignToCom(tuned.comHeight, a);
  let low = Infinity;
  for (let i = 0; i < 4; i++) {
    const front = i < 2, left = i % 2 === 0;
    const rest = Math.max(0.16, sus.restLength + (front ? sus.restOffsetF ?? 0 : sus.restOffsetR ?? 0));
    const k = front ? sus.springF : sus.springR;
    const comp = Math.min(rest * 0.85, (tuned.mass * 9.81 * (front ? tuned.frontWeight : 1 - tuned.frontWeight)) / 2 / k);
    const y = mountY - rest + comp;
    const toe = THREE.MathUtils.degToRad(front ? sus.toeF ?? 0 : sus.toeR ?? 0);
    rig.updateWheel(i, left ? g.track / 2 : -g.track / 2, y, front ? a : -b, left ? -toe : toe, 0);
    low = Math.min(low, y - g.radius);
  }
  rig.root.position.y = 0.05 - low;
}

export class Garage {
  isOpen = false;
  private studio: Studio | null = null;
  private root: HTMLElement;
  private nav!: HTMLElement;
  private panel!: HTMLElement;
  private stats!: HTMLElement;
  private chart!: HTMLCanvasElement;
  private title!: HTMLElement;
  private notes!: HTMLElement;
  private confirm!: HTMLElement;
  private cat: Cat = 'visual';
  private specId = '';
  private draft!: VehicleSetup;
  private appliedSpec = '';
  private applied!: VehicleSetup;
  private rig: CarRig | null = null;
  private look: CarLook | null = null;
  private loading = 0;
  private perfBase: Perf | null = null;
  private perfMod: Perf | null = null;
  private perfTimer = 0;

  constructor(app: HTMLElement, private renderer: THREE.WebGLRenderer, private assets: Assets, private store: SetupStore, private hooks: GarageHooks) {
    this.root = document.createElement('div');
    this.root.className = 'garage';
    this.root.innerHTML = `
      <div class="g-top">
        <div class="g-brand"><b>GARAGEM</b><span class="g-veh"></span></div>
        <div class="g-actions">
          <button data-a="restore" title="Volta todos os ajustes deste veículo para o original">Restaurar original</button>
          <button data-a="cancel" title="Descarta o que não foi aplicado">Cancelar</button>
          <button data-a="apply" class="primary">Aplicar</button>
          <button data-a="close" class="ghost" title="Voltar ao jogo (B ou ESC)">✕</button>
        </div>
      </div>
      <nav class="g-nav"></nav>
      <section class="g-panel"></section>
      <div class="g-stats"></div>
      <div class="g-chart"><canvas width="520" height="220"></canvas><div class="g-legend"><i class="o"></i>original <i class="m"></i>preparado <span>• potência (cv) — torque (N·m)</span></div></div>
      <div class="g-hint">Arraste para girar • Roda do mouse para aproximar • <kbd>B</kbd>/<kbd>ESC</kbd> volta ao jogo</div>
      <div class="g-notes"></div>
      <div class="g-confirm"><p>Há alterações não aplicadas.</p><button data-a="apply-close" class="primary">Aplicar e sair</button><button data-a="discard">Descartar</button><button data-a="stay">Continuar editando</button></div>
      <div class="g-loading">Carregando modelo…</div>`;
    app.appendChild(this.root);
    this.nav = this.root.querySelector('.g-nav')!;
    this.panel = this.root.querySelector('.g-panel')!;
    this.stats = this.root.querySelector('.g-stats')!;
    this.chart = this.root.querySelector('.g-chart canvas')!;
    this.title = this.root.querySelector('.g-veh')!;
    this.notes = this.root.querySelector('.g-notes')!;
    this.confirm = this.root.querySelector('.g-confirm')!;
    for (const [id, label, icon] of CATS) {
      const b = document.createElement('button');
      b.dataset.cat = id;
      b.innerHTML = `<svg viewBox="0 0 24 24"><path d="${icon}"/></svg><span>${label}</span>`;
      b.onclick = () => { this.cat = id; this.renderPanel(); };
      this.nav.appendChild(b);
    }
    this.root.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('[data-a]')?.dataset.a;
      if (!a) return;
      if (a === 'apply') void this.applyDraft();
      else if (a === 'cancel') void this.cancel();
      else if (a === 'restore') this.restore();
      else if (a === 'close') this.requestClose();
      else if (a === 'apply-close') void this.applyDraft().then(() => this.close());
      else if (a === 'discard') void this.cancel();
      else if (a === 'stay') this.confirm.classList.remove('show');
    });
  }

  get dirty() {
    return this.specId !== this.appliedSpec || JSON.stringify(this.draft) !== JSON.stringify(this.applied);
  }

  async open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.studio ??= new Studio(this.renderer);
    this.studio.controls.enabled = true;
    this.studio.controls.autoRotate = true;
    this.root.classList.add('show');
    this.confirm.classList.remove('show');
    this.hooks.onToggle(true);
    this.appliedSpec = this.hooks.activeSpec();
    this.applied = this.setupFor(this.appliedSpec);
    await this.select(this.appliedSpec, structuredClone(this.applied));
  }

  requestClose() {
    if (!this.isOpen) return;
    if (this.dirty) { this.confirm.classList.add('show'); return; }
    this.close();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('show');
    this.confirm.classList.remove('show');
    if (this.studio) { this.studio.controls.enabled = false; this.studio.show(null); }
    this.look?.dispose();
    this.rig = null; this.look = null;
    this.hooks.onToggle(false);
  }

  frame() {
    this.studio?.frame();
  }

  private setupFor(id: string) {
    const spec = this.hooks.specs[id];
    return sanitize(spec, this.store.current(id) ?? defaultSetup(spec));
  }

  /** Seleciona um veículo no catálogo: carrega o modelo e mostra na plataforma (sem recarregar a página). */
  private async select(id: string, setup: VehicleSetup) {
    const spec = this.hooks.specs[id];
    this.specId = id;
    this.draft = sanitize(spec, setup);
    const token = ++this.loading;
    this.root.classList.add('busy');
    const rig = await this.hooks.buildRig(spec);
    if (token !== this.loading || !this.isOpen) return;
    this.root.classList.remove('busy');
    this.look?.dispose();
    this.rig = rig;
    this.look = new CarLook(rig, this.assets);
    this.studio!.show(rig);
    this.title.textContent = `${spec.name} • ${spec.category}`;
    this.perfBase = estimatePerf(spec);
    this.refresh(true);
    this.renderPanel();
  }

  /** Atualiza visual + pose em tempo real e (com atraso curto) os números de desempenho. */
  private refresh(perfNow = false) {
    const spec = this.hooks.specs[this.specId];
    assignInto(this.draft, sanitize(spec, this.draft)); // mantém o mesmo objeto (os controles escrevem nele)
    if (this.rig && this.look) {
      this.look.apply(this.draft.visual, this.draft.susp.camberF, this.draft.susp.camberR);
      poseOnStage(this.rig, spec, applySetup(spec, this.draft).spec, this.draft);
    }
    const notes = [...(this.look?.caps.notes ?? [])];
    if (this.dirty) notes.unshift('Alterações ainda não aplicadas ao carro — clique em Aplicar.');
    this.notes.innerHTML = notes.map((n) => `<p>${n}</p>`).join('');
    this.root.classList.toggle('dirty', this.dirty);
    clearTimeout(this.perfTimer);
    const run = () => { this.perfMod = estimatePerf(applySetup(spec, this.draft).spec); this.renderStats(); this.drawChart(); };
    if (perfNow) run(); else this.perfTimer = window.setTimeout(run, 90);
  }

  private async applyDraft() {
    const spec = this.hooks.specs[this.specId];
    this.draft = sanitize(spec, this.draft);
    this.store.setCurrent(this.specId, this.draft);
    this.store.activeSpec = this.specId;
    await this.hooks.apply(this.specId, this.draft);
    this.appliedSpec = this.specId;
    this.applied = structuredClone(this.draft);
    this.refresh(true);
    this.hooks.toast(`Configuração aplicada • ${spec.name}`, 1800);
  }

  private async cancel() {
    this.confirm.classList.remove('show');
    const wasOpen = this.isOpen;
    if (this.specId !== this.appliedSpec) await this.select(this.appliedSpec, structuredClone(this.applied));
    else { this.draft = structuredClone(this.applied); this.refresh(true); this.renderPanel(); }
    if (wasOpen) this.close();
  }

  private restore() {
    const spec = this.hooks.specs[this.specId];
    this.draft = defaultSetup(spec);
    this.refresh(true);
    this.renderPanel();
    this.hooks.toast('Configuração original restaurada (clique em Aplicar para usar no carro)', 2200);
  }

  // ------------------------------------------------------------------ interface
  private renderPanel() {
    this.nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.cat === this.cat));
    const p = this.panel;
    p.innerHTML = '';
    const spec = this.hooks.specs[this.specId];
    const d = this.draft;
    const caps = this.look?.caps;
    const h = (t: string) => { const e = document.createElement('h3'); e.textContent = t; p.appendChild(e); };
    const note = (t: string) => { const e = document.createElement('p'); e.className = 'g-note'; e.textContent = t; p.appendChild(e); };
    const changed = (keepPreset = false) => { if (!keepPreset) this.draft.preset = 'Personalizado'; this.refresh(); };
    const slider = (label: string, get: () => number, set: (v: number) => void, min: number, max: number, step: number, fmt: (v: number) => string, ref?: number, disabled?: string) => {
      const row = document.createElement('label');
      row.className = 'g-slider' + (disabled ? ' off' : '');
      row.innerHTML = `<span class="l">${label}</span><span class="v"></span><input type="range" min="${min}" max="${max}" step="${step}">${disabled ? `<small>${disabled}</small>` : ''}`;
      const inp = row.querySelector('input')!, out = row.querySelector('.v')!;
      inp.value = String(get());
      inp.disabled = !!disabled;
      if (ref !== undefined) row.style.setProperty('--ref', `${((ref - min) / (max - min)) * 100}%`);
      const show = () => { const v = get(); out.textContent = fmt(v); row.classList.toggle('mod', ref !== undefined && Math.abs(v - ref) > step * 0.5); };
      show();
      inp.oninput = () => { set(Number(inp.value)); show(); changed(); };
      p.appendChild(row);
    };
    const seg = <T extends string>(label: string, opts: [T, string, boolean?][], cur: T, set: (v: T) => void, extra?: string, preset = false) => {
      const row = document.createElement('div');
      row.className = 'g-seg';
      row.innerHTML = `<span class="l">${label}</span><div></div>${extra ? `<small>${extra}</small>` : ''}`;
      const box = row.querySelector('div')!;
      for (const [v, t, off] of opts) {
        const b = document.createElement('button');
        b.textContent = t;
        b.disabled = !!off;
        b.classList.toggle('on', v === cur);
        b.onclick = () => { set(v); changed(preset); this.renderPanel(); };
        box.appendChild(b);
      }
      p.appendChild(row);
    };
    const color = (label: string, get: () => string, set: (v: string) => void, disabled?: string, swatches = false) => {
      const row = document.createElement('div');
      row.className = 'g-color' + (disabled ? ' off' : '');
      row.innerHTML = `<span class="l">${label}</span><input type="color"><input type="text" maxlength="7" spellcheck="false">${disabled ? `<small>${disabled}</small>` : ''}<div class="sw"></div>`;
      const [pick, hex] = row.querySelectorAll('input');
      pick.value = get(); hex.value = get().toUpperCase();
      pick.disabled = hex.disabled = !!disabled;
      pick.oninput = () => { set(pick.value); hex.value = pick.value.toUpperCase(); changed(); };
      hex.oninput = () => { if (/^#[0-9a-f]{6}$/i.test(hex.value)) { set(hex.value.toLowerCase()); pick.value = hex.value.toLowerCase(); changed(); } };
      if (swatches && !disabled) {
        const sw = row.querySelector('.sw')!;
        for (const c of SWATCHES) {
          const b = document.createElement('button');
          b.style.background = c;
          b.title = c;
          b.onclick = () => { set(c); pick.value = c; hex.value = c.toUpperCase(); changed(); };
          sw.appendChild(b);
        }
      }
      p.appendChild(row);
    };
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    const mm = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(0)} mm`;
    const deg = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}°`;
    const base = defaultSetup(spec);

    switch (this.cat) {
      case 'veiculos': {
        h('Catálogo');
        const grid = document.createElement('div');
        grid.className = 'g-cards';
        for (const [id, s] of Object.entries(this.hooks.specs)) {
          const ok = this.hooks.available(id);
          const pf = estimatePerf(s);
          const c = document.createElement('button');
          c.className = 'g-card' + (id === this.specId ? ' on' : '') + (id === this.appliedSpec ? ' active' : '');
          c.disabled = !ok;
          c.innerHTML = `<b>${s.name}</b><span>${s.category}${id === this.appliedSpec ? ' • em uso' : ''}</span>
            <div class="kv"><i>${Math.round(pf.cv)} cv</i><i>${Math.round(pf.nm)} N·m</i><i>${s.mass} kg</i><i>${s.transmission.drive.toUpperCase()}</i></div>
            ${ok ? '' : '<small>Modelo 3D ausente — rode <code>npm run assets</code></small>'}`;
          c.onclick = () => { if (id !== this.specId) void this.select(id, this.setupFor(id)); };
          grid.appendChild(c);
        }
        p.appendChild(grid);
        note('Trocar de veículo aqui só mostra na plataforma. "Aplicar" troca o carro do jogo, sem recarregar a página.');
        break;
      }
      case 'visual': {
        h('Pintura');
        color('Cor (RGB / HEX)', () => d.visual.paint, (v) => (d.visual.paint = v), caps?.paint ? undefined : 'Modelo sem material de pintura separado', true);
        seg<Finish>('Acabamento', (Object.keys(FINISHES) as Finish[]).map((f) => [f, FINISHES[f].label, !caps?.finish]), d.visual.finish, (v) => (d.visual.finish = v));
        h('Detalhes');
        slider('Insulfilm (vidros)', () => d.visual.tint, (v) => (d.visual.tint = v), 0, 0.95, 0.05, pct, base.visual.tint, caps?.tint ? undefined : 'Vidros não são peças separadas neste modelo');
        color('Pinças de freio', () => d.visual.caliper, (v) => (d.visual.caliper = v), caps?.caliper ? undefined : 'Pinças não existem como peça separada neste modelo');
        h('Postura');
        slider('Altura dianteira', () => d.susp.heightF, (v) => (d.susp.heightF = v), -60, 60, 5, mm, 0);
        slider('Altura traseira', () => d.susp.heightR, (v) => (d.susp.heightR = v), -60, 60, 5, mm, 0);
        slider('Cambagem dianteira', () => d.susp.camberF, (v) => (d.susp.camberF = v), -5, 1, 0.1, deg, 0);
        slider('Cambagem traseira', () => d.susp.camberR, (v) => (d.susp.camberR = v), -4, 1, 0.1, deg, 0);
        note('Altura e cambagem também mudam a física (mesmos ajustes da aba Suspensão).');
        break;
      }
      case 'rodas': {
        h('Rodas');
        const wm = caps?.wheelModels ?? ['original'];
        seg('Modelo', Object.entries(WHEEL_MODELS).map(([k, t]) => [k, t, !wm.includes(k)] as [string, string, boolean]), d.visual.wheel, (v) => (d.visual.wheel = v), wm.length > 1 ? undefined : 'Este arquivo 3D tem apenas um modelo de roda');
        color('Cor das rodas', () => d.visual.rim, (v) => (d.visual.rim = v), caps?.rim ? undefined : 'Aro não identificado como peça separada');
        slider('Diâmetro', () => d.visual.wheelScale, (v) => (d.visual.wheelScale = v), 0.92, 1.1, 0.01, (v) => `${v >= 1 ? '+' : ''}${Math.round((v - 1) * 100)}% (${(spec.wheelRadius * 2 * v * 100).toFixed(0)} cm)`, 1, caps?.wheelSize ? undefined : 'Indisponível neste modelo');
        slider('Largura', () => d.visual.wheelWidth, (v) => (d.visual.wheelWidth = v), 0.85, 1.3, 0.01, (v) => `${v >= 1 ? '+' : ''}${Math.round((v - 1) * 100)}%`, 1, caps?.wheelSize ? undefined : 'Indisponível neste modelo');
        note('Diâmetro maior = relação final mais longa e carro mais alto (raio real da roda na física). Pneu mais largo = um pouco mais de aderência.');
        break;
      }
      case 'motor': {
        h('Preparação');
        seg('Stage', STAGES.map((s, i) => [String(i), s.label] as [string, string]), String(d.engine.stage), (v) => (d.engine.stage = Number(v) as 0 | 1 | 2 | 3), 'Stage 1: remapeamento • Stage 2: admissão/escape + turbo mais rápido • Stage 3: turbo maior, mais giro e mais lag');
        const factoryTurbo = !!spec.engine.turbo;
        seg('Turbo', [['on', factoryTurbo ? 'De fábrica' : 'Kit turbo'], ['off', 'Aspirado', factoryTurbo]], d.engine.turbo || factoryTurbo ? 'on' : 'off', (v) => (d.engine.turbo = v === 'on'));
        slider('Pressão do turbo', () => d.engine.boost, (v) => (d.engine.boost = v), 0.6, 1.6, 0.05, (v) => `${Math.round(v * 100)}% da original`, 1, d.engine.turbo || factoryTurbo ? undefined : 'Sem turbo');
        slider('Limite de RPM', () => d.engine.limiter, (v) => (d.engine.limiter = v), spec.engine.limiter - 600, spec.engine.limiter + 900, 50, (v) => `${v.toFixed(0)} rpm${STAGES[d.engine.stage].rev ? ` (+${STAGES[d.engine.stage].rev} do stage)` : ''}`, spec.engine.limiter);
        slider('Resposta do acelerador', () => d.engine.throttle, (v) => (d.engine.throttle = v), 0.5, 1.8, 0.05, (v) => `${v.toFixed(2)}×`, 1);
        const pm = this.perfMod, pb = this.perfBase;
        if (pm && pb) note(`Potência ${Math.round(pb.cv)} → ${Math.round(pm.cv)} cv a ${pm.cvRpm} rpm • Torque ${Math.round(pb.nm)} → ${Math.round(pm.nm)} N·m a ${pm.nmRpm} rpm. A curva completa está no gráfico.`);
        break;
      }
      case 'suspensao': {
        h('Altura');
        slider('Dianteira', () => d.susp.heightF, (v) => (d.susp.heightF = v), -60, 60, 5, mm, 0);
        slider('Traseira', () => d.susp.heightR, (v) => (d.susp.heightR = v), -60, 60, 5, mm, 0);
        h('Molas e amortecedores');
        slider('Mola dianteira', () => d.susp.springF, (v) => (d.susp.springF = v), 0.5, 2, 0.05, pct, 1);
        slider('Mola traseira', () => d.susp.springR, (v) => (d.susp.springR = v), 0.5, 2, 0.05, pct, 1);
        slider('Compressão (bump) diant.', () => d.susp.bumpF, (v) => (d.susp.bumpF = v), 0.5, 2, 0.05, pct, 1);
        slider('Compressão (bump) tras.', () => d.susp.bumpR, (v) => (d.susp.bumpR = v), 0.5, 2, 0.05, pct, 1);
        slider('Retorno (rebound) diant.', () => d.susp.reboundF, (v) => (d.susp.reboundF = v), 0.5, 2, 0.05, pct, 1);
        slider('Retorno (rebound) tras.', () => d.susp.reboundR, (v) => (d.susp.reboundR = v), 0.5, 2, 0.05, pct, 1);
        h('Barras estabilizadoras');
        slider('Dianteira', () => d.susp.arbF, (v) => (d.susp.arbF = v), 0, 2.2, 0.05, pct, 1);
        slider('Traseira', () => d.susp.arbR, (v) => (d.susp.arbR = v), 0, 2.2, 0.05, pct, 1);
        h('Alinhamento');
        slider('Cambagem dianteira', () => d.susp.camberF, (v) => (d.susp.camberF = v), -5, 1, 0.1, deg, 0);
        slider('Cambagem traseira', () => d.susp.camberR, (v) => (d.susp.camberR = v), -4, 1, 0.1, deg, 0);
        slider('Convergência dianteira', () => d.susp.toeF, (v) => (d.susp.toeF = v), -0.6, 0.6, 0.05, deg, 0);
        slider('Convergência traseira', () => d.susp.toeR, (v) => (d.susp.toeR = v), -0.6, 0.6, 0.05, deg, 0);
        note('Barra traseira mais dura = mais sobre-esterço; dianteira mais dura = mais sub-esterço. Cambagem negativa até ~3° ganha aderência em curva; além disso, perde.');
        break;
      }
      case 'transmissao': {
        h('Presets de dirigibilidade');
        seg('Preset', PRESETS.map((n) => [n, n] as [string, string]), d.preset, (v) => { this.draft = presetSetup(spec, v, d.visual); }, 'Original • Street • Sport • Race • Drift — ajusta motor, suspensão, câmbio, assistências e pneus', true);
        h('Tração e diferencial');
        const dr = drivesFor(spec);
        seg<DriveType>('Tração', (['fwd', 'rwd', 'awd'] as DriveType[]).map((x) => [x, DRIVE_LABEL[x], !dr.includes(x)]), d.trans.drive, (v) => (d.trans.drive = v), dr.length > 1 ? 'Integral pode virar traseira (embreagem central desacoplada)' : 'Conversão de tração não é possível neste veículo');
        if (d.trans.drive === 'awd') slider('Distribuição dianteira (AWD)', () => d.trans.frontSplit, (v) => (d.trans.frontSplit = v), 0.2, 0.6, 0.01, pct, base.trans.frontSplit);
        slider('Autoblocante (LSD)', () => d.trans.lsd, (v) => (d.trans.lsd = v), 0, 1, 0.05, (v) => (v < 0.02 ? 'Aberto' : pct(v)), 0);
        h('Relações');
        d.trans.gears.forEach((_, i) => slider(`${i + 1}ª marcha`, () => d.trans.gears[i], (v) => (d.trans.gears[i] = v), 0.45, 6.5, 0.01, (v) => v.toFixed(2), base.trans.gears[i]));
        slider('Diferencial (final)', () => d.trans.final, (v) => (d.trans.final = v), 2.2, 5.5, 0.01, (v) => v.toFixed(2), base.trans.final);
        h('Assistências e freios');
        slider('Controle de tração (TCS)', () => d.trans.tcs, (v) => (d.trans.tcs = v), 0, 1, 0.05, (v) => (v < 0.02 ? 'Desligado' : pct(v)), base.trans.tcs);
        slider('Controle de estabilidade (ESC)', () => d.trans.esc, (v) => (d.trans.esc = v), 0, 1, 0.05, (v) => (v < 0.02 ? 'Desligado' : pct(v)), base.trans.esc);
        slider('Sensibilidade da direção', () => d.trans.steer, (v) => (d.trans.steer = v), 0.6, 1.5, 0.05, (v) => `${v.toFixed(2)}×`, 1);
        slider('Força de frenagem', () => d.trans.brake, (v) => (d.trans.brake = v), 0.7, 1.35, 0.05, pct, 1);
        slider('Distribuição de freio', () => d.trans.brakeBias, (v) => (d.trans.brakeBias = v), 0.5, 0.75, 0.01, (v) => `${Math.round(v * 100)}% diant. / ${Math.round((1 - v) * 100)}% tras.`, base.trans.brakeBias);
        note('As marchas ficam sempre em ordem decrescente. Relações mais curtas = mais retomada, menos velocidade final.');
        break;
      }
      case 'pneus': {
        h('Composto');
        const grid = document.createElement('div');
        grid.className = 'g-cards';
        for (const [k, t] of Object.entries(TIRES) as [TireType, (typeof TIRES)[TireType]][]) {
          const c = document.createElement('button');
          c.className = 'g-card' + (d.tires.type === k ? ' on' : '');
          c.innerHTML = `<b>${t.label}</b><span>${t.note}</span><div class="kv"><i>long. ${Math.round(t.kx * 100)}%</i><i>lat. ${Math.round(t.ky * 100)}%</i><i>desliz. ${Math.round(t.slide * 100)}%</i></div>`;
          c.onclick = () => { d.tires.type = k; changed(); this.renderPanel(); };
          grid.appendChild(c);
        }
        p.appendChild(grid);
        note('O pneu muda a aderência longitudinal (arrancada/frenagem) e lateral (curva) na física; marcas, fumaça, chiado e patinada reagem a isso automaticamente.');
        break;
      }
      case 'setups': {
        h('Presets');
        seg('Aplicar preset', PRESETS.map((n) => [n, n] as [string, string]), d.preset, (v) => { this.draft = presetSetup(spec, v, d.visual); }, 'O visual atual é mantido.', true);
        h('Salvar este setup');
        const row = document.createElement('div');
        row.className = 'g-save';
        row.innerHTML = '<input type="text" maxlength="32" placeholder="Nome do setup (ex.: Serra seca)"><button>Salvar</button>';
        const [inp, btn] = [row.querySelector('input')!, row.querySelector('button')!];
        btn.onclick = () => { const n = this.store.saveAs(this.specId, inp.value || d.preset, this.draft); this.hooks.toast(`Setup "${n}" salvo`, 1600); this.renderPanel(); };
        p.appendChild(row);
        h(`Salvos para ${spec.name}`);
        const list = this.store.list(this.specId);
        if (!list.length) note('Nenhum setup salvo ainda.');
        for (const s of list) {
          const r = document.createElement('div');
          r.className = 'g-saved';
          r.innerHTML = `<span><b>${escapeHtml(s.name)}</b><small>${new Date(s.at).toLocaleString('pt-BR')} • ${STAGES[s.setup.engine.stage].label} • ${TIRES[s.setup.tires.type].label}</small></span><button data-l>Carregar</button><button data-x title="Excluir">✕</button>`;
          r.querySelector<HTMLButtonElement>('[data-l]')!.onclick = () => { this.draft = sanitize(spec, s.setup); this.refresh(true); this.renderPanel(); this.hooks.toast(`Setup "${s.name}" carregado (clique em Aplicar)`, 1800); };
          r.querySelector<HTMLButtonElement>('[data-x]')!.onclick = () => { this.store.remove(this.specId, s.name); this.renderPanel(); };
          p.appendChild(r);
        }
        note('Gravado localmente neste navegador, por veículo.');
        break;
      }
    }
  }

  private renderStats() {
    const b = this.perfBase, m = this.perfMod;
    if (!b || !m) return;
    const row = (label: string, ov: number, mv: number, fmt: (v: number) => string, better: 1 | -1, max: number) => {
      const diff = mv - ov;
      const cls = Math.abs(diff) < Math.abs(ov) * 0.005 ? '' : (diff * better > 0 ? 'up' : 'down');
      return `<div class="g-stat ${cls}"><span class="l">${label}</span><b>${fmt(mv)}</b><small>${cls ? `orig. ${fmt(ov)}` : 'original'}</small>
        <div class="bar"><i class="o" style="width:${Math.min(100, (ov / max) * 100)}%"></i><i class="m" style="width:${Math.min(100, (mv / max) * 100)}%"></i></div></div>`;
    };
    this.stats.innerHTML = [
      row('Potência', b.cv, m.cv, (v) => `${Math.round(v)} cv`, 1, 900),
      row('Torque', b.nm, m.nm, (v) => `${Math.round(v)} N·m`, 1, 1200),
      row('Peso', b.mass, m.mass, (v) => `${Math.round(v)} kg`, -1, 2600),
      row('Vel. máxima*', b.vmax, m.vmax, (v) => `${Math.round(v)} km/h`, 1, 360),
      row('0–100 km/h*', b.t100, m.t100, (v) => (v > 60 ? '—' : `${v.toFixed(1)} s`), -1, 14),
      `<div class="g-stat"><span class="l">Tração</span><b>${m.drive.toUpperCase()}</b><small>${b.drive === m.drive ? 'original' : `orig. ${b.drive.toUpperCase()}`}</small></div>`,
      '<p class="g-est">* estimado por simulação da curva, marchas, arrasto e aderência — valores do jogo podem variar</p>',
    ].join('');
  }

  private drawChart() {
    const spec = this.hooks.specs[this.specId];
    const tuned = applySetup(spec, this.draft).spec;
    const c = this.chart, g = c.getContext('2d')!;
    const W = c.width, H = c.height, L = 40, R = 46, T = 12, B = 26;
    g.clearRect(0, 0, W, H);
    const maxRpm = Math.max(spec.engine.limiter, tuned.engine.limiter) + 200;
    let maxT = 0, maxP = 0;
    const curve = (s: VehicleSpec) => {
      const pts: [number, number, number][] = [];
      for (let r = 1000; r <= s.engine.limiter; r += 100) {
        const t = torqueAt(s, r), pw = (t * r * Math.PI) / 30 / 735.5;
        pts.push([r, t, pw]);
        maxT = Math.max(maxT, t); maxP = Math.max(maxP, pw);
      }
      return pts;
    };
    const a = curve(spec), b = curve(tuned);
    maxT *= 1.1; maxP *= 1.1;
    const X = (r: number) => L + ((r - 1000) / (maxRpm - 1000)) * (W - L - R);
    g.strokeStyle = 'rgba(111,180,255,0.12)'; g.lineWidth = 1;
    g.font = '11px system-ui'; g.fillStyle = '#7f93ad';
    for (let r = 2000; r < maxRpm; r += 1000) { g.beginPath(); g.moveTo(X(r), T); g.lineTo(X(r), H - B); g.stroke(); g.fillText(`${r / 1000}k`, X(r) - 7, H - 8); }
    g.fillText('rpm', W - R + 8, H - 8);
    for (let i = 0; i <= 4; i++) {
      const y = T + ((H - T - B) * i) / 4;
      g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
      g.fillText(`${Math.round(maxP * (1 - i / 4))}`, 4, y + 4);
      g.fillText(`${Math.round(maxT * (1 - i / 4))}`, W - R + 6, y + 4);
    }
    const line = (pts: [number, number, number][], k: 1 | 2, color: string, dash: number[]) => {
      g.beginPath();
      g.setLineDash(dash);
      pts.forEach(([r, t, pw], i) => {
        const v = k === 1 ? t / maxT : pw / maxP;
        const y = T + (H - T - B) * (1 - v);
        if (i) g.lineTo(X(r), y); else g.moveTo(X(r), y);
      });
      g.strokeStyle = color; g.lineWidth = k === 2 ? 2.4 : 1.6; g.stroke();
      g.setLineDash([]);
    };
    line(a, 2, 'rgba(160,172,190,0.55)', [5, 4]);
    line(a, 1, 'rgba(160,172,190,0.4)', [2, 4]);
    line(b, 2, '#ff7a2f', []);
    line(b, 1, '#3f9bff', []);
  }
}

function assignInto(dst: VehicleSetup, src: VehicleSetup) {
  dst.preset = src.preset;
  Object.assign(dst.visual, src.visual);
  Object.assign(dst.engine, src.engine);
  Object.assign(dst.susp, src.susp);
  Object.assign(dst.trans, { ...src.trans, gears: dst.trans.gears });
  dst.trans.gears.splice(0, dst.trans.gears.length, ...src.trans.gears);
  Object.assign(dst.tires, src.tires);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
