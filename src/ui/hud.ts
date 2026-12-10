import { Minimap } from './minimap';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};

export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export interface HudState {
  kmh: number; rpm: number; redline: number; limiter: boolean; gear: number; shifting: boolean;
  money: number; street: string; surface: string; esc: number; tcs: number; handbrake: boolean; lights: boolean; flipped: boolean;
}

/** HUD do jogo: velocímetro, conta-giros, marcha, dinheiro virtual, minimapa, missão e notificações. */
export class Hud {
  root: HTMLElement;
  minimap: Minimap;
  private speed: HTMLElement;
  private gear: HTMLElement;
  private rpmArc: SVGPathElement;
  private rpmRed: SVGPathElement;
  private money: HTMLElement;
  private street: HTMLElement;
  private surface: HTMLElement;
  private flags: HTMLElement;
  private toastBox: HTMLElement;
  private hint: HTMLElement;
  private flip: HTMLElement;
  private last = { money: NaN, street: '', surface: '', flags: '' };
  telemetry: HTMLElement;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud');
    parent.appendChild(this.root);
    const top = el('div', 'hud-top');
    top.innerHTML = `
      <div class="panel money"><span class="lbl">SALDO VIRTUAL</span><b></b></div>
      <div class="panel mission"><span class="lbl">MODO</span><b>DIREÇÃO LIVRE</b><small>Explore a cidade • trabalhos na Fase 2</small></div>`;
    this.root.appendChild(top);
    this.money = top.querySelector('.money b')!;
    const loc = el('div', 'panel location', `<b class="street"></b><small class="surface"></small>`);
    this.root.appendChild(loc);
    this.street = loc.querySelector('.street')!;
    this.surface = loc.querySelector('.surface')!;

    const cluster = el('div', 'cluster');
    cluster.innerHTML = `
      <svg viewBox="0 0 220 220" class="gauge">
        <path class="track" d="${arc(110, 110, 92, 140, 400)}"/>
        <path class="red" d="${arc(110, 110, 92, 352, 400)}"/>
        <path class="rpm" d="${arc(110, 110, 92, 140, 141)}"/>
      </svg>
      <div class="readout"><div class="speed">0</div><div class="unit">km/h</div></div>
      <div class="gear">1</div>
      <div class="flags"></div>`;
    this.root.appendChild(cluster);
    this.speed = cluster.querySelector('.speed')!;
    this.gear = cluster.querySelector('.gear')!;
    this.rpmArc = cluster.querySelector('.rpm')!;
    this.rpmRed = cluster.querySelector('.red')!;
    this.flags = cluster.querySelector('.flags')!;

    const mm = el('div', 'minimap-wrap');
    this.root.appendChild(mm);
    this.minimap = new Minimap(mm);

    this.toastBox = el('div', 'toasts');
    this.root.appendChild(this.toastBox);
    this.hint = el('div', 'hint panel', `<b>W</b> acelerar · <b>S</b> frear/ré · <b>A D</b> direção · <b>Espaço</b> freio de mão · <b>C</b> câmera · <b>L</b> faróis · <b>H</b> buzina · <b>M</b> mapa · <b>R</b> reposicionar · <b>Esc</b> pausa · <b>F3</b> telemetria`);
    this.root.appendChild(this.hint);
    setTimeout(() => this.hint.classList.add('fade'), 14000);
    this.flip = el('div', 'flip panel', 'Veículo capotado — pressione <b>R</b> para reposicionar');
    this.root.appendChild(this.flip);
    this.telemetry = el('pre', 'telemetry panel');
    this.root.appendChild(this.telemetry);
  }

  update(s: HudState) {
    this.speed.textContent = String(Math.round(Math.abs(s.kmh)));
    this.gear.textContent = s.gear === -1 ? 'R' : s.shifting ? '–' : String(s.gear);
    this.gear.classList.toggle('rev', s.gear === -1);
    const t = Math.min(1, s.rpm / (s.redline * 1.04));
    this.rpmArc.setAttribute('d', arc(110, 110, 92, 140, 140 + Math.max(1, t * 260)));
    this.rpmArc.classList.toggle('hot', s.rpm > s.redline * 0.92);
    this.rpmRed.classList.toggle('flash', s.limiter);
    if (s.money !== this.last.money) { this.money.textContent = brl(s.money); this.last.money = s.money; }
    if (s.street !== this.last.street) { this.street.textContent = s.street; this.last.street = s.street; }
    if (s.surface !== this.last.surface) { this.surface.textContent = s.surface; this.last.surface = s.surface; }
    const f = `${s.esc > 0.05 ? '<i class="on">ESC</i>' : '<i>ESC</i>'}${s.tcs > 0.05 ? '<i class="on">TCS</i>' : '<i>TCS</i>'}${s.handbrake ? '<i class="on warn">(P)</i>' : ''}${s.lights ? '<i class="on">FARÓIS</i>' : ''}`;
    if (f !== this.last.flags) { this.flags.innerHTML = f; this.last.flags = f; }
    this.flip.classList.toggle('show', s.flipped);
  }

  toast(text: string, ms = 2600) {
    const t = el('div', 'toast', text);
    this.toastBox.appendChild(t);
    requestAnimationFrame(() => t.classList.add('in'));
    setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 400); }, ms);
  }
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const p = (a: number) => [cx + r * Math.cos(((a - 90) * Math.PI) / 180), cy + r * Math.sin(((a - 90) * Math.PI) / 180)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export { el };
