// Turns the event stream of tools/feature_melody.py into the same shape the simulated run has,
// so one piano roll can show either. These results come from real speakers and a microphone.
import type { Bit } from '../../engine/acoustic';
import type { Circuit } from '../../engine/circuit';
import type { ToolEvent } from '../../shared/bridge';
import type { GateResult } from './engine';
import type { Schedule, ScheduledGate } from './schedule';

export interface NoteCalibration { note: string; frequency: number; scale: number; phase: number }

export interface PhysicalRun {
  circuit: Circuit;
  schedule: Schedule;   // whole-beat timing, as the runner plays it
  a: number; b: number;
  status: 'calibrating' | 'playing' | 'complete' | 'failed' | 'stopped';
  results: (GateResult | undefined)[];   // parallel to schedule.gates, filled as gates are decoded
  product: number | null;
  notes: NoteCalibration[];
  pilots: number;
  message: string | null;
}

export const beginPhysicalRun = (circuit: Circuit, schedule: Schedule, a: number, b: number): PhysicalRun =>
  ({ circuit, schedule, a, b, status: 'calibrating', results: [], product: null, notes: [], pilots: 0, message: null });

const isBit = (value: unknown): value is Bit => value === 0 || value === 1;

// null if the event does not describe this gate.
export function gateResultFromEvent(event: ToolEvent, entry: ScheduledGate): GateResult | null {
  const { inputs, output, normalized_amplitude: amplitude, threshold } = event;
  if (event.gate !== entry.gate.id || !Array.isArray(inputs) || !inputs.every(isBit) || !isBit(output) ||
    typeof amplitude !== 'number' || typeof threshold !== 'number') return null;
  const inverted = entry.gate.type === 'XOR' || entry.gate.type === 'NOT';
  return {
    inputs, left: inputs[0], right: entry.gate.type === 'NOT' ? 1 : inputs[1], rightPhase: inverted ? Math.PI : 0,
    amplitude, threshold, output, bassShift: null,
  };
}

function calibrationNotes(value: unknown): NoteCalibration[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(row => typeof row?.note === 'string' && typeof row.frequency === 'number'
    ? [{ note: row.note, frequency: row.frequency, scale: Number(row.scale), phase: Number(row.constructive_phase_deg) }] : []);
}

export function applyEvent(run: PhysicalRun, event: ToolEvent): PhysicalRun {
  switch (event.event) {
    case 'calibrated':
      return { ...run, status: 'playing', notes: calibrationNotes(event.notes) };
    case 'gate': {
      const order = Number(event.index);
      const entry = run.schedule.gates[order];
      const result = entry && gateResultFromEvent(event, entry);
      if (!result) return run;
      const results = run.results.slice();
      results[order] = result;
      return { ...run, status: 'playing', results };
    }
    case 'pilot': {
      // A pilot re-measures the notes it could hear; the others keep their last calibration.
      const fresh = new Map(calibrationNotes(event.notes).map(note => [note.frequency, note]));
      return { ...run, pilots: run.pilots + 1, notes: run.notes.map(note => fresh.get(note.frequency) ?? note) };
    }
    case 'complete':
      return { ...run, status: 'complete', product: typeof event.product === 'number' ? event.product : null };
    default:
      return run;
  }
}

// Gates decoded so far without a gap, which is how far the roll can be filled in.
export function decodedGates(run: PhysicalRun): number {
  let count = 0;
  while (count < run.schedule.gates.length && run.results[count]) count++;
  return count;
}
