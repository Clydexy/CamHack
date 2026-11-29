import { describe, expect, it } from 'vitest';
import type { ToolEvent } from '../../shared/bridge';
import { CARRIERS } from './carriers';
import { failedRun, latestPrediction, latestScores, NO_RUN, reduceEvent, runnerParams } from './hardware';
import { glyphs } from './model';
import { referenceScores } from './reference';

// Printed by `python3 -B tools/feature_neuron.py --simulate` for glyph 3 (calibration detail trimmed).
const EVENTS: ToolEvent[] = [
  {"event": "calibrating"},
  {"event": "calibrated", "captures": 3, "seconds": 2.048, "gain": 0.0013, "carriers": [{"digit": 0, "frequency": 1045}, {"digit": 1, "frequency": 1175}, {"digit": 2, "frequency": 1320}, {"digit": 3, "frequency": 1570}, {"digit": 4, "frequency": 1760}, {"digit": 5, "frequency": 2095}, {"digit": 6, "frequency": 2350}, {"digit": 7, "frequency": 2635}, {"digit": 8, "frequency": 3135}, {"digit": 9, "frequency": 3520}]},
  {"event": "capture", "index": 0, "scores": [-1.3826, -2.0625, 0.0729, 4.2197, -2.0824, -0.3852, -1.2018, -0.5356, 2.3769, 0.9812], "prediction": 3},
  {"event": "capture", "index": 1, "scores": [-1.386, -2.0581, 0.0751, 4.216, -2.0853, -0.3842, -1.2012, -0.5367, 2.3749, 0.978], "prediction": 3},
  {"event": "capture", "index": 2, "scores": [-1.3847, -2.0564, 0.0749, 4.2218, -2.083, -0.3873, -1.2036, -0.538, 2.381, 0.9841], "prediction": 3},
  {"event": "complete", "scores": [-1.3847, -2.0581, 0.0749, 4.2197, -2.083, -0.3852, -1.2018, -0.5367, 2.3769, 0.9812], "prediction": 3, "reference": [-1.3818, -2.0612, 0.0759, 4.2163, -2.0819, -0.387, -1.2019, -0.5349, 2.3771, 0.9792], "reference_prediction": 3, "matches_reference": true, "captures": 3, "simulated": true},
];

describe('hardware run', () => {
  it('uses the carriers the runner hard-codes', () => {
    expect(CARRIERS).toEqual([1045, 1175, 1320, 1570, 1760, 2095, 2350, 2635, 3135, 3520]);
  });

  it('asks for the pad as 64 brightnesses', () => {
    const { pixels, captures } = runnerParams(glyphs[3]);
    expect(pixels).toHaveLength(64);
    expect(pixels.every(value => value >= 0 && value <= 1)).toBe(true);
    expect(captures).toBeGreaterThan(0);
  });

  it('follows a run from calibration to the final scores', () => {
    const states = EVENTS.reduce((history, event) => [...history, reduceEvent(history.at(-1)!, event)], [NO_RUN]);
    expect(states.map(state => state.status)).toEqual(['idle', 'calibrating', 'listening', 'listening', 'listening', 'listening', 'done']);
    const final = states.at(-1)!;
    expect(final.simulated).toBe(true);
    expect(final.readings).toHaveLength(4);
    expect(latestPrediction(final)).toBe(3);
    // The synthetic room is nearly ideal, so the runner's scores are the tab's dot products.
    referenceScores(glyphs[3]).forEach((score, k) => expect(latestScores(final)![k]).toBeCloseTo(score, 1));
  });

  it('fails instead of showing scores it cannot trust', () => {
    const listening = reduceEvent(reduceEvent(NO_RUN, EVENTS[0]), EVENTS[1]);
    expect(reduceEvent(listening, { event: 'capture', scores: [1, 2, 3] }).status).toBe('failed');
    expect(reduceEvent(listening, { event: 'capture', scores: new Array(10).fill('x') }).status).toBe('failed');
    const otherCarriers = { event: 'calibrated', captures: 3, carriers: CARRIERS.map(frequency => ({ frequency: frequency + 5 })) };
    expect(reduceEvent(NO_RUN, otherCarriers)).toEqual(failedRun('The runner and this tab disagree about the carriers.'));
    expect(reduceEvent(listening, { event: 'something-new' })).toBe(listening);
  });
});
