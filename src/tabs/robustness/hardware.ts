// State of a run on the real speakers, built from the JSON lines tools/feature_robustness.py prints.
import type { ToolEvent } from '../../shared/bridge';
import type { StrategyParams } from './model';

export interface HardwareGate {
  id: string;
  output: number;
  attempts: number;
  /** Still inside the retry margin when it was decided. */
  doubtful: boolean;
}

export interface HardwareRunState {
  phase: 'idle' | 'calibrating' | 'running' | 'complete' | 'stopped' | 'failed';
  message: string;
  scheduledSeconds: number;
  constructivePhase: number | null;
  pilots: number;
  gates: HardwareGate[];
  result: null | {
    product: number; reference: number; matches: boolean; divergences: string[];
    retries: number; spares: number; sparesUnused: number; secondsUsed: number;
  };
}

export const idleHardwareRun: HardwareRunState = {
  phase: 'idle', message: '', scheduledSeconds: 0, constructivePhase: null, pilots: 0, gates: [], result: null,
};

/** The runner's parameters for this tab's strategy settings. */
export function runnerParams(a: number, b: number, params: StrategyParams) {
  return {
    a, b, margin: params.retryMargin, max_retries: params.maxRetries, combine: params.retryCombine,
    recalibrate_every: params.pilotEvery, pilot_blend: params.pilotBlend,
  };
}

export function hardwareEvent(state: HardwareRunState, event: ToolEvent): HardwareRunState {
  switch (event.event) {
    case 'calibrating':
      return { ...idleHardwareRun, phase: 'calibrating', scheduledSeconds: Number(event.seconds) };
    case 'calibrated':
      return { ...state, phase: 'running', constructivePhase: Number(event.constructive_phase_deg) };
    case 'pilot':
      return { ...state, pilots: state.pilots + 1, constructivePhase: Number(event.constructive_phase_deg) };
    case 'gate':
      return { ...state, gates: [...state.gates, {
        id: String(event.gate), output: Number(event.output), attempts: Number(event.attempts), doubtful: event.doubtful === true,
      }] };
    case 'complete':
      return { ...state, phase: 'complete', result: {
        product: Number(event.decimal), reference: Number(event.digital_reference), matches: event.matches_reference === true,
        divergences: (event.gate_divergences as { gate: string }[]).map(item => item.gate),
        retries: Number(event.retries_used), spares: Number(event.spare_segments), sparesUnused: Number(event.spares_unused),
        secondsUsed: Number(event.seconds_used),
      } };
    default:
      return state; // `retry` and any future progress events need no state of their own
  }
}
