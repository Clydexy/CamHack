// Tone synthesis and carrier fitting for capture windows that hold whole carrier cycles.
// With whole cycles the least-squares fit of engine/acoustic.ts reduces to two correlations,
// which is also what the hardware runner computes.
import { SAMPLE_RATE } from './model';

export interface ToneTable {
  frequency: number;
  sin: Float64Array;
  cos: Float64Array;
}

export const holdsWholeCycles = (frequency: number, sampleCount: number, sampleRate = SAMPLE_RATE) =>
  Number.isInteger(frequency * sampleCount / sampleRate);

export function toneTable(frequency: number, sampleCount: number, sampleRate = SAMPLE_RATE): ToneTable {
  if (!holdsWholeCycles(frequency, sampleCount, sampleRate)) {
    throw new Error(`${frequency} Hz does not hold whole cycles in ${sampleCount} samples`);
  }
  const omega = 2 * Math.PI * frequency / sampleRate;
  return {
    frequency,
    sin: Float64Array.from({ length: sampleCount }, (_, i) => Math.sin(omega * i)),
    cos: Float64Array.from({ length: sampleCount }, (_, i) => Math.cos(omega * i)),
  };
}

/** amplitude × sin(ωt + phase); the same samples as engine `encode`, without the trigonometry. */
export function encodeTone(table: ToneTable, amplitude: number, phase = 0): Float32Array {
  const count = table.sin.length;
  const samples = new Float32Array(count);
  if (amplitude === 0) return samples;
  const inPhase = amplitude * Math.cos(phase);
  const quadrature = amplitude * Math.sin(phase);
  for (let i = 0; i < count; i++) samples[i] = inPhase * table.sin[i] + quadrature * table.cos[i];
  return samples;
}

/** A fitted carrier: amplitude × sin(ωt + phase). */
export interface Phasor { amplitude: number; phase: number }

/** Fits the carrier of `table` to captured samples. Other whole-cycle carriers do not leak in. */
export function fitPhasor(samples: Float32Array, table: ToneTable): Phasor {
  const count = samples.length;
  let inPhase = 0;
  let quadrature = 0;
  for (let i = 0; i < count; i++) {
    inPhase += samples[i] * table.sin[i];
    quadrature += samples[i] * table.cos[i];
  }
  inPhase *= 2 / count;
  quadrature *= 2 / count;
  return { amplitude: Math.hypot(inPhase, quadrature), phase: Math.atan2(quadrature, inPhase) };
}

export const fitAmplitude = (samples: Float32Array, table: ToneTable) => fitPhasor(samples, table).amplitude;
