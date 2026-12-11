export type DriveType = 'fwd' | 'rwd' | 'awd';

export interface VehicleSpec {
  id: string;
  name: string;
  category: string;
  modelFile: string; // nome do GLB no car-kit (sem extensão)
  modelUrl?: string; // GLB próprio (tem prioridade sobre o car-kit)
  modelYaw: number; // correção de orientação do modelo (rad)
  length: number; // comprimento alvo do modelo (m)
  mass: number;
  inertia: [number, number, number]; // arfagem (X), guinada (Y), rolagem (Z) kg·m²
  comHeight: number; // altura do CG em repouso (m)
  frontWeight: number; // fração de peso no eixo dianteiro
  wheelbase: number;
  track: number;
  wheelRadius: number;
  suspension: {
    restLength: number;
    springF: number; springR: number; // N/m por roda
    bumpF: number; bumpR: number; reboundF: number; reboundR: number; // N·s/m
    arbF: number; arbR: number; // barra estabilizadora N/m
    rollCenterF: number; rollCenterR: number; // m acima do solo
  };
  tire: { mu: number; peakSlipDeg: number; lowSpeedRef: number };
  engine: {
    profile: '4cil' | '5cil-turbo' | '6cil' | 'v6' | 'v8' | 'v10' | 'v12';
    cylinders: number;
    idle: number; redline: number; limiter: number;
    torque: [number, number][]; // [rpm, N·m]
    engineBrake: number; // N·m no corte de giro alto
  };
  transmission: { drive: DriveType; gears: number[]; reverse: number; final: number; efficiency: number; shiftTime: number };
  brakes: { maxForce: number; frontBias: number; handbrake: number };
  aero: { cdA: number };
  body: { half: [number, number, number]; cabinHalf: [number, number, number]; cabinOffset: [number, number, number] };
}

/** Hatch popular 1.6 (fictício), tração dianteira — inspirado em hatches comuns no Brasil. */
export const POPULAR_HATCH: VehicleSpec = {
  id: 'popular-hatch',
  name: 'Pro Hatch 1.6',
  category: 'Popular',
  modelFile: 'hatchback-sports',
  modelYaw: 0,
  length: 3.95,
  mass: 1080,
  inertia: [1500, 1650, 430],
  comHeight: 0.52,
  frontWeight: 0.61,
  wheelbase: 2.47,
  track: 1.46,
  wheelRadius: 0.3,
  suspension: {
    restLength: 0.3,
    springF: 28000, springR: 23000,
    bumpF: 1900, bumpR: 1600, reboundF: 2700, reboundR: 2300,
    arbF: 9000, arbR: 4500,
    rollCenterF: 0.1, rollCenterR: 0.16,
  },
  tire: { mu: 1.02, peakSlipDeg: 8, lowSpeedRef: 2.5 },
  engine: {
    profile: '4cil', cylinders: 4,
    idle: 850, redline: 6200, limiter: 6450,
    torque: [[0, 80], [1000, 98], [1500, 116], [2000, 128], [2500, 136], [3000, 141], [3500, 144], [4000, 146], [4500, 143], [5000, 137], [5500, 128], [6000, 116], [6500, 100]],
    engineBrake: 38,
  },
  transmission: { drive: 'fwd', gears: [3.73, 2.05, 1.36, 1.03, 0.82], reverse: 3.55, final: 4.07, efficiency: 0.86, shiftTime: 0.28 },
  brakes: { maxForce: 11500, frontBias: 0.66, handbrake: 4200 },
  aero: { cdA: 0.68 },
  body: { half: [0.84, 0.3, 1.97], cabinHalf: [0.72, 0.27, 1.0], cabinOffset: [0, 0.52, -0.15] },
};

/** SUV esportivo V8 biturbo, tração integral — modelo de TESTE (Audi RS Q8, CGTrader, licença Royalty Free). */
export const SUV_ESPORTIVO: VehicleSpec = {
  id: 'suv-esportivo',
  name: 'SUV Esportivo V8 (teste)',
  category: 'SUV esportivo',
  modelFile: '',
  modelUrl: '/assets/cars/audi-rsq8.glb',
  modelYaw: 0,
  length: 5.01,
  mass: 2310,
  inertia: [4300, 4800, 1150],
  comHeight: 0.6,
  frontWeight: 0.56,
  wheelbase: 3.0,
  track: 1.68,
  wheelRadius: 0.397,
  suspension: {
    restLength: 0.28,
    springF: 72000, springR: 58000,
    bumpF: 4200, bumpR: 3400, reboundF: 6200, reboundR: 5000,
    arbF: 32000, arbR: 22000,
    rollCenterF: 0.12, rollCenterR: 0.18,
  },
  tire: { mu: 1.12, peakSlipDeg: 7.5, lowSpeedRef: 2.5 },
  engine: {
    profile: 'v8', cylinders: 8,
    idle: 700, redline: 6500, limiter: 6800,
    torque: [[0, 380], [1000, 560], [1500, 700], [2200, 800], [4500, 800], [5000, 760], [5500, 720], [6000, 680], [6500, 610], [7000, 520]],
    engineBrake: 75,
  },
  transmission: { drive: 'awd', gears: [4.71, 3.14, 2.11, 1.67, 1.29, 1.0, 0.84, 0.67], reverse: 3.32, final: 3.2, efficiency: 0.88, shiftTime: 0.16 },
  brakes: { maxForce: 27000, frontBias: 0.62, handbrake: 6000 },
  aero: { cdA: 1.1 },
  body: { half: [0.98, 0.34, 2.45], cabinHalf: [0.86, 0.36, 1.35], cabinOffset: [0, 0.52, -0.2] },
};

export const SPECS: Record<string, VehicleSpec> = { [POPULAR_HATCH.id]: POPULAR_HATCH, [SUV_ESPORTIVO.id]: SUV_ESPORTIVO };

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
