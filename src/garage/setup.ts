import type { DriveType, VehicleSpec } from '../vehicle/spec';
import { torqueAt } from '../vehicle/spec';

/**
 * PREPARAÇÃO POR VEÍCULO — parâmetros centralizados e limitados (sem valores impossíveis).
 * applySetup() gera um VehicleSpec novo a partir do original: motor, turbo, câmbio, diferencial,
 * suspensão, freios e pneus alteram a física de verdade (o veículo é reconstruído ao aplicar).
 */
export type Finish = 'metalica' | 'fosca' | 'brilhante' | 'perolizada';
export type TireType = 'original' | 'esportivo' | 'competicao' | 'drift';

export interface VehicleSetup {
  version: 1;
  preset: string;
  visual: { paint: string; finish: Finish; rim: string; wheel: string; wheelScale: number; wheelWidth: number; tint: number; caliper: string };
  engine: { stage: 0 | 1 | 2 | 3; turbo: boolean; boost: number; limiter: number; throttle: number };
  susp: {
    heightF: number; heightR: number; // mm
    springF: number; springR: number; bumpF: number; bumpR: number; reboundF: number; reboundR: number; arbF: number; arbR: number; // multiplicadores
    camberF: number; camberR: number; toeF: number; toeR: number; // graus
  };
  trans: { drive: DriveType; frontSplit: number; gears: number[]; final: number; lsd: number; tcs: number; esc: number; steer: number; brake: number; brakeBias: number };
  tires: { type: TireType };
}

export const TIRES: Record<TireType, { label: string; kx: number; ky: number; slide: number; peakSlipDeg: number; note: string }> = {
  original: { label: 'Originais', kx: 1, ky: 1, slide: 1, peakSlipDeg: 0, note: 'Equilíbrio de fábrica' },
  esportivo: { label: 'Esportivos', kx: 1.06, ky: 1.07, slide: 1, peakSlipDeg: -0.5, note: '+6% tração, +7% curva' },
  competicao: { label: 'Competição', kx: 1.14, ky: 1.16, slide: 0.95, peakSlipDeg: -1, note: 'Muita aderência, perde de forma brusca' },
  drift: { label: 'Drift', kx: 0.97, ky: 0.84, slide: 1.12, peakSlipDeg: 2, note: 'Menos aderência lateral, derrapagem controlável' },
};

export const STAGES = [
  { label: 'Original', mul: 1, spool: 1, fullAdd: 0, rev: 0 },
  { label: 'Stage 1', mul: 1.12, spool: 1, fullAdd: 0, rev: 0 },
  { label: 'Stage 2', mul: 1.25, spool: 0.9, fullAdd: 0, rev: 200 },
  { label: 'Stage 3', mul: 1.4, spool: 1.2, fullAdd: 400, rev: 400 },
] as const;

export const clampN = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export function defaultSetup(spec: VehicleSpec): VehicleSetup {
  return {
    version: 1,
    preset: 'Original',
    visual: { paint: '#16191f', finish: 'metalica', rim: '#a3a8ae', wheel: 'original', wheelScale: 1, wheelWidth: 1, tint: 0.45, caliper: '#c0182a' },
    engine: { stage: 0, turbo: !!spec.engine.turbo, boost: 1, limiter: spec.engine.limiter, throttle: 1 },
    susp: { heightF: 0, heightR: 0, springF: 1, springR: 1, bumpF: 1, bumpR: 1, reboundF: 1, reboundR: 1, arbF: 1, arbR: 1, camberF: 0, camberR: 0, toeF: 0, toeR: 0 },
    trans: { drive: spec.transmission.drive, frontSplit: spec.transmission.frontSplit ?? 0.5, gears: spec.transmission.gears.slice(), final: spec.transmission.final, lsd: 0, tcs: 0.5, esc: 0.9, steer: 1, brake: 1, brakeBias: spec.brakes.frontBias },
    tires: { type: 'original' },
  };
}

/** Trações possíveis: integral pode virar traseira (embreagem central); dianteira e traseira ficam como são. */
export function drivesFor(spec: VehicleSpec): DriveType[] {
  return spec.transmission.drive === 'awd' ? ['awd', 'rwd'] : [spec.transmission.drive];
}

