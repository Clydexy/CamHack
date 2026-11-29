import { describe, expect, it } from 'vitest';
import { acousticGate, encode, estimateAmplitude, idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import {
  addPhasors, fitPhasor, meanDirection, phaseBetween, polar, rotatePhasor, toRadians, unwrapDegrees, wrapDegrees,
} from './phasor';

const backend = new SimulatedAcousticBackend();

describe('fitPhasor', () => {
  it('reads the encoder\'s unit sine as the arrow (1, 0)', () => {
    const fit = fitPhasor(encode(1, idealConfig), idealConfig);
    expect(fit.valid).toBe(true);
    expect(fit.i).toBeCloseTo(1, 6);
    expect(fit.q).toBeCloseTo(0, 6);
    expect(fit.amplitude).toBeCloseTo(1, 6);
    expect(fit.phaseDeg).toBeCloseTo(0, 4);
    expect(fit.residual).toBeLessThan(1e-6);
  });

  it('recovers amplitude and phase at every quadrant', () => {
    for (const phaseDeg of [-170, -90, -31, 0, 45, 90, 133, 180]) {
      const fit = fitPhasor(encode(0.7, idealConfig, toRadians(phaseDeg)), idealConfig);
      expect(fit.amplitude).toBeCloseTo(0.7, 6);
      expect(wrapDegrees(fit.phaseDeg - phaseDeg)).toBeCloseTo(0, 4);
    }
  });

  it('handles a window that does not hold whole cycles', () => {
    const config = { ...idealConfig, sampleCount: 317, frequency: 1731 };
    const fit = fitPhasor(encode(1.7, config, 1.3), config);
    expect(fit.amplitude).toBeCloseTo(1.7, 5);
    expect(fit.phaseDeg).toBeCloseTo(1.3 * 180 / Math.PI, 3);
  });

  it('agrees with estimateAmplitude on a noisy capture', async () => {
    const config = { ...idealConfig, noise: 0.4, phase: 37, rightGain: 0.8 };
    const capture = await acousticGate('AND', [1, 1], config, backend);
    const fit = fitPhasor(capture.microphone, config);
    const reference = estimateAmplitude(capture.microphone, config);
    expect(fit.amplitude).toBeCloseTo(reference.amplitude, 9);
    expect(fit.residual).toBeCloseTo(reference.residual, 9);
  });

  it('ignores other carriers on the same grid', () => {
    const config = { ...idealConfig, sampleCount: 9600, frequency: 2200 };
    const other = encode(0.9, { ...config, frequency: 2205 }, 0.4);
    const mixed = encode(0.5, config, toRadians(60)).map((sample, n) => sample + other[n]);
    const fit = fitPhasor(mixed, config);
    expect(fit.amplitude).toBeCloseTo(0.5, 5);
    expect(fit.phaseDeg).toBeCloseTo(60, 3);
  });

  it('reports silence as a valid zero-length arrow', () => {
    const fit = fitPhasor(new Float32Array(256), idealConfig);
    expect(fit).toMatchObject({ valid: true, amplitude: 0, phaseDeg: 0 });
  });

  it('rejects captures it cannot fit', () => {
    expect(fitPhasor(new Float32Array(3), idealConfig).valid).toBe(false);
    expect(fitPhasor(new Float32Array(256).fill(NaN), idealConfig).valid).toBe(false);
    expect(fitPhasor(encode(1, idealConfig), { frequency: 30000, sampleRate: 48000 }).valid).toBe(false);
    expect(fitPhasor(encode(1, idealConfig), { frequency: 0, sampleRate: 48000 }).valid).toBe(false);
  });
});

describe('phasors of a simulated gate', () => {
  it('the microphone arrow is the left arrow plus the right arrow', async () => {
    const config = { ...idealConfig, phase: 70, leftGain: 0.9, rightGain: 0.6 };
    const capture = await acousticGate('OR', [1, 1], config, backend);
    const sum = addPhasors(fitPhasor(capture.left, config), fitPhasor(capture.right, config));
    const microphone = fitPhasor(capture.microphone, config);
    expect(microphone.i).toBeCloseTo(sum.i, 5);
    expect(microphone.q).toBeCloseTo(sum.q, 5);
  });

  it('a phase error rotates the right arrow by that angle', async () => {
    for (const phase of [0, 30, 125, 250]) {
      const config = { ...idealConfig, phase };
      const capture = await acousticGate('AND', [1, 1], config, backend);
      expect(phaseBetween(fitPhasor(capture.right, config), fitPhasor(capture.left, config))).toBeCloseTo(wrapDegrees(phase), 1);
    }
  });

  it('XOR and NOT drive the right speaker half a cycle late', async () => {
    const xor = await acousticGate('XOR', [1, 1], idealConfig, backend);
    expect(Math.abs(fitPhasor(xor.right, idealConfig).phaseDeg)).toBeCloseTo(180, 3);
    expect(fitPhasor(xor.microphone, idealConfig).amplitude).toBeLessThan(1e-6);
    const not = await acousticGate('NOT', [0], idealConfig, backend);
    expect(fitPhasor(not.left, idealConfig).amplitude).toBe(0);
    expect(fitPhasor(not.right, idealConfig).i).toBeCloseTo(-1, 5);
  });
});

describe('angle helpers', () => {
  it('wraps into (-180, 180]', () => {
    expect(wrapDegrees(190)).toBe(-170);
    expect(wrapDegrees(-190)).toBe(170);
    expect(wrapDegrees(180)).toBe(180);
    expect(wrapDegrees(-180)).toBe(180);
    expect(wrapDegrees(720)).toBe(0);
  });

  it('rotates and builds phasors from polar form', () => {
    const rotated = rotatePhasor(polar(2, 30), 60);
    expect(rotated.i).toBeCloseTo(0, 9);
    expect(rotated.q).toBeCloseTo(2, 9);
  });

  it('averages directions across the ±180° seam', () => {
    expect(Math.abs(meanDirection([polar(1, 170), polar(5, -170)])!)).toBeCloseTo(180, 6);
    expect(meanDirection([polar(1, 10), polar(0.1, 30)])).toBeCloseTo(20, 6);
    expect(meanDirection([])).toBeNull();
    expect(meanDirection([polar(1, 0), polar(1, 180)])).toBeNull();
  });

  it('unwraps a drift that passes 360°', () => {
    expect(unwrapDegrees([330, 345, 0, 15, 30])).toEqual([330, 345, 360, 375, 390]);
    expect(unwrapDegrees([15, 0, 345])).toEqual([15, 0, -15]);
    expect(unwrapDegrees([])).toEqual([]);
  });
});
