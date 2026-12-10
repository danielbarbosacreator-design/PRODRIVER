export type QualityLevel = 'baixo' | 'medio' | 'alto' | 'ultra';

export interface QualityPreset {
  label: string;
  pixelRatioMax: number;
  pixelRatioMin: number;
  shadows: boolean;
  shadowMapSize: number;
  post: boolean;
  trafficCount: number;
  parkedCount: number;
  propDensity: number; // 0..1 — vegetação/props decorativos
  farClip: number;
  anisotropy: number;
}

export const QUALITY: Record<QualityLevel, QualityPreset> = {
  baixo: { label: 'BAIXO — desempenho', pixelRatioMax: 1, pixelRatioMin: 0.6, shadows: false, shadowMapSize: 1024, post: false, trafficCount: 6, parkedCount: 6, propDensity: 0.4, farClip: 420, anisotropy: 2 },
  medio: { label: 'MÉDIO — equilíbrio', pixelRatioMax: 1.25, pixelRatioMin: 0.75, shadows: true, shadowMapSize: 1024, post: false, trafficCount: 10, parkedCount: 10, propDensity: 0.7, farClip: 600, anisotropy: 4 },
  alto: { label: 'ALTO — qualidade premium', pixelRatioMax: 1.5, pixelRatioMin: 0.85, shadows: true, shadowMapSize: 2048, post: true, trafficCount: 14, parkedCount: 14, propDensity: 1, farClip: 800, anisotropy: 8 },
  ultra: { label: 'ULTRA — máxima disponível', pixelRatioMax: 2, pixelRatioMin: 1, shadows: true, shadowMapSize: 4096, post: true, trafficCount: 20, parkedCount: 18, propDensity: 1, farClip: 1000, anisotropy: 16 },
};

/** Parâmetros de calibração da condução (ajustáveis em Pausa > Calibração). */
export interface DrivingTuning {
  steerInitial: number; // fração aplicada instantaneamente ao iniciar o comando
  steerRiseLow: number; // velocidade de esterçamento (fração/s) em baixa velocidade
  steerRiseHigh: number; // ... em alta velocidade
  steerReturn: number; // retorno ao centro (fração/s)
  maxLockDeg: number; // esterçamento máximo das rodas em manobra
  highSpeedLockDeg: number; // esterçamento máximo a ~140 km/h
  steerAssist: number; // 0..1 — limita o ângulo de deriva dianteiro perto do pico de aderência
  countersteer: number; // 0..1 — ajuda de contra-esterço em derrapagens
  esc: number; // 0..1 — controle de estabilidade (frenagem seletiva)
  tcs: number; // 0..1 — controle de tração
  gripMul: number;
  springMul: number;
  damperMul: number;
}

export const DEFAULT_TUNING: DrivingTuning = {
  steerInitial: 0.1,
  steerRiseLow: 2.6,
  steerRiseHigh: 1.1,
  steerReturn: 3.2,
  maxLockDeg: 34,
  highSpeedLockDeg: 5.5,
  steerAssist: 0.6,
  countersteer: 0.35,
  esc: 0.5,
  tcs: 0.5,
  gripMul: 1,
  springMul: 1,
  damperMul: 1,
};

export type CameraMode = 'perto' | 'longe' | 'capo' | 'interna';

export interface GameSettings {
  quality: QualityLevel;
  dynamicResolution: boolean;
  cameraMotion: number; // 0..1 — intensidade dos efeitos de câmera
  cameraMode: CameraMode;
  masterVolume: number;
  showTelemetry: boolean;
  tuning: DrivingTuning;
}

export const DEFAULT_SETTINGS: GameSettings = {
  quality: 'alto',
  dynamicResolution: true,
  cameraMotion: 0.8,
  cameraMode: 'perto',
  masterVolume: 0.8,
  showTelemetry: false,
  tuning: { ...DEFAULT_TUNING },
};

export const PHYSICS_HZ = 120;
