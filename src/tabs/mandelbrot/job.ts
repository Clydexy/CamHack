// What one render is, and how each pixel of it is computed. The worker and the pixel inspector
// both go through `renderPixel`, so a pixel can be replayed bit for bit on its own.
import { fixedFormat, referenceEscape, referenceStep, toWord, type FixedFormat } from './fixedPoint';
import { iteratePixel, type AcousticExecutor, type IterationCircuit, type OrbitPoint } from './iteration';
import type { Air } from './waveGate';

/** The part of the complex plane shown: its centre and the width the image spans. */
export interface View { centerX: number; centerY: number; span: number }

/** Speaker disturbance for a render. `drift` is extra phase error gained from first pixel to last. */
export interface Disturbance { phase: number; drift: number; jitter: number; noise: number }

export interface RenderJob {
  id: number;
  width: number;
  height: number;
  /** Word size of the fixed-point format. */
  bits: number;
  /** Iteration limit. */
  limit: number;
  view: View;
  disturbance: Disturbance;
  seed: number;
}

export const pixelCount = (job: RenderJob) => job.width * job.height;

/** c for a pixel, as fixed-point words. Pixels are numbered in scanline order. */
export function pixelConstant(job: RenderJob, format: FixedFormat, index: number): { cx: number; cy: number } {
  const step = job.view.span / job.width;
  const column = index % job.width, row = Math.floor(index / job.width);
  return {
    cx: toWord(format, job.view.centerX + (column + 0.5 - job.width / 2) * step),
    cy: toWord(format, job.view.centerY - (row + 0.5 - job.height / 2) * step),
  };
}

/** The air while a pixel is computed: the phase error drifts linearly along the scan. */
export function pixelAir(job: RenderJob, index: number): Air {
  const { phase, drift, jitter, noise } = job.disturbance;
  const progress = pixelCount(job) > 1 ? index / (pixelCount(job) - 1) : 0;
  return { phase: phase + drift * progress, jitter, noise };
}

/** A well-mixed seed per pixel, so pixels are independent of the order they are rendered in. */
export function pixelSeed(job: RenderJob, index: number): number {
  let h = (job.seed ^ Math.imul(index + 1, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) | 0;
}

/** Plays every gate of one pixel and returns the iterations its orbit survived. */
export function renderPixel(job: RenderJob, circuit: IterationCircuit, executor: AcousticExecutor,
  wires: Uint8Array, index: number, orbit?: OrbitPoint[]): number {
  const { cx, cy } = pixelConstant(job, circuit.format, index);
  executor.tune(pixelAir(job, index));
  executor.reseed(pixelSeed(job, index));
  return iteratePixel(circuit, executor, wires, cx, cy, job.limit, orbit);
}

/** The whole image by plain digital arithmetic. Comparison only. */
export function referenceImage(job: RenderJob): Uint16Array {
  const format = fixedFormat(job.bits);
  return Uint16Array.from({ length: pixelCount(job) }, (_, index) => {
    const { cx, cy } = pixelConstant(job, format, index);
    return referenceEscape(format, cx, cy, job.limit);
  });
}

/** z before each step of the reference orbit of a pixel, ending where it escapes. */
export function referenceOrbit(job: RenderJob, index: number): { x: number; y: number }[] {
  const format = fixedFormat(job.bits);
  const { cx, cy } = pixelConstant(job, format, index);
  const orbit: { x: number; y: number }[] = [];
  let x = cx, y = cy;
  for (let i = 0; i < job.limit; i++) {
    orbit.push({ x, y });
    const step = referenceStep(format, x, y, cx, cy);
    if (step.escaped) break;
    x = step.x; y = step.y;
  }
  return orbit;
}
