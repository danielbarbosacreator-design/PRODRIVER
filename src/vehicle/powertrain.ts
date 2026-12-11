import type { DriveModePreset } from '../core/config';
import { torqueAt, type VehicleSpec } from './spec';

const RPM = 60 / (2 * Math.PI); // rad/s -> rpm
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export type ClutchState = 'travada' | 'patinando' | 'aberta';

/**
 * Motor + conversor de torque + câmbio.
 * - RPM com inércia; perdas por atrito/bombeamento (freio motor emerge delas).
 * - Turbo: pressão com atraso (enche/alivia) dependente de acelerador e rotação.
 * - Acoplamento: quando travado, o RPM vem da velocidade das rodas × relação; o motor soma inércia às rodas.
 * - Na arrancada o conversor patina (rotação de stall) e multiplica torque.
 */
export class Powertrain {
  rpm: number;
  throttle = 0; // acelerador efetivo (após curva do pedal e atraso)
  boost = 0; // 0..1
  gear = 1; // -1 = R, 0 = N, 1..n
  shiftTimer = 0;
  manual = false;
  limiter = false;
  clutch: ClutchState = 'travada';
  engineTorque = 0; // N·m líquido no virabrequim
  powerKw = 0;
  wheelTorque = 0; // N·m total nas rodas motrizes
  reflectedInertia = 0; // kg·m² refletido nas rodas motrizes (total)
  tcsCut = 0;
  load = 0;
  private prevCmd = 0;
  private kickCooldown = 0;
  shifted = 0; // contador para áudio/HUD

  constructor(readonly spec: VehicleSpec) {
    this.rpm = spec.engine.idle;
  }

  get maxGear() { return this.spec.transmission.gears.length; }

  ratio(g = this.gear) {
    const tr = this.spec.transmission;
    if (g === 0) return 0;
    return g === -1 ? -tr.reverse * tr.final : tr.gears[g - 1] * tr.final;
  }

  requestShift(dir: 1 | -1) {
    if (this.shiftTimer > 0) return;
    const ng = Math.max(-1, Math.min(this.maxGear, this.gear + dir));
    if (ng !== this.gear) this.beginShift(ng, this.spec.transmission.shiftTime);
  }

  private beginShift(g: number, time: number) {
    this.gear = g;
    this.shiftTimer = time;
    this.shifted++;
  }

  /** Seleção automática: direção (D/R), subidas/reduções por modo e kickdown. */
  autoGear(dt: number, cmdThrottle: number, cmdBrake: number, vLong: number, wheelRpm: number, mode: DriveModePreset) {
    const E = this.spec.engine;
    this.kickCooldown = Math.max(0, this.kickCooldown - dt);
    const span = E.redline - E.idle;
    if (!this.manual && this.shiftTimer <= 0 && this.gear >= 1) {
      const thr = cmdThrottle;
      const up = E.idle + span * (mode.upshift[0] + (mode.upshift[1] - mode.upshift[0]) * Math.pow(thr, 1.2));
      const down = E.idle + span * (mode.downshift[0] + (mode.downshift[1] - mode.downshift[0]) * thr);
      const rpmIn = (g: number) => wheelRpm * Math.abs(this.ratio(g));
      const time = this.spec.transmission.shiftTime * mode.shiftTimeMul;
      // kickdown: pisada forte e rápida reduz direto para a marcha mais baixa possível
      if (thr > 0.85 && thr - this.prevCmd > 0.35 && this.kickCooldown <= 0) {
        let g = this.gear;
        while (g > 1 && rpmIn(g - 1) < E.redline * 0.86) g--;
        if (g < this.gear) { this.beginShift(g, time * 0.8); this.kickCooldown = 1.2; }
      } else if (this.gear < this.maxGear && rpmIn(this.gear) > up && rpmIn(this.gear + 1) > E.idle * 1.05) {
        this.beginShift(this.gear + 1, time);
      } else if (this.gear > 1 && rpmIn(this.gear) < down && rpmIn(this.gear - 1) < E.redline * 0.92) {
        this.beginShift(this.gear - 1, time * 0.85);
      }
    }
    this.prevCmd = cmdThrottle;
    // direção: segurar o freio parado engata a ré; acelerar parado volta para D
    if (!this.manual) {
      if (this.gear >= 1 && cmdBrake > 0.2 && cmdThrottle < 0.05 && vLong < 0.25) this.reverseHold += dt;
      else this.reverseHold = 0;
      if (this.reverseHold > 0.25) { this.beginShift(-1, 0.25); this.reverseHold = 0; }
      if (this.gear === -1 && cmdThrottle > 0.2 && vLong > -0.6) this.beginShift(1, 0.25);
      if (this.gear === 0) this.beginShift(1, 0.2);
    }
  }
  private reverseHold = 0;

