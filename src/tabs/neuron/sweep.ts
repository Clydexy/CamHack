// The thesis experiment: disturb the speakers' synchronisation and measure, on the same
// engine, how often a digital circuit and the analog classifier still give the right answer.
import { idealConfig, seededRandom, type AcousticBackend } from '../../engine/acoustic';
import { executeCircuit, type Circuit } from '../../engine/circuit';
import { channelConfig, infer, type PhaseModel, type Pilot } from './inference';
import type { Sample } from './testset';

// 'phase': a fixed error, the same number of degrees on every carrier.
// 'jitter': a random error, uniform within ±x, drawn once per capture.
// 'skew': a fixed time shift of the right speaker, x degrees at the gates' 1500 Hz carrier.
export type SweepKind = 'phase' | 'jitter' | 'skew';
export type CurveId = 'classifier' | 'multiplier';
export interface Point { x: number; y: number }
export interface SweepResult { classifier: Point[]; multiplier: Point[] }

export const SWEEP_KINDS: SweepKind[] = ['phase', 'jitter', 'skew'];
export const SWEEP_AXIS = Array.from({ length: 37 }, (_, i) => i * 5);
export const PRODUCT_COUNT = 100;

const disturbance = (kind: SweepKind, x: number) => kind === 'jitter' ? { phase: 0, jitter: x } : { phase: x, jitter: 0 };
const phaseModel = (kind: SweepKind): PhaseModel => kind === 'skew' ? 'delay' : 'per-carrier';

// The engine's generator returns nearly the same first number for neighbouring seeds, and
// that first number is the jitter. Spreading the seeds gives every capture its own draw.
export const spreadSeed = (index: number) => Math.imul(index + 1, 0x9e3779b1) >>> 0;

export function randomProducts(count = PRODUCT_COUNT, seed = 7): [number, number][] {
  const random = seededRandom(seed);
  return Array.from({ length: count }, () => [Math.floor(random() * 16), Math.floor(random() * 16)]);
}

// Fraction of test digits whose acoustic prediction equals the true label.
export async function classifierAccuracy(kind: SweepKind, x: number, samples: Sample[], pilot: Pilot, backend: AcousticBackend) {
  let correct = 0;
  for (let index = 0; index < samples.length; index++) {
    const config = channelConfig({ ...disturbance(kind, x), noise: 0, seed: spreadSeed(index) });
    const { prediction } = await infer(samples[index].pixels, config, pilot, backend, phaseModel(kind));
    if (prediction === samples[index].label) correct++;
  }
  return correct / samples.length;
}

// Fraction of products a × b that the acoustic multiplier gets right. Its gates all use one
// carrier, so the three kinds of sweep differ for it only in fixed error versus jitter.
export async function multiplierCorrectness(kind: SweepKind, x: number, products: [number, number][], circuit: Circuit, backend: AcousticBackend) {
  let correct = 0;
  for (let index = 0; index < products.length; index++) {
    const [a, b] = products[index];
    const config = { ...idealConfig, ...disturbance(kind, x), seed: spreadSeed(index) };
    if ((await executeCircuit(circuit, a, b, config, backend)).result === a * b) correct++;
  }
  return correct / products.length;
}

// Where a curve first falls through `level`, by linear interpolation between samples.
export function crossing(points: Point[], level = 0.5): number | null {
  for (let i = 1; i < points.length; i++) {
    const before = points[i - 1]; const after = points[i];
    if (before.y >= level && after.y < level) {
      return before.x + (before.y - level) / (before.y - after.y) * (after.x - before.x);
    }
  }
  return null;
}

export function insertPoint(points: Point[], point: Point): Point[] {
  return [...points.filter(existing => existing.x !== point.x), point].sort((a, b) => a.x - b.x);
}

// Midpoints of the segments where a curve jumps, so that a cliff is drawn as a cliff and
// located to a fraction of a degree instead of being smeared across one axis step.
export function cliffMidpoints(points: Point[], jump = 0.2, resolution = 0.4): number[] {
  const midpoints: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const before = points[i - 1]; const after = points[i];
    if (Math.abs(after.y - before.y) >= jump && after.x - before.x > resolution) midpoints.push((before.x + after.x) / 2);
  }
  return midpoints;
}
