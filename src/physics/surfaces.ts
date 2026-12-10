export type SurfaceId = 'asphalt' | 'concrete' | 'grass' | 'dirt' | 'gravel' | 'wet';

export interface Surface {
  id: SurfaceId;
  label: string;
  grip: number; // multiplicador de coeficiente de atrito
  slideGrip: number; // atrito em deslizamento relativo ao pico
  rolling: number; // coeficiente de resistência ao rolamento
  bump: number; // amplitude de irregularidade (m)
  bumpFreq: number; // frequência espacial (1/m)
  audio: 'road' | 'grass' | 'dirt' | 'gravel';
}

export const SURFACES: Record<SurfaceId, Surface> = {
  asphalt: { id: 'asphalt', label: 'Asfalto', grip: 1.0, slideGrip: 0.82, rolling: 0.012, bump: 0.002, bumpFreq: 0.6, audio: 'road' },
  concrete: { id: 'concrete', label: 'Concreto', grip: 0.95, slideGrip: 0.8, rolling: 0.013, bump: 0.003, bumpFreq: 0.8, audio: 'road' },
  grass: { id: 'grass', label: 'Grama', grip: 0.62, slideGrip: 0.85, rolling: 0.06, bump: 0.018, bumpFreq: 0.9, audio: 'grass' },
  dirt: { id: 'dirt', label: 'Terra', grip: 0.7, slideGrip: 0.88, rolling: 0.045, bump: 0.025, bumpFreq: 0.7, audio: 'dirt' },
  gravel: { id: 'gravel', label: 'Cascalho', grip: 0.6, slideGrip: 0.9, rolling: 0.07, bump: 0.02, bumpFreq: 2.2, audio: 'gravel' },
  wet: { id: 'wet', label: 'Asfalto molhado', grip: 0.72, slideGrip: 0.78, rolling: 0.014, bump: 0.002, bumpFreq: 0.6, audio: 'road' },
};

/** Ruído suave determinístico para irregularidades do terreno por roda. */
export function bumpNoise(x: number, z: number, freq: number) {
  const a = Math.sin(x * freq * 1.7 + Math.sin(z * freq * 0.9) * 1.3);
  const b = Math.sin(z * freq * 2.3 + Math.cos(x * freq * 1.1) * 1.7);
  const c = Math.sin((x + z) * freq * 3.1);
  return a * 0.5 + b * 0.35 + c * 0.15;
}
