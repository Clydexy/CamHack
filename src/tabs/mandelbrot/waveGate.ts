// A synchronous acoustic gate for bulk work. It performs the sample-level maths of
// `acousticGate` on `SimulatedAcousticBackend` (encode, superpose with phase error, jitter and
// noise, least-squares carrier fit, threshold) without allocating, so millions of gates can be
// evaluated per second. waveGate.test.ts checks it against the engine, sample for sample.
import { thresholdFor, type GateType } from '../../engine/acoustic';

export const AND = 0, OR = 1, XOR = 2, NOT = 3;
export const OP_NAMES: readonly GateType[] = ['AND', 'OR', 'XOR', 'NOT'];
const THRESHOLDS = OP_NAMES.map(thresholdFor);

/** IDEAL_OUTPUT[op * 4 + a * 2 + b] is the truth-table bit. Used only to count misread gates. */
export const IDEAL_OUTPUT = Uint8Array.from([0, 0, 0, 1, /* OR */ 0, 1, 1, 1, /* XOR */ 0, 1, 1, 0, /* NOT */ 1, 1, 0, 0]);

export interface CarrierWindow { sampleRate: number; frequency: number; sampleCount: number }

/** One whole cycle of the engine's 1500 Hz carrier: the shortest window that still fits it. */
export const FAST_WINDOW: CarrierWindow = { sampleRate: 48000, frequency: 1500, sampleCount: 32 };

/** What the air does to a capture. Angles are degrees of right-speaker phase error. */
export interface Air {
  phase: number;
  /** Drawn once per capture, uniformly in ±jitter. */
  jitter: number;
  /** Peak of the uniform noise added to every microphone sample. */
  noise: number;
}
export const PERFECT_AIR: Air = { phase: 0, jitter: 0, noise: 0 };

// The engine's `seededRandom` generator in integer arithmetic (the same sequence).
// Scaling by 2^-32 is exact, so it equals the engine's division by 2^32 and costs far less.
const LCG_MULTIPLIER = 1664525;
const LCG_INCREMENT = 1013904223;
const TO_UNIT = 2 ** -32;

const { sampleRate, frequency, sampleCount } = FAST_WINDOW;
if ((sampleCount & (sampleCount - 1)) !== 0 || !Number.isInteger(frequency * sampleCount / sampleRate)) {
  throw new Error('The capture window must be a power of two of samples holding whole carrier cycles.');
}
const mask = sampleCount - 1;

const silence = new Float32Array(sampleCount);   // a speaker playing bit 0
const carrier = new Float32Array(sampleCount);   // a speaker playing bit 1
const inverted = new Float32Array(sampleCount);  // the right speaker playing bit 1 at 180°
const fitSin = new Float64Array(sampleCount);
const fitCos = new Float64Array(sampleCount);
let ss = 0, cc = 0, sc = 0;
for (let i = 0; i < sampleCount; i++) {
  const theta = 2 * Math.PI * frequency * i / sampleRate;
  carrier[i] = Math.sin(theta);
  inverted[i] = Math.sin(theta + Math.PI);
  const s = Math.sin(theta), c = Math.cos(theta);
  fitSin[i] = s; fitCos[i] = c;
  ss += s * s; cc += c * c; sc += s * c;
}
const det = ss * cc - sc * sc;

// The kernel keeps its state at module level (one "sound card" per thread), copies what its
// loops touch into locals, and has one loop for clean air and one for noisy air. Measured in
// V8, that is several times faster than an instance with a per-sample Math.floor and a noise
// branch inside the loop, and it stays fast when a bundler turns these bindings into `var`s.
let phase = 0, jitter = 0, noise = 0, amplitude = 0;

/** Microphone samples of the most recent capture. */
export const microphone = new Float32Array(sampleCount);

/** Fitted carrier amplitude of the most recent capture. */
export const lastAmplitude = () => amplitude;

/** Sets the disturbance applied to the captures that follow. */
export function tuneAir(air: Air) {
  phase = air.phase; jitter = air.jitter; noise = air.noise;
}

/** Plays one gate and decodes its bit from the capture. `seed` plays the role of `AcousticConfig.seed`. */
export function waveGate(op: number, a: number, b: number, seed: number): number {
  // Encode: bit 1 is a unit sine, bit 0 is silence; XOR and NOT put the right speaker at 180°.
  const left = a ? carrier : silence;
  const right = op >= XOR
    ? (op === NOT || b ? inverted : silence)
    : (b ? carrier : silence);

  // Module bindings the loops read, held in locals so they stay in registers.
  const last = mask, level = noise, heard = microphone, sine = fitSin, cosine = fitCos;
  const multiplier = LCG_MULTIPLIER | 0, increment = LCG_INCREMENT | 0, toUnit = +TO_UNIT;

  let state = (Math.imul(multiplier, seed) + increment) >>> 0;
  const phaseError = phase + (state * toUnit * 2 - 1) * jitter;
  // The right speaker is heard `shift` samples early: a fractional, periodic delay.
  const shift = phaseError / 360 * sampleRate / frequency;
  let base = shift | 0;
  if (base > shift) base--;

  // Superpose the two speakers sample by sample and correlate with the carrier as we go.
  // `fraction` is recomputed from i + shift each time because that is what the engine does,
  // and its rounding differs from sample to sample.
  let ys = 0, yc = 0;
  if (level === 0) {
    for (let i = 0; i <= last; i++) {
      const whole = i + base;
      const fraction = i + shift - whole;
      const heardRight = Math.fround(right[whole & last] * (1 - fraction) + right[(whole + 1) & last] * fraction);
      const sample = Math.fround(left[i] + heardRight);
      heard[i] = sample;
      ys += sample * sine[i];
      yc += sample * cosine[i];
    }
  } else {
    for (let i = 0; i <= last; i++) {
      const whole = i + base;
      const fraction = i + shift - whole;
      const heardRight = Math.fround(right[whole & last] * (1 - fraction) + right[(whole + 1) & last] * fraction);
      state = (Math.imul(multiplier, state) + increment) >>> 0;
      const sample = Math.fround(left[i] + heardRight + (state * toUnit * 2 - 1) * level);
      heard[i] = sample;
      ys += sample * sine[i];
      yc += sample * cosine[i];
    }
  }

  // Least-squares fit of p·sin + q·cos to the capture; the amplitude is hypot(p, q).
  const inPhase = (ys * cc - yc * sc) / det;
  const quadrature = (yc * ss - ys * sc) / det;
  amplitude = Math.sqrt(inPhase * inPhase + quadrature * quadrature);
  return amplitude > THRESHOLDS[op] ? 1 : 0;
}
