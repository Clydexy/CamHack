// What a hardware run tells us about drift: the phase and amplitude scale it measured
// at the start and at every pilot.
import type { Trace } from '../../engine/circuit';
import { unwrapDegrees } from './phasor';

/** Length of one playback-and-capture segment on the hardware runner. */
export const SEGMENT_SECONDS = 0.512;

export interface Calibration {
  /** Position in the run: a capture segment for reported calibrations, a gate number for ones read off the trace. */
  position: number;
  scale: number;
  /** Right-speaker phase at which the two speakers add, degrees in [0, 360). */
  constructivePhaseDeg: number;
  /** Each speaker's amplitude at the microphone, when the runner reported them. */
  left?: number;
  right?: number;
}

export interface DriftRecord {
  /** `reported`: the runner's own calibration list. `trace`: reconstructed from the gates received so far. */
  source: 'reported' | 'trace';
  calibrations: Calibration[];
  /** Constructive phase with 360° wraps removed, for plotting; same order as `calibrations`. */
  unwrappedPhaseDeg: number[];
  skippedPilots: number[];
  recalibrateEvery: number | null;
  autoPhase: boolean | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Reads `calibrations` from a physical run's final event, dropping anything malformed. */
export function parseCalibrations(summary: Record<string, unknown> | undefined): Calibration[] {
  const rows = summary?.calibrations;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row): Calibration[] => {
    if (!isRecord(row) || !finite(row.segment) || !finite(row.scale) || !finite(row.constructive_phase_deg)) return [];
    return [{
      position: row.segment, scale: row.scale, constructivePhaseDeg: ((row.constructive_phase_deg % 360) + 360) % 360,
      left: finite(row.left) ? row.left : undefined, right: finite(row.right) ? row.right : undefined,
    }];
  }).sort((a, b) => a.position - b.position);
}

/**
 * While a run is still playing there is no summary, but every gate carries the scale
 * and speaker phase in force when it was captured. A change between two gates is a pilot.
 */
export function calibrationsFromTraces(traces: Trace[]): Calibration[] {
  // Each carrier of a multi-carrier run has its own scale and phase, so a change from
  // one gate to the next is just a change of carrier, not a recalibration.
  if (new Set(traces.map(trace => trace.capture?.config.frequency)).size > 1) return [];
  const calibrations: Calibration[] = [];
  traces.forEach((trace, index) => {
    const capture = trace.capture;
    if (!capture || !finite(capture.calibrationScale)) return;
    // XOR is driven at the cancelling phase, half a cycle from the constructive one.
    const constructivePhaseDeg = (((capture.config.phase - (trace.gate.type === 'XOR' ? 180 : 0)) % 360) + 360) % 360;
    const previous = calibrations[calibrations.length - 1];
    if (previous && previous.scale === capture.calibrationScale && previous.constructivePhaseDeg === constructivePhaseDeg) return;
    calibrations.push({ position: index + 1, scale: capture.calibrationScale, constructivePhaseDeg });
  });
  return calibrations;
}

function skippedPilotSegments(summary: Record<string, unknown> | undefined): number[] {
  const rows = summary?.skipped_pilots;
  return Array.isArray(rows) ? rows.flatMap(row => isRecord(row) && finite(row.segment) ? [row.segment] : []) : [];
}

/** The drift record of a physical run, or null when the run says nothing about calibration. */
export function driftRecord(run: { physical: boolean; traces: Trace[]; summary?: Record<string, unknown> }): DriftRecord | null {
  if (!run.physical) return null;
  const reported = parseCalibrations(run.summary);
  const calibrations = reported.length ? reported : calibrationsFromTraces(run.traces);
  if (!calibrations.length) return null;
  return {
    source: reported.length ? 'reported' : 'trace',
    calibrations,
    unwrappedPhaseDeg: unwrapDegrees(calibrations.map(calibration => calibration.constructivePhaseDeg)),
    skippedPilots: skippedPilotSegments(run.summary),
    recalibrateEvery: finite(run.summary?.recalibrate_every) ? run.summary.recalibrate_every : null,
    autoPhase: typeof run.summary?.auto_phase === 'boolean' ? run.summary.auto_phase : null,
  };
}