type Partial2<T> = { [K in keyof T]?: Partial<T[K]> };
const PRESET_DELTA: Record<string, (s: VehicleSpec) => Partial2<Omit<VehicleSetup, 'version' | 'preset'>>> = {
  Original: () => ({}),
  Street: () => ({ engine: { stage: 1 }, susp: { heightF: -15, heightR: -15, springF: 1.12, springR: 1.12, bumpF: 1.1, bumpR: 1.1, reboundF: 1.1, reboundR: 1.1, arbF: 1.1, arbR: 1.1 }, tires: { type: 'esportivo' } }),
  Sport: () => ({ engine: { stage: 2, throttle: 1.2 }, susp: { heightF: -30, heightR: -28, springF: 1.3, springR: 1.28, bumpF: 1.25, bumpR: 1.25, reboundF: 1.3, reboundR: 1.3, arbF: 1.3, arbR: 1.25, camberF: -1.5, camberR: -1 }, trans: { lsd: 0.3, tcs: 0.35, esc: 0.6 }, tires: { type: 'esportivo' } }),
  Race: () => ({ engine: { stage: 3, throttle: 1.4, boost: 1.15 }, susp: { heightF: -45, heightR: -42, springF: 1.6, springR: 1.55, bumpF: 1.5, bumpR: 1.5, reboundF: 1.55, reboundR: 1.55, arbF: 1.55, arbR: 1.35, camberF: -2.5, camberR: -1.8, toeF: 0, toeR: 0.1 }, trans: { lsd: 0.5, tcs: 0.15, esc: 0.25, brake: 1.2, brakeBias: 0.6 }, tires: { type: 'competicao' } }),
  Drift: (s) => ({ engine: { stage: 2, throttle: 1.3 }, susp: { heightF: -30, heightR: -30, springF: 1.3, springR: 1.45, arbF: 1.2, arbR: 1.5, camberF: -3.5, camberR: -0.5, toeF: -0.2, toeR: 0.15 }, trans: { drive: drivesFor(s).includes('rwd') ? 'rwd' : s.transmission.drive, lsd: 0.9, tcs: 0, esc: 0, steer: 1.15 }, tires: { type: 'drift' } }),
};
export const PRESETS = Object.keys(PRESET_DELTA);

export function presetSetup(spec: VehicleSpec, name: string, keepVisual?: VehicleSetup['visual']): VehicleSetup {
  const base = defaultSetup(spec);
  const d = PRESET_DELTA[name]?.(spec) ?? {};
  const out: VehicleSetup = {
    ...base,
    preset: name,
    visual: keepVisual ? { ...keepVisual } : base.visual,
    engine: { ...base.engine, ...d.engine },
    susp: { ...base.susp, ...d.susp },
    trans: { ...base.trans, ...d.trans },
    tires: { ...base.tires, ...d.tires },
  };
  return sanitize(spec, out);
}

/** Limites coerentes (evita instabilidade numérica ou comportamento impossível). */
export function sanitize(spec: VehicleSpec, s: VehicleSetup): VehicleSetup {
  const d = defaultSetup(spec);
  const v = { ...d.visual, ...s.visual };
  const e = { ...d.engine, ...s.engine };
  const p = { ...d.susp, ...s.susp };
  const t = { ...d.trans, ...s.trans };
  e.stage = clampN(Math.round(e.stage), 0, 3) as 0 | 1 | 2 | 3;
  e.boost = clampN(e.boost, 0.6, 1.6);
  e.limiter = clampN(Math.round(e.limiter / 50) * 50, spec.engine.limiter - 600, spec.engine.limiter + 900);
  e.throttle = clampN(e.throttle, 0.5, 1.8);
  e.turbo = !!spec.engine.turbo || !!e.turbo; // turbo de fábrica não sai
  v.wheelScale = clampN(v.wheelScale, 0.92, 1.1);
  v.wheelWidth = clampN(v.wheelWidth, 0.85, 1.3);
  v.tint = clampN(v.tint, 0, 0.95);
  p.heightF = clampN(p.heightF, -60, 60); p.heightR = clampN(p.heightR, -60, 60);
  for (const k of ['springF', 'springR', 'bumpF', 'bumpR', 'reboundF', 'reboundR'] as const) p[k] = clampN(p[k], 0.5, 2);
  p.arbF = clampN(p.arbF, 0, 2.2); p.arbR = clampN(p.arbR, 0, 2.2);
  p.camberF = clampN(p.camberF, -5, 1); p.camberR = clampN(p.camberR, -4, 1);
  p.toeF = clampN(p.toeF, -0.6, 0.6); p.toeR = clampN(p.toeR, -0.6, 0.6);
  if (!drivesFor(spec).includes(t.drive)) t.drive = spec.transmission.drive;
  t.frontSplit = clampN(t.frontSplit, 0.2, 0.6);
  if (!Array.isArray(t.gears) || t.gears.length !== spec.transmission.gears.length) t.gears = spec.transmission.gears.slice();
  t.gears = t.gears.map((g, i) => clampN(g, 0.45, 6.5) * (i > 0 && g >= t.gears[i - 1] ? 0 : 1) || clampN(t.gears[i - 1] * 0.85, 0.45, 6.5)); // marchas sempre decrescentes
  t.final = clampN(t.final, 2.2, 5.5);
  t.lsd = clampN(t.lsd, 0, 1); t.tcs = clampN(t.tcs, 0, 1); t.esc = clampN(t.esc, 0, 1);
  t.steer = clampN(t.steer, 0.6, 1.5); t.brake = clampN(t.brake, 0.7, 1.35); t.brakeBias = clampN(t.brakeBias, 0.5, 0.75);
  const tires = { type: (TIRES[s.tires?.type as TireType] ? s.tires.type : 'original') as TireType };
  return { version: 1, preset: s.preset ?? 'Personalizado', visual: v, engine: e, susp: p, trans: t, tires };
}

