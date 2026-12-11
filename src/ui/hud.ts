import { Minimap } from './minimap';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};

export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export interface HudState {
  kmh: number; rpm: number; redline: number; limiter: boolean; gear: number; shifting: boolean; gearLabel: string; mode: string; abs: number; boost: number; turbo: boolean;
  money: number; street: string; district: string; esc: number; tcs: number; handbrake: boolean; lights: boolean; flipped: boolean;
}

const MAX_KMH = 240;
const A0 = -135, A1 = 135; // graus, sentido horário a partir das 12h
const ang = (kmh: number) => A0 + (Math.min(Math.max(kmh, 0), MAX_KMH) / MAX_KMH) * (A1 - A0);
const pt = (r: number, a: number) => [150 + r * Math.sin((a * Math.PI) / 180), 150 - r * Math.cos((a * Math.PI) / 180)];
function arc(r: number, a0: number, a1: number) {
  const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const ICON_WALLET = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 9h13a2 2 0 0 1 2 2v1"/><path d="M16 12.5h5v3h-5a1.5 1.5 0 0 1 0-3z"/><path d="M6 6l9-3 1 3"/></svg>`;
const ICON_WHEEL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M3.5 10.5c3-1.4 14-1.4 17 0M12 14.2V21M9.9 13 5 18.5M14.1 13l4.9 5.5"/></svg>`;
const ICON_PIN = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>`;

/** HUD premium: cards de saldo/modo, minimapa neon, placa de localização e velocímetro automotivo. */
export class Hud {
  root: HTMLElement;
  minimap: Minimap;
  private speed: HTMLElement;
  private gear: HTMLElement;
  private gearSub: HTMLElement;
  private speedArc: SVGPathElement;
  private needle: SVGLineElement;
  private rpmArc: SVGPathElement;
  private redZone: SVGPathElement;
  private money: HTMLElement;
  private street: HTMLElement;
  private district: HTMLElement;
  private flags: HTMLElement;
  private modeTag: HTMLElement;
  private toastBox: HTMLElement;
  private hint: HTMLElement;
  private flip: HTMLElement;
  private last = { money: NaN, street: '', district: '', flags: '', gear: '' };
  telemetry: HTMLElement;

  private blink!: HTMLElement;
  setBlinkers(l: boolean, r: boolean) {
    this.blink.children[0].classList.toggle('on', l);
    this.blink.children[1].classList.toggle('on', r);
  }

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud');
    parent.appendChild(this.root);

    const top = el('div', 'hud-card');
    top.innerHTML = `
      <div class="cell"><i class="ico">${ICON_WALLET}</i><div><span class="lbl">SALDO VIRTUAL</span><b class="money"></b></div></div>
      <div class="sep"></div>
      <div class="cell"><i class="ico">${ICON_WHEEL}</i><div><span class="lbl">MODO</span><b class="mode">DIREÇÃO LIVRE</b><small>Explore a cidade e trabalhe na Fase 2.</small></div></div>`;
    this.root.appendChild(top);
    this.money = top.querySelector('.money')!;

    const loc = el('div', 'loc-plate', `<i class="pin">${ICON_PIN}</i><div><b class="street"></b><small class="district"></small></div>`);
    this.root.appendChild(loc);
    this.street = loc.querySelector('.street')!;
    this.district = loc.querySelector('.district')!;

    // velocímetro
    let ticks = '';
    for (let k = 0; k <= MAX_KMH; k += 10) {
      const major = k % 20 === 0;
      const [x0, y0] = pt(major ? 106 : 110, ang(k));
      const [x1, y1] = pt(118, ang(k));
      ticks += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="${major ? 'tk major' : 'tk'}${k >= 200 ? ' hot' : ''}"/>`;
      if (major) {
        const [tx, ty] = pt(89, ang(k));
        ticks += `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" class="num${k >= 200 ? ' hot' : ''}">${k}</text>`;
      }
    }
    const cluster = el('div', 'cluster');
    cluster.innerHTML = `
      <svg viewBox="0 0 300 300" class="gauge">
        <defs>
          <radialGradient id="gface" cx="50%" cy="45%" r="60%"><stop offset="0%" stop-color="#101a2c"/><stop offset="70%" stop-color="#070b14"/><stop offset="100%" stop-color="#03050a"/></radialGradient>
          <linearGradient id="gspeed" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stop-color="#1e6bff"/><stop offset="100%" stop-color="#5fc3ff"/></linearGradient>
          <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        </defs>
        <circle cx="150" cy="150" r="140" class="bezel"/>
        <circle cx="150" cy="150" r="132" fill="url(#gface)"/>
        <path d="${arc(126, A0, A1)}" class="track"/>
        <path d="${arc(126, ang(200), A1)}" class="redzone"/>
        <path d="${arc(126, A0, A0 + 0.5)}" class="speedarc" filter="url(#glow)"/>
        ${ticks}
        <path d="${arc(72, A0, A1)}" class="rpmtrack"/>
        <path d="${arc(72, A0, A0 + 0.5)}" class="rpmarc"/>
        <line x1="150" y1="150" x2="150" y2="40" class="needle" filter="url(#glow)"/>
        <circle cx="150" cy="150" r="58" class="hub"/>
      </svg>
      <div class="readout"><div class="speed">0</div><div class="unit">km/h</div></div>
      <div class="modetag">SPORT</div>
      <div class="gearbox"><b class="gear">D</b><small class="gsub">1</small></div>
      <div class="flags"></div>`;
    this.root.appendChild(cluster);
    this.speed = cluster.querySelector('.speed')!;
    this.gear = cluster.querySelector('.gear')!;
    this.gearSub = cluster.querySelector('.gsub')!;
    this.speedArc = cluster.querySelector('.speedarc')!;
    this.needle = cluster.querySelector('.needle')!;
    this.rpmArc = cluster.querySelector('.rpmarc')!;
    this.redZone = cluster.querySelector('.redzone')!;
    this.flags = cluster.querySelector('.flags')!;
    this.modeTag = cluster.querySelector('.modetag')!;

    const mm = el('div', 'minimap-wrap');
    this.root.appendChild(mm);
    this.minimap = new Minimap(mm);

    this.toastBox = el('div', 'toasts');
    this.root.appendChild(this.toastBox);
    this.hint = el('div', 'hint', `<b>W</b> acelerar · <b>S</b> frear/ré · <b>A D</b> direção · <b>Espaço</b> freio de mão · <b>C</b> câmera · <b>L</b> faróis · <b>Q E</b> setas · <b>H</b> buzina · <b>M</b> mapa · <b>B</b> garagem · <b>R</b> reposicionar · <b>Esc</b> pausa · <b>F3</b> telemetria`);
    this.root.appendChild(this.hint);
    setTimeout(() => this.hint.classList.add('fade'), 14000);
    this.flip = el('div', 'flip', 'Veículo capotado — pressione <b>R</b> para reposicionar');
    this.root.appendChild(this.flip);
    this.telemetry = el('pre', 'telemetry');
    this.root.appendChild(this.telemetry);
    this.blink = el('div', 'blinkers', '<i class="l">◀</i><i class="r">▶</i>');
    this.root.appendChild(this.blink);
  }

  update(s: HudState) {
    const kmh = Math.abs(s.kmh);
    this.speed.textContent = String(Math.round(kmh));
    const a = ang(kmh);
    this.speedArc.setAttribute('d', arc(126, A0, Math.max(A0 + 0.5, a)));
    const [nx, ny] = pt(118, a);
    const [bx, by] = pt(62, a);
    this.needle.setAttribute('x1', bx.toFixed(1)); this.needle.setAttribute('y1', by.toFixed(1));
    this.needle.setAttribute('x2', nx.toFixed(1)); this.needle.setAttribute('y2', ny.toFixed(1));
    const t = Math.min(1, s.rpm / (s.redline * 1.06));
    this.rpmArc.setAttribute('d', arc(72, A0, A0 + Math.max(0.5, t * (A1 - A0))));
    this.rpmArc.classList.toggle('hot', s.rpm > s.redline * 0.92);
    this.redZone.classList.toggle('flash', s.limiter);
    const g = s.gearLabel[0];
    const sub = s.shifting ? '·' : s.gearLabel.slice(1);
    if (g + sub !== this.last.gear) {
      this.gear.textContent = g;
      this.gearSub.textContent = sub;
      this.gear.parentElement!.classList.toggle('rev', s.gear === -1);
      this.last.gear = g + sub;
    }
    if (s.mode !== this.modeTag.textContent) this.modeTag.textContent = s.mode;
    if (s.money !== this.last.money) { this.money.textContent = brl(s.money); this.last.money = s.money; }
    if (s.street !== this.last.street) { this.street.textContent = s.street; this.last.street = s.street; }
    if (s.district !== this.last.district) { this.district.textContent = s.district; this.last.district = s.district; }
    const f = `${s.abs > 0 ? '<i class="on abs">ABS</i>' : ''}${s.turbo && s.boost > 0.15 ? `<i class="on boost">TURBO ${Math.round(s.boost * 100)}%</i>` : ''}${s.esc > 0.05 ? '<i class="on">ESC</i>' : ''}${s.tcs > 0.05 ? '<i class="on">TCS</i>' : ''}${s.handbrake ? '<i class="on warn">(P)</i>' : ''}${s.lights ? '<i class="on">FARÓIS</i>' : ''}`;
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

export { el };
