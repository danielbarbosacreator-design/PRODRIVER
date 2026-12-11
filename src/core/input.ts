/**
 * Entrada: teclado (prioridade) + gamepad básico. Fornece comandos brutos;
 * a progressividade da direção é aplicada no controlador do veículo (depende da velocidade).
 */
export type Action = 'camera' | 'horn' | 'map' | 'phone' | 'lights' | 'reset' | 'pause' | 'interact' | 'telemetry' | 'shiftUp' | 'shiftDown' | 'gearbox' | 'driveMode' | 'blinkLeft' | 'blinkRight' | 'garage';

const KEYMAP: Record<string, Action> = {
  KeyC: 'camera', KeyH: 'horn', KeyM: 'map', KeyP: 'phone', KeyL: 'lights', KeyR: 'reset', Escape: 'pause', KeyQ: 'blinkLeft', KeyE: 'blinkRight', KeyB: 'garage', F3: 'telemetry',
  ShiftLeft: 'shiftUp', ShiftRight: 'shiftUp', ControlLeft: 'shiftDown', ControlRight: 'shiftDown', MetaLeft: 'gearbox', MetaRight: 'gearbox', KeyT: 'gearbox', KeyG: 'driveMode', Fn: 'shiftDown',
};

export interface DriveCommand {
  throttle: number; // 0..1
  brake: number; // 0..1
  steerTarget: number; // -1 (direita) .. 1 (esquerda)
  steerAnalog: boolean; // true quando vem de eixo analógico (sem rampa)
  handbrake: boolean;
  horn: boolean;
}

export class Input {
  private keys = new Set<string>();
  private listeners = new Map<Action, Set<() => void>>();
  enabled = true;

  constructor() {
    window.addEventListener('keydown', (e) => {
      // digitando num campo (garagem/menu): não vira comando do jogo
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox')) && e.code !== 'Escape') return;
      if (e.code === 'F3' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) {
        // Fn quase nunca chega ao navegador no macOS; se chegar (e.key === 'Fn'), reduz marcha
        const a = KEYMAP[e.code] ?? (e.key === 'Fn' ? KEYMAP.Fn : undefined);
        if (a && (this.enabled || a === 'pause' || a === 'garage')) this.listeners.get(a)?.forEach((f) => f());
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      // macOS: com Command pressionado, o navegador não recebe o keyup das outras teclas → evita tecla "presa"
      if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.keys.clear();
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  on(action: Action, fn: () => void) {
    if (!this.listeners.has(action)) this.listeners.set(action, new Set());
    this.listeners.get(action)!.add(fn);
  }

  down(code: string) {
    return this.enabled && this.keys.has(code);
  }

  /** Lê o comando de condução; dt para suavizar acelerador/freio digitais. */
  read(dt: number): DriveCommand {
    const up = this.down('KeyW') || this.down('ArrowUp');
    const dn = this.down('KeyS') || this.down('ArrowDown');
    const left = this.down('KeyA') || this.down('ArrowLeft');
    const right = this.down('KeyD') || this.down('ArrowRight');
    // valores brutos: a resposta progressiva dos pedais fica no veículo (configurável)
    void dt;
    const cmd: DriveCommand = {
      throttle: up ? 1 : 0,
      brake: dn ? 1 : 0,
      steerTarget: (left ? 1 : 0) - (right ? 1 : 0),
      steerAnalog: false,
      handbrake: this.down('Space'),
      horn: this.down('KeyH'),
    };
    const gp = navigator.getGamepads?.().find((g) => g && g.connected);
    if (gp && this.enabled) {
      const ax = gp.axes[0] ?? 0;
      const rt = gp.buttons[7]?.value ?? 0;
      const lt = gp.buttons[6]?.value ?? 0;
      if (Math.abs(ax) > 0.08) {
        cmd.steerTarget = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.08) / 0.92, 1.6);
        cmd.steerAnalog = true;
      }
      if (rt > 0.02) cmd.throttle = Math.max(cmd.throttle, rt);
      if (lt > 0.02) cmd.brake = Math.max(cmd.brake, lt);
      if (gp.buttons[0]?.pressed) cmd.handbrake = true;
    }
    return cmd;
  }
}

export function approach(v: number, target: number, maxDelta: number) {
  return v < target ? Math.min(target, v + maxDelta) : Math.max(target, v - maxDelta);
}
