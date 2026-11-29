// State of a run on real speakers, built from the JSON lines tools/feature_neuron.py prints.
import type { ToolEvent } from '../../shared/bridge';
import { CARRIERS } from './carriers';
import { argmax, CLASS_COUNT } from './model';

export interface HardwareRun {
  status: 'idle' | 'calibrating' | 'listening' | 'done' | 'failed';
  // Scores of each chord heard so far, then (when done) their per-class median last.
  readings: number[][];
  expected: number;
  simulated: boolean;
  message?: string;
}

export const NO_RUN: HardwareRun = { status: 'idle', readings: [], expected: 0, simulated: false };
export const CAPTURES_PER_RUN = 3;

export const failedRun = (message: string): HardwareRun => ({ ...NO_RUN, status: 'failed', message });

// What the runner is asked to play: the pad, rounded to keep the request short.
export function runnerParams(pixels: ArrayLike<number>) {
  return { pixels: Array.from(pixels, value => Math.round(value * 1000) / 1000), captures: CAPTURES_PER_RUN };
}

function scoresOf(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== CLASS_COUNT || !value.every(score => typeof score === 'number' && Number.isFinite(score))) {
    throw new Error('The runner sent scores this tab cannot read.');
  }
  return value as number[];
}

export function reduceEvent(run: HardwareRun, event: ToolEvent): HardwareRun {
  try {
    switch (event.event) {
      case 'calibrating':
        return { ...NO_RUN, status: 'calibrating' };
      case 'calibrated': {
        const carriers = event.carriers as { frequency: number }[];
        // The scores are per carrier; a runner on other carriers would be read as other digits.
        if (!Array.isArray(carriers) || carriers.some((carrier, k) => carrier.frequency !== CARRIERS[k])) {
          throw new Error('The runner and this tab disagree about the carriers.');
        }
        return { ...run, status: 'listening', expected: Number(event.captures) };
      }
      case 'capture':
        return { ...run, readings: [...run.readings, scoresOf(event.scores)] };
      case 'complete':
        return { ...run, status: 'done', readings: [...run.readings, scoresOf(event.scores)], simulated: event.simulated === true };
      default:
        return run;
    }
  } catch (error) {
    return failedRun(error instanceof Error ? error.message : 'The run could not be read.');
  }
}

export const latestScores = (run: HardwareRun): number[] | null => run.readings.at(-1) ?? null;
export const latestPrediction = (run: HardwareRun): number | null => {
  const scores = latestScores(run);
  return scores && argmax(scores);
};
