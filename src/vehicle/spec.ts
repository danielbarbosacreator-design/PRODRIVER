export type DriveType = 'fwd' | 'rwd' | 'awd';

export interface TurboSpec {
  naFactor: number; // fração do torque sem pressão (0..1)
  startRpm: number; // começa a gerar pressão
  fullRpm: number; // pressão plena (com acelerador total)
  spoolUp: number; // s — constante de tempo para encher
  spoolDown: number; // s — alívio
}

export interface VehicleSpec {
  id: string;
  name: string;
  category: string;
  powerCv: number; // referência nominal (o valor real vem da curva)
  modelFile: string; // GLB do car-kit (sem extensão)
  modelUrl?: string; // GLB próprio (prioridade sobre o car-kit)
  modelYaw: number;
  length: number;
  mass: number;
  inertia: [number, number, number]; // arfagem (X), guinada (Y), rolagem (Z) kg·m²
  comHeight: number;
  frontWeight: number;
  wheelbase: number;
  track: number;
  wheelRadius: number;
  wheelInertia: number; // kg·m² por roda (roda + pneu + freio)
  suspension: {
    restLength: number;
    springF: number; springR: number;
    bumpF: number; bumpR: number; reboundF: number; reboundR: number;
    arbF: number; arbR: number;
    rollCenterF: number; rollCenterR: number;
    /** preparação (opcionais): altura (m, + = mais alto), cambagem e convergência (graus) por eixo */
    restOffsetF?: number; restOffsetR?: number;
    camberF?: number; camberR?: number; toeF?: number; toeR?: number;
  };
  tire: {
    mu: number; peakSlipDeg: number; peakSlipRatio: number; lowSpeedRef: number; loadSensitivity: number;
    /** tipo de pneu (opcional): multiplicadores de aderência longitudinal/lateral e do atrito em deslizamento */
    kx?: number; ky?: number; slide?: number; label?: string;
  };
  engine: {
    profile: '4cil' | '3cil' | '5cil-turbo' | '6cil' | 'v6' | 'v8' | 'v10' | 'v12';
    cylinders: number;
    idle: number; redline: number; limiter: number;
    torque: [number, number][]; // [rpm, N·m] — torque líquido a plena carga (com pressão plena, se turbo)
    engineBrake: number; // N·m de perdas (atrito + bombeamento) na rotação máxima
    inertia: number; // kg·m² (virabrequim + volante)
    turbo?: TurboSpec;
  };
  transmission: {
    drive: DriveType; gears: number[]; reverse: number; final: number; efficiency: number; shiftTime: number;
    frontSplit?: number; // AWD: fração do torque no eixo dianteiro
    stallRpm: number; // conversor de torque / embreagem na arrancada
    lsd?: number; // diferencial autoblocante (0 = aberto … 1 = bem travado)
  };
  brakes: { maxForce: number; frontBias: number; handbrake: number };
  aero: { cdA: number };
  body: { half: [number, number, number]; cabinHalf: [number, number, number]; cabinOffset: [number, number, number] };
}

/** POPULAR 1.0 — aspirado, tração dianteira, suspensão confortável (sem modelo próprio ainda). */
export const POPULAR_10: VehicleSpec = {
  id: 'popular-hatch', name: 'Popular 1.0', category: 'Popular', powerCv: 80,
  modelFile: 'hatchback-sports', modelYaw: 0, length: 3.9,
  mass: 1000, inertia: [1400, 1500, 400], comHeight: 0.52, frontWeight: 0.62,
  wheelbase: 2.45, track: 1.44, wheelRadius: 0.29, wheelInertia: 0.9,
  suspension: { restLength: 0.3, springF: 25000, springR: 20000, bumpF: 1900, bumpR: 1600, reboundF: 2700, reboundR: 2300, arbF: 7000, arbR: 3000, rollCenterF: 0.1, rollCenterR: 0.16 },
  tire: { mu: 0.98, peakSlipDeg: 8.5, peakSlipRatio: 0.11, lowSpeedRef: 2.5, loadSensitivity: 0.12 },
  engine: {
    profile: '3cil', cylinders: 3, idle: 850, redline: 6500, limiter: 6800,
    torque: [[0, 55], [1000, 76], [2000, 90], [3000, 98], [3500, 101], [4500, 99], [5500, 96], [6000, 94], [6500, 86], [7000, 70]],
    engineBrake: 30, inertia: 0.12,
  },
  transmission: { drive: 'fwd', gears: [3.91, 2.16, 1.48, 1.12, 0.89], reverse: 3.55, final: 4.87, efficiency: 0.88, shiftTime: 0.32, stallRpm: 1900 },
  brakes: { maxForce: 10500, frontBias: 0.68, handbrake: 3500 },
  aero: { cdA: 0.66 },
  body: { half: [0.82, 0.3, 1.92], cabinHalf: [0.72, 0.27, 1.0], cabinOffset: [0, 0.52, -0.15] },
};

