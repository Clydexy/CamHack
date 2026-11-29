import { describe, expect, it } from 'vitest';
import { estimateAmplitude, SimulatedAcousticBackend } from '../../engine/acoustic';
import { CARRIERS, fitCarrier, renderChord, SAMPLE_RATE, WINDOW } from './carriers';
import { DRIVE_GAIN, mixDrives } from './drives';
import { capturePilot, channelConfig, DELAY_REFERENCE, infer, phaseErrorOf, QUIET, transmitChords } from './inference';
import { argmax, CLASS_COUNT, glyphs, model, PIXEL_COUNT, training } from './model';
import { referencePrediction, referenceScores } from './reference';
import { testset } from './testset';

const backend = new SimulatedAcousticBackend();
const quiet = channelConfig(QUIET);
const peak = (samples: Float32Array) => samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

describe('carriers', () => {
  it('gives every class its own carrier with whole cycles in the window', () => {
    expect(new Set(CARRIERS).size).toBe(CLASS_COUNT);
    for (const frequency of CARRIERS) expect(Number.isInteger(frequency * WINDOW / SAMPLE_RATE)).toBe(true);
  });

  it('fits each carrier of a noisy chord exactly as the engine does', async () => {
    const levels = CARRIERS.map((_, k) => 0.02 + 0.005 * k);
    const { microphone } = await backend.transmit(renderChord(levels), renderChord(levels.map(level => level / 3), 1.1), { ...quiet, noise: 0.2 });
    CARRIERS.forEach((frequency, k) => {
      const { inPhase, quadrature } = fitCarrier(microphone, k);
      const engine = estimateAmplitude(microphone, { frequency, sampleRate: SAMPLE_RATE });
      expect(Math.hypot(inPhase, quadrature)).toBeCloseTo(engine.amplitude, 6);
    });
  });

  it('inverts a chord exactly at 180°', () => {
    const levels = CARRIERS.map((_, k) => 0.01 * (k + 1));
    const chord = renderChord(levels); const inverted = renderChord(levels, Math.PI);
    expect(peak(chord.map((value, i) => value + inverted[i]))).toBe(0);
  });
});

describe('speaker drives', () => {
  it('are never negative and differ by the reference score', () => {
    for (const { pixels } of testset.slice(0, 40)) {
      const { excitation, inhibition } = mixDrives(pixels);
      const reference = referenceScores(pixels);
      for (let k = 0; k < CLASS_COUNT; k++) {
        expect(excitation[k]).toBeGreaterThanOrEqual(0);
        expect(inhibition[k]).toBeGreaterThanOrEqual(0);
        expect(excitation[k] - inhibition[k]).toBeCloseTo(reference[k], 9);
      }
    }
  });

  it('cannot clip, even with every pixel fully lit', () => {
    const { excitation, inhibition } = mixDrives(new Float32Array(PIXEL_COUNT).fill(1));
    for (const drive of [excitation, inhibition]) {
      const levels = drive.map(value => value * DRIVE_GAIN);
      expect(levels.reduce((sum, level) => sum + level, 0)).toBeLessThanOrEqual(1 + 1e-9);
      expect(peak(renderChord(levels))).toBeLessThanOrEqual(1);
    }
  });
});

describe('acoustic inference in perfect synchronisation', () => {
  it('reproduces every dot product and prediction of the held-out set', async () => {
    const pilot = await capturePilot(backend);
    let worst = 0; let correct = 0;
    for (const { pixels, label } of testset) {
      const { scores, prediction } = await infer(pixels, quiet, pilot, backend);
      const reference = referenceScores(pixels);
      scores.forEach((score, k) => { worst = Math.max(worst, Math.abs(score - reference[k])); });
      expect(prediction).toBe(argmax(reference));
      if (prediction === label) correct++;
    }
    expect(worst).toBeLessThan(1e-3);
    expect(correct / testset.length).toBeCloseTo(training.testAccuracy, 4);
    expect(training.testAccuracy).toBeGreaterThan(0.85);
    expect(training.testAccuracy).toBeLessThan(0.98);
  });

  it('recognises the ten glyph presets', async () => {
    const pilot = await capturePilot(backend);
    for (let digit = 0; digit < CLASS_COUNT; digit++) {
      expect((await infer(glyphs[digit], quiet, pilot, backend)).prediction).toBe(digit);
    }
  });

  it('reads the sign of a score from the phase', async () => {
    const pilot = await capturePilot(backend);
    // A blank pad leaves only the class biases, which have both signs.
    const { scores } = await infer(new Float32Array(PIXEL_COUNT), quiet, pilot, backend);
    expect(model.bias.some(value => value < -1) && model.bias.some(value => value > 1)).toBe(true);
    scores.forEach((score, k) => expect(score).toBeCloseTo(model.bias[k], 3));
  });

  it('is unaffected by a latency the pilot has also been through', async () => {
    const late = { ...quiet, leftDelay: 0.00131, rightDelay: 0.00131 };
    const pilot = await capturePilot(backend, late);
    const { scores } = await infer(glyphs[4], late, pilot, backend);
    referenceScores(glyphs[4]).forEach((reference, k) => expect(scores[k]).toBeCloseTo(reference, 2));
  });
});