/** Gera o VehicleSpec preparado e as preferências de dirigibilidade que vão para o DrivingTuning. */
export function applySetup(base: VehicleSpec, s: VehicleSetup) {
  const st = STAGES[s.engine.stage];
  const eng = base.engine;
  let mul = st.mul;
  let turbo = eng.turbo ? { ...eng.turbo } : undefined;
  if (!turbo && s.engine.turbo) { turbo = { naFactor: 1 / 1.3, startRpm: 2000, fullRpm: 3200, spoolUp: 0.8, spoolDown: 0.3 }; mul *= 1.3; } // kit turbo: torque aspirado preservado, +30% com pressão plena
  let naFactor = turbo?.naFactor ?? 1;
  if (turbo) {
    // pressão: escala só a parcela sobrealimentada da curva (o torque aspirado continua o mesmo)
    const k = turbo.naFactor + (1 - turbo.naFactor) * s.engine.boost;
    mul *= k;
    naFactor = turbo.naFactor / k;
    turbo = { ...turbo, naFactor, spoolUp: turbo.spoolUp * st.spool * (0.85 + 0.15 * s.engine.boost), fullRpm: turbo.fullRpm + st.fullAdd };
  }
  const limiter = s.engine.limiter + st.rev;
  // curva: escala + extensão suave além da última rotação original, se o limite subir
  const curve = eng.torque.map(([r, n]) => [r, n * mul] as [number, number]);
  let [lr, ln] = curve[curve.length - 1];
  while (lr < limiter + 400) { lr += 500; ln *= 0.88; curve.push([lr, ln]); }
  const widthGrip = 1 + 0.12 * (s.visual.wheelWidth - 1); // pneu mais largo = mais área de contato (efeito moderado)
  const spec: VehicleSpec = {
    ...base,
    wheelRadius: base.wheelRadius * s.visual.wheelScale,
    engine: { ...eng, torque: curve, limiter, redline: limiter - 300, turbo },
    suspension: {
      ...base.suspension,
      springF: base.suspension.springF * s.susp.springF, springR: base.suspension.springR * s.susp.springR,
      bumpF: base.suspension.bumpF * s.susp.bumpF, bumpR: base.suspension.bumpR * s.susp.bumpR,
      reboundF: base.suspension.reboundF * s.susp.reboundF, reboundR: base.suspension.reboundR * s.susp.reboundR,
      arbF: base.suspension.arbF * s.susp.arbF, arbR: base.suspension.arbR * s.susp.arbR,
      restOffsetF: s.susp.heightF / 1000, restOffsetR: s.susp.heightR / 1000,
      camberF: s.susp.camberF, camberR: s.susp.camberR, toeF: s.susp.toeF, toeR: s.susp.toeR,
    },
    transmission: { ...base.transmission, drive: s.trans.drive, frontSplit: s.trans.frontSplit, gears: s.trans.gears.slice(), final: s.trans.final, lsd: s.trans.lsd },
    brakes: { ...base.brakes, maxForce: base.brakes.maxForce * s.trans.brake, frontBias: s.trans.brakeBias },
    tire: { ...base.tire, kx: TIRES[s.tires.type].kx * widthGrip, ky: TIRES[s.tires.type].ky * widthGrip, slide: TIRES[s.tires.type].slide, peakSlipDeg: base.tire.peakSlipDeg + TIRES[s.tires.type].peakSlipDeg, label: TIRES[s.tires.type].label },
  };
  return { spec, driving: { throttleResponse: s.engine.throttle, tcs: s.trans.tcs, esc: s.trans.esc, steerSensitivity: s.trans.steer } };
}