/** SUV 2.0 TURBO — torque alto em baixa, tração integral, mais rolagem (sem modelo próprio ainda). */
export const SUV_20T: VehicleSpec = {
  id: 'suv-20t', name: 'SUV 2.0 Turbo', category: 'SUV', powerCv: 230,
  modelFile: 'suv', modelYaw: 0, length: 4.6,
  mass: 1680, inertia: [2900, 3200, 800], comHeight: 0.66, frontWeight: 0.58,
  wheelbase: 2.68, track: 1.6, wheelRadius: 0.35, wheelInertia: 1.2,
  suspension: { restLength: 0.3, springF: 38000, springR: 33000, bumpF: 2600, bumpR: 2300, reboundF: 3800, reboundR: 3400, arbF: 12000, arbR: 7000, rollCenterF: 0.1, rollCenterR: 0.15 },
  tire: { mu: 1.0, peakSlipDeg: 8, peakSlipRatio: 0.11, lowSpeedRef: 2.5, loadSensitivity: 0.12 },
  engine: {
    profile: '4cil', cylinders: 4, idle: 750, redline: 6200, limiter: 6500,
    torque: [[0, 200], [1000, 260], [1500, 350], [4500, 350], [5000, 335], [5500, 310], [6000, 280], [6500, 240]],
    engineBrake: 45, inertia: 0.16, turbo: { naFactor: 0.5, startRpm: 1300, fullRpm: 1900, spoolUp: 0.7, spoolDown: 0.3 },
  },
  transmission: { drive: 'awd', gears: [4.7, 3.0, 2.0, 1.47, 1.15, 0.92, 0.75], reverse: 3.4, final: 3.6, efficiency: 0.86, shiftTime: 0.26, frontSplit: 0.5, stallRpm: 2100 },
  brakes: { maxForce: 17500, frontBias: 0.66, handbrake: 5000 },
  aero: { cdA: 0.95 },
  body: { half: [0.92, 0.33, 2.2], cabinHalf: [0.82, 0.36, 1.2], cabinOffset: [0, 0.52, -0.15] },
};

/** ESPORTIVO V10 — alta rotação, suspensão rígida, muita aderência (sem modelo próprio ainda). */
export const ESPORTIVO_V10: VehicleSpec = {
  id: 'esportivo-v10', name: 'Esportivo V10', category: 'Superesportivo', powerCv: 570,
  modelFile: 'race', modelYaw: 0, length: 4.5,
  mass: 1550, inertia: [2200, 2600, 550], comHeight: 0.42, frontWeight: 0.43,
  wheelbase: 2.62, track: 1.66, wheelRadius: 0.34, wheelInertia: 1.1,
  suspension: { restLength: 0.18, springF: 70000, springR: 82000, bumpF: 4800, bumpR: 5400, reboundF: 7200, reboundR: 8100, arbF: 30000, arbR: 24000, rollCenterF: 0.08, rollCenterR: 0.1 },
  tire: { mu: 1.25, peakSlipDeg: 7, peakSlipRatio: 0.1, lowSpeedRef: 2.5, loadSensitivity: 0.1 },
  engine: {
    profile: 'v10', cylinders: 10, idle: 1000, redline: 8250, limiter: 8500,
    torque: [[0, 300], [1500, 400], [3000, 470], [4500, 520], [6500, 560], [7500, 540], [8000, 510], [8500, 470]],
    engineBrake: 80, inertia: 0.18,
  },
  transmission: { drive: 'awd', gears: [3.13, 2.59, 1.96, 1.56, 1.26, 1.04, 0.86], reverse: 2.9, final: 4.15, efficiency: 0.9, shiftTime: 0.12, frontSplit: 0.3, stallRpm: 3000 },
  brakes: { maxForce: 22000, frontBias: 0.6, handbrake: 5000 },
  aero: { cdA: 0.62 },
  body: { half: [0.95, 0.25, 2.2], cabinHalf: [0.8, 0.22, 0.9], cabinOffset: [0, 0.52, -0.1] },
};