  /**
   * Avança o motor e devolve o torque nas rodas motrizes.
   * @param wheelOmega velocidade angular média das rodas motrizes (rad/s, com sinal)
   */
  step(dt: number, pedal: number, wheelOmega: number, mode: DriveModePreset, throttleResponse: number) {
    const E = this.spec.engine;
    const tr = this.spec.transmission;
    // resposta do acelerador: curva do pedal + atraso de primeira ordem
    const target = Math.pow(Math.min(1, Math.max(0, pedal)), mode.pedalExp);
    const tau = mode.throttleTau / Math.max(0.2, throttleResponse);
    this.throttle += (target - this.throttle) * (1 - Math.exp(-dt / tau));
    if (this.rpm >= E.limiter) this.limiter = true;
    else if (this.rpm < E.limiter - 220) this.limiter = false;
    const thr = this.limiter ? 0 : this.throttle * (1 - this.tcsCut);

    // turbo
    let boostFactor = 1;
    if (E.turbo) {
      const tb = E.turbo;
      const want = thr * smooth(tb.startRpm, tb.fullRpm, this.rpm);
      const tauB = want > this.boost ? tb.spoolUp * Math.sqrt(tb.fullRpm / Math.max(this.rpm, tb.startRpm)) : tb.spoolDown;
      this.boost += (want - this.boost) * (1 - Math.exp(-dt / tauB));
      boostFactor = tb.naFactor + (1 - tb.naFactor) * this.boost;
    }

    // torque líquido: plena carga × acelerador − perdas × (1 − acelerador) + controle de marcha lenta
    // freio-motor: total no câmbio manual; no automático o conversor alivia ao tirar o pé (descidas ganham velocidade)
    const loss = E.engineBrake * (0.25 + 0.75 * (this.rpm / E.redline)) * (this.manual ? 1 : mode.coastBrake);
    const full = torqueAt(this.spec, this.rpm) * boostFactor;
    let T = thr * full - (1 - thr) * loss;
    if (this.rpm < E.idle * 1.05) T += Math.min(loss + 40, (E.idle * 1.05 - this.rpm) * 0.6);
    this.engineTorque = T;
    this.load = full > 0 ? Math.max(-1, Math.min(1, T / full)) : 0;

    const ratio = this.ratio();
    const rpmTrans = Math.abs(wheelOmega * ratio) * RPM;
    const omegaE = this.rpm / RPM;
    this.wheelTorque = 0;
    this.reflectedInertia = 0;

    if (this.shiftTimer > 0 || this.gear === 0) {
      // embreagem aberta: motor livre; na troca, sincroniza com a nova marcha (queda/subida de giro)
      this.shiftTimer = Math.max(0, this.shiftTimer - dt);
      this.clutch = 'aberta';
      let accel = T / E.inertia;
      if (this.gear !== 0 && rpmTrans > E.idle) {
        const sync = (rpmTrans - this.rpm) / RPM;
        accel = sync / Math.max(this.shiftTimer, dt) ; // casa o giro até o fim da troca
      }
      this.rpm = Math.max(E.idle * 0.95, Math.min(E.limiter + 80, (omegaE + accel * dt) * RPM));
    } else {
      const stall = E.idle + Math.pow(thr, 0.8) * (tr.stallRpm - E.idle);
      if (rpmTrans < stall * 0.97) {
        // conversor patinando: motor busca a rotação de stall; torque multiplicado
        this.clutch = 'patinando';
        const want = Math.max(stall, rpmTrans);
        const maxRate = Math.max(800, (Math.max(full, 100) / E.inertia) * RPM * 0.6);
        this.rpm += Math.max(-maxRate * dt, Math.min(maxRate * dt, want - this.rpm));
        const mult = 1 + 0.9 * (1 - Math.min(1, rpmTrans / Math.max(this.rpm, 1)));
        const Tc = thr > 0.02 ? Math.max(0, T) * mult : 18 * (1 - Math.min(1, rpmTrans / E.idle)); // arrasto (creep)
        this.wheelTorque = Tc * Math.abs(ratio) * tr.efficiency * Math.sign(ratio);
      } else {
        // travado: motor gira junto com as rodas
        this.clutch = 'travada';
        this.rpm = rpmTrans;
        this.wheelTorque = T * Math.abs(ratio) * tr.efficiency * Math.sign(ratio);
        this.reflectedInertia = E.inertia * ratio * ratio * tr.efficiency;
      }
    }
    this.powerKw = (this.engineTorque * (this.rpm / RPM)) / 1000;
    return this.wheelTorque;
  }

  /** Após integrar as rodas: mantém o RPM sincronizado quando travado. */
  sync(wheelOmega: number) {
    if (this.clutch === 'travada') {
      const E = this.spec.engine;
      this.rpm = Math.max(E.idle * 0.95, Math.min(E.limiter + 80, Math.abs(wheelOmega * this.ratio()) * RPM));
    }
  }

  gearLabel() {
    if (this.gear === -1) return 'R';
    if (this.gear === 0) return 'N';
    return this.manual ? `M${this.gear}` : `D${this.gear}`;
  }
}
