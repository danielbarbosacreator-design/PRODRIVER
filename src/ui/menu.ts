import { QUALITY, DEFAULT_TUNING, DRIVE_MODES, type DriveMode, type DrivingTuning, type GameSettings, type QualityLevel } from '../core/config';
import { el } from './hud';

export interface MenuHooks {
  resume(): void;
  reposition(): void;
  gotoTrack(): void;
  settingsChanged(s: GameSettings, needsReload: boolean): void;
  exportSave(): string;
  importSave(text: string): Promise<void>;
  resetSave(): Promise<void>;
  storageInfo(): string;
  credits(): string;
}

const TUNING_UI: [keyof DrivingTuning, string, number, number, number][] = [
  ['steerSensitivity', 'Sensibilidade da direção', 0.6, 1.4, 0.02],
  ['throttleResponse', 'Resposta do acelerador', 0.4, 2, 0.05],
  ['brakeResponse', 'Resposta dos freios', 0.4, 2, 0.05],
  ['engineVolume', 'Volume do motor', 0, 1.5, 0.05],
  ['steerInitial', 'Resposta inicial da direção', 0, 0.3, 0.01],
  ['steerRiseLow', 'Velocidade de esterço (baixa vel.)', 0.5, 6, 0.1],
  ['steerRiseHigh', 'Velocidade de esterço (alta vel.)', 0.3, 4, 0.1],
  ['steerReturn', 'Retorno ao centro', 0.5, 8, 0.1],
  ['maxLockDeg', 'Esterço máximo (°)', 20, 45, 1],
  ['highSpeedLockDeg', 'Esterço em alta velocidade (°)', 2, 15, 0.5],
  ['steerAssist', 'Assistência de direção', 0, 1, 0.05],
  ['countersteer', 'Ajuda de contra-esterço', 0, 1, 0.05],
  ['esc', 'Controle de estabilidade (ESC)', 0, 1, 0.05],
  ['tcs', 'Controle de tração (TCS)', 0, 1, 0.05],
  ['gripMul', 'Aderência dos pneus (×)', 0.6, 1.5, 0.02],
  ['springMul', 'Rigidez das molas (×)', 0.5, 2, 0.05],
  ['damperMul', 'Amortecedores (×)', 0.5, 2, 0.05],
];

/** Pausa: continuar, gráficos, calibração da condução, save local e créditos. */
export class Menu {
  root: HTMLElement;
  open = false;
  private body: HTMLElement;

