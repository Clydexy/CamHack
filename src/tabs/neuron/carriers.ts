// One carrier per class, all inside one capture window. On the 5 Hz grid every carrier
// completes whole cycles in the window, so each can be read without hearing the others.
import { idealConfig } from '../../engine/acoustic';
import { gridWindow, pentatonic } from '../../shared/music';
import { CLASS_COUNT } from './model';

export const SAMPLE_RATE = idealConfig.sampleRate;
export const WINDOW = gridWindow(SAMPLE_RATE);
export const CARRIERS = pentatonic('C6', CLASS_COUNT);

function table(wave: (angle: number) => number): Float32Array[] {
  return CARRIERS.map(frequency => Float32Array.from(
    { length: WINDOW }, (_, i) => wave(2 * Math.PI * frequency * i / SAMPLE_RATE)));
}
const SINE = table(Math.sin);
const COSINE = table(Math.cos);

// A speaker buffer: carrier k at amplitudes[k], every carrier advanced by `phase` radians.
// A chord at phase π is the exact negative of the chord at phase 0.
export function renderChord(amplitudes: ArrayLike<number>, phase = 0): Float32Array {
  const samples = new Float32Array(WINDOW);
  const alongSine = Math.cos(phase);
  const alongCosine = Math.abs(Math.sin(phase)) < 1e-12 ? 0 : Math.sin(phase);
  for (let k = 0; k < CARRIERS.length; k++) {
    const a = amplitudes[k] * alongSine; const b = amplitudes[k] * alongCosine;
    const sine = SINE[k]; const cosine = COSINE[k];
    if (b === 0) { for (let i = 0; i < WINDOW; i++) samples[i] += a * sine[i]; }
    else { for (let i = 0; i < WINDOW; i++) samples[i] += a * sine[i] + b * cosine[i]; }
  }
  return samples;
}

export interface Phasor { inPhase: number; quadrature: number }

// Fits carrier k to the capture: amplitude of its sine part (in phase with a speaker that
// plays sin) and of its cosine part. For a whole-cycle window this is the same least-squares
// fit as the engine's estimateAmplitude, which reports only hypot(inPhase, quadrature).
export function fitCarrier(samples: Float32Array, k: number): Phasor {
  const sine = SINE[k]; const cosine = COSINE[k];
  let inPhase = 0; let quadrature = 0;
  for (let i = 0; i < WINDOW; i++) {
    inPhase += samples[i] * sine[i];
    quadrature += samples[i] * cosine[i];
  }
  return { inPhase: 2 * inPhase / WINDOW, quadrature: 2 * quadrature / WINDOW };
}
