import { describe, expect, it } from 'vitest';
import { fixedFormat, toNumber } from './fixedPoint';
import { formatComplex, formatCount, formatDuration } from './format';
import { inspectPixel } from './inspect';
import { AcousticExecutor, buildIteration, newWires } from './iteration';
import { pixelAir, pixelConstant, pixelCount, pixelSeed, referenceImage, referenceOrbit, renderPixel, type RenderJob } from './job';
import { buildPalette, paintCounts, UNRENDERED } from './palette';
import { createJob, DEFAULT_SETTINGS, PRESETS, VIEWS } from './settings';

const job = (change: Partial<RenderJob> = {}): RenderJob => ({
  id: 1, width: 24, height: 18, bits: 10, limit: 20, view: VIEWS.whole.view,
  disturbance: { phase: 0, drift: 0, jitter: 0, noise: 0 }, seed: 99, ...change,
});

function renderAll(target: RenderJob) {
  const circuit = buildIteration(fixedFormat(target.bits));
  const executor = new AcousticExecutor();
  const wires = newWires(circuit.net);
  const counts = Uint16Array.from({ length: pixelCount(target) }, (_, index) => renderPixel(target, circuit, executor, wires, index));
  return { counts, executor };
}

describe('render job', () => {
  it('maps pixels onto the view, top-left first', () => {
    const target = job();
    const format = fixedFormat(target.bits);
    const first = pixelConstant(target, format, 0), last = pixelConstant(target, format, pixelCount(target) - 1);
    const step = 3.2 / 24;
    expect(toNumber(format, first.cx)).toBeCloseTo(-0.7 - 1.6 + step / 2, 1);
    expect(toNumber(format, first.cy)).toBeCloseTo(9 * step - step / 2, 1);
    expect(last.cy).toBe(-first.cy);
    expect(last.cx).toBeGreaterThan(first.cx);
  });

  it('drifts the phase error linearly along the scan', () => {
    const target = job({ disturbance: { phase: 5, drift: 40, jitter: 2, noise: 0.1 } });
    expect(pixelAir(target, 0)).toEqual({ phase: 5, jitter: 2, noise: 0.1 });
    expect(pixelAir(target, pixelCount(target) - 1).phase).toBe(45);
    expect(pixelAir(target, (pixelCount(target) - 1) / 2).phase).toBe(25);
  });

  it('seeds every pixel differently', () => {
    const seeds = new Set(Array.from({ length: 5000 }, (_, index) => pixelSeed(job(), index)));
    expect(seeds.size).toBe(5000);
    expect(pixelSeed(job({ seed: 100 }), 7)).not.toBe(pixelSeed(job(), 7));
  });

  it('renders the reference picture exactly when the speakers are in sync', () => {
    const target = job();
    const { counts, executor } = renderAll(target);
    const reference = referenceImage(target);
    expect(Array.from(counts)).toEqual(Array.from(reference));
    expect(executor.errors).toBe(0);
    // The picture has both an inside and an outside, and is symmetric about the real axis.
    expect(reference.filter(count => count === target.limit).length).toBeGreaterThan(20);
    expect(reference.filter(count => count < 3).length).toBeGreaterThan(20);
    for (let column = 0; column < target.width; column++) {
      expect(reference[column]).toBe(reference[(target.height - 1) * target.width + column]);
    }
  });

  it('corrupts the picture out of sync, the same way every time', () => {
    const target = job({ disturbance: { phase: 20, drift: 0, jitter: 8, noise: 0.4 } });
    const first = renderAll(target), second = renderAll(target);
    const reference = referenceImage(target);
    expect(first.executor.errors).toBeGreaterThan(0);
    expect(first.counts.filter((count, index) => count !== reference[index]).length).toBeGreaterThan(5);
    expect(Array.from(second.counts)).toEqual(Array.from(first.counts));
    expect(second.executor.errors).toBe(first.executor.errors);
  });

  it('breaks down only where the drift has grown', () => {
    const target = job({ disturbance: { phase: 0, drift: 60, jitter: 0, noise: 0 } });
    const { counts } = renderAll(target);
    const reference = referenceImage(target);
    const wrongRows = new Set<number>();
    counts.forEach((count, index) => { if (count !== reference[index]) wrongRows.add(Math.floor(index / target.width)); });
    // XOR first misreads near 29°, which this scan reaches just before its half-way row.
    expect(Math.min(...wrongRows)).toBeGreaterThanOrEqual(8);
    expect(Math.min(...wrongRows)).toBeLessThanOrEqual(9);
    expect(wrongRows.has(target.height - 1)).toBe(true);
  });

  it('builds jobs from settings and offers a perfectly synchronised preset', () => {
    const made = createJob(DEFAULT_SETTINGS);
    expect([made.width, made.height, made.bits, made.limit]).toEqual([160, 120, 12, 32]);
    expect(createJob(DEFAULT_SETTINGS).id).toBe(made.id + 1);
    expect(PRESETS[0].disturbance).toEqual({ phase: 0, drift: 0, jitter: 0, noise: 0 });
  });
});