// ======================================================================= desempenho estimado
export interface Perf { cv: number; cvRpm: number; nm: number; nmRpm: number; mass: number; drive: DriveType; vmax: number; t100: number }

/**
 * Estimativa por simulação longitudinal 1D (mesma curva de torque, marchas, perdas, arrasto e limite de
 * aderência do eixo motriz). Serve para comparar original × preparado; os números reais vêm do jogo.
 */
export function estimatePerf(spec: VehicleSpec): Perf {
  let cv = 0, cvRpm = 0, nm = 0, nmRpm = 0;
  for (let rpm = 1000; rpm <= spec.engine.limiter; rpm += 50) {
    const t = torqueAt(spec, rpm), p = (t * rpm * Math.PI) / 30 / 735.5;
    if (p > cv) { cv = p; cvRpm = rpm; }
    if (t > nm) { nm = t; nmRpm = rpm; }
  }
  const m = spec.mass, g = 9.81, r = spec.wheelRadius, tr = spec.transmission;
  const mu = spec.tire.mu * (spec.tire.kx ?? 1);
  const h = spec.comHeight, L = spec.wheelbase;
  let v = 0, t = 0, gear = 0, shift = 0, t100 = 0;
  const dt = 0.01;
  for (let k = 0; k < 9000; k++) {
    const ratio = tr.gears[gear] * tr.final;
    let rpm = Math.max(spec.engine.idle, (v / r) * ratio * 60 / (2 * Math.PI));
    const launch = rpm < tr.stallRpm; // conversor/embreagem patinando na saída
    if (launch) rpm = tr.stallRpm;
    let T = torqueAt(spec, Math.min(rpm, spec.engine.limiter));
    if (spec.engine.turbo) { const tb = spec.engine.turbo; const b = Math.min(1, Math.max(0, (rpm - tb.startRpm) / (tb.fullRpm - tb.startRpm))) * Math.min(1, t / (tb.spoolUp * 1.4)); T *= tb.naFactor + (1 - tb.naFactor) * b; }
    const shifting = shift > 0;
    let F = shifting ? 0 : (T * (launch ? 1.6 : 1) * ratio * tr.efficiency) / r;
    // limite de aderência do eixo motriz, com transferência de carga (a = F/m)
    const a0 = F / m;
    const transfer = (m * a0 * h) / L;
    const front = m * g * spec.frontWeight - transfer, rear = m * g * (1 - spec.frontWeight) + transfer;
    const normal = tr.drive === 'fwd' ? front : tr.drive === 'rwd' ? rear : m * g;
    F = Math.min(F, mu * normal * 0.97);
    const drag = 0.5 * 1.2 * spec.aero.cdA * v * v + 0.012 * m * g;
    // massa efetiva: inércia das rodas e do motor refletida na roda (pesa muito nas marchas curtas)
    const mEff = m + (4 * spec.wheelInertia) / (r * r) + (spec.engine.inertia * ratio * ratio * tr.efficiency) / (r * r);
    const acc = (F - drag) / mEff;
    v = Math.max(0, v + acc * dt);
    t += dt;
    if (shift > 0) shift -= dt;
    else if (rpm >= spec.engine.redline * 0.98 && gear < tr.gears.length - 1) { gear++; shift = tr.shiftTime; }
    if (!t100 && v >= 100 / 3.6) t100 = t;
    if (t > 8 && !shifting && acc < 0.003) break;
    if (gear === tr.gears.length - 1 && rpm >= spec.engine.limiter) break;
  }
  return { cv, cvRpm, nm, nmRpm, mass: m, drive: tr.drive, vmax: v * 3.6, t100: t100 || 99 };
}