describe('disturbed channel', () => {
  const excitation = CARRIERS.map((_, k) => 0.03 + 0.002 * k);
  const inhibition = CARRIERS.map((_, k) => 0.05 - 0.002 * k);

  it('turns subtraction into addition when every carrier is 180° out', async () => {
    const pilot = await capturePilot(backend);
    const { scores, drives } = await infer(glyphs[8], channelConfig({ ...QUIET, phase: 180 }), pilot, backend);
    scores.forEach((score, k) => expect(score).toBeCloseTo(drives.excitation[k] + drives.inhibition[k], 3));
  });

  it('applies the per-carrier error as the engine applies phase to a gate on that carrier', async () => {
    const error = { ...quiet, phase: 50, jitter: 35, seed: 99 };
    const perCarrier = await transmitChords(excitation, inhibition, error, backend, 'per-carrier');
    for (let k = 0; k < CLASS_COUNT; k++) {
      // The engine's phase and jitter are exact at config.frequency, so tune it to carrier k.
      const engine = await transmitChords(excitation, inhibition, { ...error, frequency: CARRIERS[k] }, backend, 'delay');
      const ours = fitCarrier(perCarrier.microphone, k); const theirs = fitCarrier(engine.microphone, k);
      // The engine's fractional delay interpolates linearly, which costs up to 3% at 3.5 kHz.
      expect(Math.hypot(ours.inPhase - theirs.inPhase, ours.quadrature - theirs.quadrature)).toBeLessThan(0.03 * inhibition[k]);
    }
  });

  it('scales a time shift with carrier frequency in the delay model', async () => {
    const pilot = await capturePilot(backend);
    const phase = 40;
    const { scores, drives } = await infer(glyphs[2], channelConfig({ ...QUIET, phase }), pilot, backend, 'delay');
    scores.forEach((score, k) => {
      const atCarrier = phase * CARRIERS[k] / DELAY_REFERENCE * Math.PI / 180;
      const expected = drives.excitation[k] - drives.inhibition[k] * Math.cos(atCarrier);
      expect(Math.abs(score - expected)).toBeLessThan(0.03 * drives.inhibition[k] + 1e-3);
    });
  });

  it('draws jitter within its bounds, differently for different seeds', () => {
    const draws = Array.from({ length: 200 }, (_, seed) => phaseErrorOf({ phase: 10, jitter: 30, seed: Math.imul(seed + 1, 0x9e3779b1) >>> 0 }));
    expect(Math.min(...draws)).toBeGreaterThanOrEqual(-20);
    expect(Math.max(...draws)).toBeLessThanOrEqual(40);
    expect(Math.max(...draws) - Math.min(...draws)).toBeGreaterThan(50);
  });

  it('is reproducible for a seed and wobbles between seeds when noisy', async () => {
    const pilot = await capturePilot(backend);
    const noisy = (seed: number) => infer(glyphs[7], channelConfig({ phase: 0, jitter: 0, noise: 0.5, seed }), pilot, backend);
    const [first, again, other] = [await noisy(5), await noisy(5), await noisy(123456789)];
    expect(again.scores).toEqual(first.scores);
    expect(other.scores).not.toEqual(first.scores);
    // Noise of 0.5 full scale moves a score by about 0.6 (one standard deviation).
    const offset = Math.abs(first.scores[7] - referenceScores(glyphs[7])[7]);
    expect(offset).toBeGreaterThan(1e-3);
    expect(offset).toBeLessThan(3);
    expect(referencePrediction(glyphs[7])).toBe(7);
  });
});