/**
 * SUV ESPORTIVO V8 BITURBO — calibrado para o modelo atual (Audi RS Q8, CGTrader, Royalty Free, uso de teste).
 * 2.310 kg, ~600 cv / 800 N·m, 8 marchas, quattro 40:60, mais rolagem que um esportivo.
 */
export const SUV_ESPORTIVO: VehicleSpec = {
  id: 'suv-esportivo', name: 'SUV Esportivo V8 (teste)', category: 'SUV esportivo', powerCv: 600,
  modelFile: '', modelUrl: 'assets/cars/audi-rsq8.glb', modelYaw: 0, length: 5.01,
  mass: 2310, inertia: [4300, 4800, 1150], comHeight: 0.62, frontWeight: 0.56,
  wheelbase: 3.0, track: 1.68, wheelRadius: 0.397, wheelInertia: 1.7,
  suspension: { restLength: 0.28, springF: 68000, springR: 56000, bumpF: 4000, bumpR: 3300, reboundF: 6000, reboundR: 4900, arbF: 17000, arbR: 11000, rollCenterF: 0.12, rollCenterR: 0.18 },
  tire: { mu: 1.1, peakSlipDeg: 7.5, peakSlipRatio: 0.1, lowSpeedRef: 2.5, loadSensitivity: 0.1 },
  engine: {
    profile: 'v8', cylinders: 8, idle: 700, redline: 6500, limiter: 6800,
    torque: [[0, 380], [1000, 560], [1500, 700], [2200, 800], [4500, 800], [5000, 770], [5500, 740], [6000, 705], [6500, 640], [7000, 540]],
    engineBrake: 85, inertia: 0.3, turbo: { naFactor: 0.55, startRpm: 1300, fullRpm: 2200, spoolUp: 0.55, spoolDown: 0.25 },
  },
  transmission: { drive: 'awd', gears: [4.71, 3.14, 2.11, 1.67, 1.29, 1.0, 0.84, 0.67], reverse: 3.32, final: 3.2, efficiency: 0.88, shiftTime: 0.2, frontSplit: 0.4, stallRpm: 2300 },
  brakes: { maxForce: 27000, frontBias: 0.62, handbrake: 6000 },
  aero: { cdA: 1.1 },
  body: { half: [0.98, 0.34, 2.45], cabinHalf: [0.86, 0.42, 1.35], cabinOffset: [0, 0.52, -0.2] },
};

/** Mantido por compatibilidade com saves antigos. */
export const POPULAR_HATCH = POPULAR_10;

export const SPECS: Record<string, VehicleSpec> = {
  [POPULAR_10.id]: POPULAR_10,
  [SUV_20T.id]: SUV_20T,
  [ESPORTIVO_V10.id]: ESPORTIVO_V10,
  [SUV_ESPORTIVO.id]: SUV_ESPORTIVO,
};

export function torqueAt(spec: VehicleSpec, rpm: number) {
  const t = spec.engine.torque;
  if (rpm <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (rpm <= t[i][0]) {
      const [r0, n0] = t[i - 1];
      const [r1, n1] = t[i];
      return n0 + ((rpm - r0) / (r1 - r0)) * (n1 - n0);
    }
  }
  return t[t.length - 1][1];
}

/** Potência máxima (cv) calculada a partir da curva — usada para conferir os perfis. */
export function peakPowerCv(spec: VehicleSpec) {
  let best = 0;
  for (let rpm = 1000; rpm <= spec.engine.limiter; rpm += 50) best = Math.max(best, (torqueAt(spec, rpm) * rpm * Math.PI) / 30 / 735.5);
  return best;
}
