import { describe, expect, it } from 'vitest';
import { encode, estimateAmplitude, idealConfig } from '../../engine/acoustic';
import { gridWindow } from '../../shared/music';
import { CARRIERS, SAMPLE_RATE, WINDOW } from './model';
import { mixSeed, uniform } from './random';
import { encodeTone, fitPhasor, holdsWholeCycles, toneTable } from './signal';

const maxDifference = (a: Float32Array, b: Float32Array) => a.reduce((worst, value, i) => Math.max(worst, Math.abs(value - b[i])), 0);

describe('carriers and windows', () => {
  it('every carrier holds whole cycles in the fast window and in the hardware window', () => {
    for (const frequency of CARRIERS) {
      expect(holdsWholeCycles(frequency, WINDOW)).toBe(true);
      expect(holdsWholeCycles(frequency, gridWindow(SAMPLE_RATE))).toBe(true);
    }
  });
  it('refuses a carrier that would leak into its neighbours', () => {
    expect(holdsWholeCycles(2250, WINDOW)).toBe(false);
    expect(() => toneTable(2250, WINDOW)).toThrow(/whole cycles/);
  });
});

describe('tone synthesis', () => {
  it('produces the engine encoder’s samples', () => {
    for (const frequency of CARRIERS) for (const phase of [0, Math.PI, 0.7, -2.1]) {
      const config = { ...idealConfig, frequency, sampleCount: WINDOW };
      expect(maxDifference(encodeTone(toneTable(frequency, WINDOW), 1, phase), encode(1, config, phase))).toBeLessThan(1e-6);
    }
  });
  it('encodes bit 0 as silence', () => {
    expect(encodeTone(toneTable(2200, WINDOW), 0).every(sample => sample === 0)).toBe(true);
  });
});

describe('carrier fit', () => {
  it('recovers amplitude and phase', () => {
    const table = toneTable(2200, WINDOW);
    const fit = fitPhasor(encodeTone(table, 1.7, 1.3), table);
    expect(fit.amplitude).toBeCloseTo(1.7, 5);
    expect(fit.phase).toBeCloseTo(1.3, 5);
  });
  it('agrees with the engine’s least-squares estimator on a noisy three-tone capture', () => {
    const random = uniform(mixSeed(5));
    const tables = CARRIERS.map(frequency => toneTable(frequency, WINDOW));
    const capture = new Float32Array(WINDOW);
    tables.forEach((table, k) => encodeTone(table, 0.4 + k, k).forEach((sample, i) => { capture[i] += sample; }));
    for (let i = 0; i < WINDOW; i++) capture[i] += random() - 0.5;
    for (const table of tables) {
      const engine = estimateAmplitude(capture, { frequency: table.frequency, sampleRate: SAMPLE_RATE });
      expect(fitPhasor(capture, table).amplitude).toBeCloseTo(engine.amplitude, 5);
    }
  });
  it('does not hear the other carriers', () => {
    const [a, b, c] = CARRIERS.map(frequency => toneTable(frequency, WINDOW));
    const others = encodeTone(b, 1, 0.4).map((sample, i) => sample + encodeTone(c, 1, 2)[i]);
    expect(fitPhasor(others, a).amplitude).toBeLessThan(1e-6);
  });
});

describe('seed mixing', () => {
  it('spreads neighbouring keys over the whole range', () => {
    const draws = Array.from({ length: 64 }, (_, gate) => mixSeed(1, gate) / 2 ** 32);
    const mean = draws.reduce((total, draw) => total + draw, 0) / draws.length;
    const steps = draws.slice(1).map((draw, i) => Math.abs(draw - draws[i]));
    expect(new Set(draws).size).toBe(64);
    expect(mean).toBeGreaterThan(0.35);
    expect(mean).toBeLessThan(0.65);
    // Consecutive raw seeds would move the backend's first draw by 0.0004; mixed ones jump around.
    expect(steps.reduce((total, step) => total + step, 0) / steps.length).toBeGreaterThan(0.2);
  });
});