describe('pixel inspector', () => {
  it('agrees with the reference orbit in sync', () => {
    const target = job();
    for (const index of [0, 100, 205, 228, 431]) {
      const inspection = inspectPixel(target, index);
      expect(inspection.acoustic.map(({ x, y }) => ({ x, y }))).toEqual(referenceOrbit(target, index));
      expect(inspection.acousticCount).toBe(referenceImage(target)[index]);
      expect(inspection.referenceCount).toBe(inspection.acousticCount);
      expect([inspection.errors, inspection.firstMisread, inspection.divergedAt]).toEqual([0, null, null]);
      const steps = Math.min(inspection.acousticCount + 1, target.limit);
      expect(inspection.acoustic).toHaveLength(steps);
      // Every step but an escaping last one plays the whole circuit.
      expect(inspection.gates).toBeLessThanOrEqual(steps * inspection.gatesPerIteration);
      expect(inspection.gates).toBeGreaterThan((steps - 1) * inspection.gatesPerIteration);
    }
  });

  it('replays exactly the pixel the renderer produced, and finds where it went wrong', () => {
    const target = job({ disturbance: { phase: 20, drift: 0, jitter: 8, noise: 0.4 } });
    const { counts } = renderAll(target);
    const reference = referenceImage(target);
    let diverged = 0;
    for (let index = 0; index < pixelCount(target); index++) {
      const inspection = inspectPixel(target, index);
      expect(inspection.acousticCount).toBe(counts[index]);
      if (inspection.acousticCount !== reference[index]) expect(inspection.divergedAt).not.toBeNull();
      if (inspection.divergedAt === null) continue;
      diverged++;
      // An orbit can only leave the reference at or after the step with the first misread gate.
      expect(inspection.firstMisread).not.toBeNull();
      expect(inspection.firstMisread!.iteration).toBeLessThanOrEqual(inspection.divergedAt);
      expect(inspection.firstMisread!.block).not.toBe('');
      expect(['AND', 'OR', 'XOR', 'NOT']).toContain(inspection.firstMisread!.type);
    }
    expect(diverged).toBeGreaterThan(5);
  });
});

describe('painting and formatting', () => {
  it('gives every escape count a colour and marks differences', () => {
    const palette = buildPalette(32);
    expect(palette).toHaveLength(33);
    expect(new Set(palette).size).toBeGreaterThan(30);
    expect(palette.every(colour => colour >>> 24 === 0xff)).toBe(true);
    const counts = Uint16Array.from([0, 5, 32, UNRENDERED]);
    const pixels = new Uint32Array(4);
    paintCounts(pixels, counts, palette);
    expect([pixels[0], pixels[1], pixels[2]]).toEqual([palette[0], palette[5], palette[32]]);
    expect(palette).not.toContain(pixels[3]);
    const compared = new Uint32Array(4);
    paintCounts(compared, counts, palette, Uint16Array.from([0, 6, 32, 9]));
    expect(compared[0]).toBe(pixels[0]);
    expect(compared[1]).not.toBe(pixels[1]);
    expect(compared[2]).toBe(pixels[2]);
    expect(compared[3]).toBe(pixels[3]);
  });

  it('formats counts, durations and complex numbers', () => {
    expect([formatCount(950), formatCount(1234567), formatCount(2.9e8)]).toEqual(['950', '1.23 M', '290 M']);
    expect(formatDuration(30)).toBe('30 seconds');
    expect(formatDuration(5400)).toBe('1.5 hours');
    expect(formatDuration(66 * 86400)).toBe('66 days');
    expect(formatDuration(4.7 * 365.25 * 86400)).toBe('4.7 years');
    expect(formatDuration(365.25 * 86400)).toBe('1.0 year');
    const format = fixedFormat(12);
    expect(formatComplex(format, -192, 64)).toBe('−0.750 + 0.250i');
    expect(formatComplex(format, 256, -128)).toBe('1.000 − 0.500i');
  });
});
