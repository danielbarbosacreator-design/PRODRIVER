/**
 * Pneu com deslizamento combinado (método de similaridade):
 * deslizamentos longitudinal (κ) e lateral (α) normalizados pelo pico formam um vetor;
 * a força total segue uma curva com pico e queda para o deslizamento; a direção segue o vetor.
 * Inclui sensibilidade à carga (μ cai levemente com carga acima da nominal).
 */
export interface TireOut { fx: number; fy: number; s: number; fmax: number }

export function curve(s: number, slide: number) {
  return s <= 1 ? 2 * s - s * s : Math.max(slide, 1 - (s - 1) * 0.22);
}

export function tireForce(
  fz: number, mu: number, fz0: number, loadSens: number,
  kappa: number, alpha: number, kPeak: number, aPeak: number, slide: number, out: TireOut,
) {
  const muEff = mu * Math.min(1.12, Math.max(0.7, 1 - loadSens * (fz / fz0 - 1)));
  const fmax = muEff * fz;
  const sx = kappa / kPeak;
  const sy = Math.tan(Math.max(-1.45, Math.min(1.45, alpha))) / Math.tan(aPeak);
  const s = Math.hypot(sx, sy);
  out.fmax = fmax;
  out.s = s;
  if (s < 1e-6 || fmax <= 0) { out.fx = 0; out.fy = 0; return out; }
  const f = fmax * curve(s, slide);
  out.fx = (f * sx) / s;
  out.fy = (-f * sy) / s;
  return out;
}