  constructor(parent: HTMLElement, private settings: GameSettings, private hooks: MenuHooks) {
    this.root = el('div', 'menu');
    this.root.innerHTML = `<div class="menu-card"><div class="menu-head"><h1>PRO DRIVE</h1><span>PAUSA</span></div>
      <nav>${['Jogo', 'Gráficos', 'Condução', 'Progresso', 'Controles', 'Créditos'].map((t, i) => `<button data-tab="${i}">${t}</button>`).join('')}</nav>
      <div class="menu-body"></div></div>`;
    parent.appendChild(this.root);
    this.body = this.root.querySelector('.menu-body')!;
    this.root.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => this.tab(Number((b as HTMLElement).dataset.tab))));
  }

  toggle(force?: boolean) {
    this.open = force ?? !this.open;
    this.root.classList.toggle('show', this.open);
    if (this.open) this.tab(0);
  }

  private tab(i: number) {
    this.root.querySelectorAll('nav button').forEach((b, k) => b.classList.toggle('active', k === i));
    const b = this.body;
    b.innerHTML = '';
    const s = this.settings;
    if (i === 0) {
      b.append(btn('Continuar', () => this.hooks.resume(), 'primary'), btn('Reposicionar veículo na via', () => { this.hooks.reposition(); this.hooks.resume(); }), btn('Ir para a pista de testes', () => { this.hooks.gotoTrack(); this.hooks.resume(); }));
      b.append(el('p', 'note', `Progresso salvo <b>localmente neste navegador</b> (${this.hooks.storageInfo()}). Não há sincronização online. Não use este armazenamento como base para competições públicas.`));
    } else if (i === 1) {
      const row = el('div', 'presets');
      (Object.keys(QUALITY) as QualityLevel[]).forEach((q) => row.append(btn(QUALITY[q].label, () => { s.quality = q; this.hooks.settingsChanged(s, true); this.tab(1); }, s.quality === q ? 'primary' : '')));
      b.append(el('h3', '', 'Qualidade gráfica'), row, el('p', 'note', 'Trocar a qualidade recarrega o jogo (o progresso é mantido).'));
      b.append(toggle('Resolução dinâmica', s.dynamicResolution, (v) => { s.dynamicResolution = v; this.hooks.settingsChanged(s, false); }));
      b.append(slider('Efeitos de movimento da câmera', s.cameraMotion, 0, 1, 0.05, (v) => { s.cameraMotion = v; this.hooks.settingsChanged(s, false); }));
      b.append(slider('Volume', s.masterVolume, 0, 1, 0.05, (v) => { s.masterVolume = v; this.hooks.settingsChanged(s, false); }));
    } else if (i === 2) {
      const modes = el('div', 'modes');
      (Object.keys(DRIVE_MODES) as DriveMode[]).forEach((m) => modes.append(btn(DRIVE_MODES[m].label, () => { s.driveMode = m; this.hooks.settingsChanged(s, false); this.tab(2); }, s.driveMode === m ? 'primary' : '')));
      b.append(el('h3', '', 'Modo de condução (tecla G)'), modes,
        el('p', 'note', 'COMFORT: acelerador suave, trocas antecipadas, mais estabilidade. SPORT: resposta rápida, marchas esticadas. RACE: resposta agressiva, trocas no alto, menos eletrônica.'));
      b.append(el('h3', '', 'Câmbio (Command ou T alterna automático/manual)'), toggle('Câmbio manual (Shift sobe, Control reduz)', s.manualGearbox, (v) => { s.manualGearbox = v; this.hooks.settingsChanged(s, false); }));
      b.append(toggle('ABS', s.tuning.abs > 0.5, (v) => { s.tuning.abs = v ? 1 : 0; this.hooks.settingsChanged(s, false); }));
      b.append(el('h3', '', 'Ajustes finos'));
      for (const [k, label, min, max, step] of TUNING_UI) {
        b.append(slider(label, s.tuning[k], min, max, step, (v) => { s.tuning[k] = v; this.hooks.settingsChanged(s, false); }));
      }
      b.append(btn('Restaurar padrão', () => { Object.assign(s.tuning, DEFAULT_TUNING); this.hooks.settingsChanged(s, false); this.tab(2); }));
    } else if (i === 3) {
      b.append(el('p', 'note', 'Exportar/importar um arquivo de save (JSON). Um backup local automático é mantido a cada salvamento.'));
      b.append(btn('Exportar save', () => {
        const blob = new Blob([this.hooks.exportSave()], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `pro-drive-save-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }));
      const file = document.createElement('input');
      file.type = 'file'; file.accept = 'application/json';
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        try { await this.hooks.importSave(await f.text()); msg.textContent = 'Save importado.'; } catch (e) { msg.textContent = `Falha ao importar: ${(e as Error).message}`; }
      };
      b.append(btn('Importar save…', () => file.click()));
      const confirmBox = el('div', 'confirm');
      b.append(btn('Reiniciar progresso', () => {
        confirmBox.innerHTML = '';
        confirmBox.append(el('span', '', 'Apagar todo o progresso local? Esta ação não pode ser desfeita (exporte antes, se quiser).'),
          btn('Sim, reiniciar', async () => { await this.hooks.resetSave(); msg.textContent = 'Progresso reiniciado.'; confirmBox.innerHTML = ''; }, 'danger'),
          btn('Cancelar', () => (confirmBox.innerHTML = '')));
      }, 'danger'), confirmBox);
      const msg = el('p', 'note');
      b.append(msg);
    } else if (i === 4) {
      b.append(el('div', 'keys', [['W / ↑', 'Acelerar'], ['S / ↓', 'Frear e marcha a ré'], ['A D / ← →', 'Direção progressiva'], ['Espaço', 'Freio de mão'], ['C', 'Alternar câmera'], ['L', 'Faróis'], ['H', 'Buzina'], ['M', 'Mapa'], ['Q / E', 'Seta esquerda / direita'], ['Shift / Control', 'Subir / reduzir marcha'], ['Command / T', 'Câmbio automático ↔ manual'], ['G', 'Modo Comfort / Sport / Race'], ['B', 'Garagem (veículos, visual e preparação)'], ['P', 'Celular (em breve)'], ['R', 'Reposicionar'], ['Esc', 'Pausa'], ['F3', 'Telemetria']].map(([k, v]) => `<kbd>${k}</kbd><span>${v}</span>`).join('')));
      b.append(el('p', 'note', 'Gamepad: analógico esquerdo (direção), RT/LT (acelerador/freio), A (freio de mão). Volante: arquitetura preparada, não implementado.'));
    } else {
      b.append(el('div', 'credits', this.hooks.credits()));
    }
  }
}

function btn(text: string, fn: () => void, cls = '') {
  const b = el('button', cls, text);
  b.addEventListener('click', fn);
  return b;
}

function slider(label: string, value: number, min: number, max: number, step: number, fn: (v: number) => void) {
  const w = el('label', 'slider');
  const v = el('em', '', value.toFixed(2));
  const i = document.createElement('input');
  i.type = 'range'; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(value);
  i.oninput = () => { v.textContent = Number(i.value).toFixed(2); fn(Number(i.value)); };
  w.append(el('span', '', label), i, v);
  return w;
}

function toggle(label: string, value: boolean, fn: (v: boolean) => void) {
  const w = el('label', 'toggle');
  const i = document.createElement('input');
  i.type = 'checkbox'; i.checked = value;
  i.onchange = () => fn(i.checked);
  w.append(i, el('span', '', label));
  return w;
}
