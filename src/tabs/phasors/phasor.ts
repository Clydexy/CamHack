// Complex phasor of a carrier, fitted from samples alone.
//
// Convention: sample[n] ≈ i·sin(ωn) + q·cos(ωn), so a tone `A·sin(ωn + φ)` (what
// `encode` produces) has i = A·cos φ, q = A·sin φ: amplitude A at angle φ. The
// encoder's own unit sine is the arrow (1, 0).
import type { AcousticConfig } from '../../engine/acoustic';

export type Carrier = Pick<AcousticConfig, 'frequency' | 'sampleRate'>;

export interface Phasor { i: number; q: number }

export interface PhasorFit extends Phasor {
  amplitude: number;
  /** Angle in degrees, in (-180, 180]. Zero when the amplitude is zero. */
  phaseDeg: number;
  /** RMS of what the fitted carrier leaves unexplained. */
  residual: number;
  valid: boolean;
}

const INVALID: PhasorFit = { i: NaN, q: NaN, amplitude: NaN, phaseDeg: NaN, residual: NaN, valid: false };

interface Basis { sin: Float64Array; cos: Float64Array; ss: number; cc: number; sc: number }

// Sweeps and long runs fit thousands of captures at the same carrier and length,
// so the sine and cosine columns are built once per (carrier, length). The limit
// leaves room for every carrier of the largest multi-carrier hardware run (26).
const bases = new Map<string, Basis>();
const MAX_CACHED_BASES = 32;

function basisFor(carrier: Carrier, length: number): Basis {
  const key = `${carrier.frequency}/${carrier.sampleRate}/${length}`;
  const cached = bases.get(key);
  if (cached) return cached;
  const sin = new Float64Array(length); const cos = new Float64Array(length);
  let ss = 0, cc = 0, sc = 0;
  for (let n = 0; n < length; n++) {
    const theta = 2 * Math.PI * carrier.frequency * n / carrier.sampleRate;
    sin[n] = Math.sin(theta); cos[n] = Math.cos(theta);
    ss += sin[n] * sin[n]; cc += cos[n] * cos[n]; sc += sin[n] * cos[n];
  }
  if (bases.size >= MAX_CACHED_BASES) bases.clear();
  const basis = { sin, cos, ss, cc, sc };
  bases.set(key, basis);
  return basis;
}

/**
 * Least-squares fit of `i·sin + q·cos` to the samples: the same two-variable normal
 * equations as `estimateAmplitude`, keeping both coefficients instead of only their
 * length. Works for windows that do not hold a whole number of cycles.
 */
export function fitPhasor(samples: ArrayLike<number>, carrier: Carrier): PhasorFit {
  const length = samples.length;
  if (length < 4 || !(carrier.frequency > 0) || carrier.frequency >= carrier.sampleRate / 2) return INVALID;
  const { sin, cos, ss, cc, sc } = basisFor(carrier, length);
  const determinant = ss * cc - sc * sc;
  if (Math.abs(determinant) < 1e-10) return INVALID;
  let ys = 0, yc = 0;
  for (let n = 0; n < length; n++) { ys += samples[n] * sin[n]; yc += samples[n] * cos[n]; }
  if (!Number.isFinite(ys) || !Number.isFinite(yc)) return INVALID;
  const i = (ys * cc - yc * sc) / determinant;
  const q = (yc * ss - ys * sc) / determinant;
  let error = 0;
  for (let n = 0; n < length; n++) error += (samples[n] - i * sin[n] - q * cos[n]) ** 2;
  const amplitude = Math.hypot(i, q);
  return { i, q, amplitude, phaseDeg: phaseOf({ i, q }), residual: Math.sqrt(error / length), valid: true };
}

export const toRadians = (degrees: number) => degrees * Math.PI / 180;
export const toDegrees = (radians: number) => radians * 180 / Math.PI;

/** Wraps an angle into (-180, 180]. */
export function wrapDegrees(degrees: number): number {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

export const amplitudeOf = (phasor: Phasor) => Math.hypot(phasor.i, phasor.q);
export const phaseOf = (phasor: Phasor) => phasor.i === 0 && phasor.q === 0 ? 0 : toDegrees(Math.atan2(phasor.q, phasor.i));

export function polar(amplitude: number, phaseDeg: number): Phasor {
  return { i: amplitude * Math.cos(toRadians(phaseDeg)), q: amplitude * Math.sin(toRadians(phaseDeg)) };
}

export const addPhasors = (a: Phasor, b: Phasor): Phasor => ({ i: a.i + b.i, q: a.q + b.q });
export const scalePhasor = (phasor: Phasor, factor: number): Phasor => ({ i: phasor.i * factor, q: phasor.q * factor });

export function rotatePhasor(phasor: Phasor, degrees: number): Phasor {
  const cos = Math.cos(toRadians(degrees)); const sin = Math.sin(toRadians(degrees));
  return { i: phasor.i * cos - phasor.q * sin, q: phasor.i * sin + phasor.q * cos };
}

/** Angle of `a` measured from `b`, i.e. arg(a / b), in (-180, 180]. */
export const phaseBetween = (a: Phasor, b: Phasor) => wrapDegrees(phaseOf(a) - phaseOf(b));

/**
 * Direction of the sum of the phasors' unit vectors, so loud and quiet captures
 * count equally. Null when there is nothing to average or the directions cancel.
 */
export function meanDirection(phasors: Phasor[]): number | null {
  let i = 0, q = 0;
  for (const phasor of phasors) {
    const amplitude = amplitudeOf(phasor);
    if (amplitude > 0) { i += phasor.i / amplitude; q += phasor.q / amplitude; }
  }
  return Math.hypot(i, q) < 1e-9 ? null : phaseOf({ i, q });
}

/** Removes 360° jumps from a sequence of angles so a slow drift plots as a continuous line. */
export function unwrapDegrees(angles: number[]): number[] {
  const unwrapped: number[] = [];
  for (const angle of angles) {
    const previous = unwrapped[unwrapped.length - 1];
    unwrapped.push(previous === undefined ? angle : previous + wrapDegrees(angle - previous));
  }
  return unwrapped;
}
