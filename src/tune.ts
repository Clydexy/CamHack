// Musical carriers for the Multiplier page: every gate is evaluated on the pitch of the next
// note of a song (as in the Melody tab) instead of one fixed carrier, so a run plays the tune.
// The detector still fits one known frequency per gate, so the bits are decided exactly as before.
import { estimateAmplitude, idealConfig, type AcousticConfig, type Bit } from './engine/acoustic';
import type { Circuit, Gate, Trace } from './engine/circuit';
import type { Tone } from './shared/audio';
import { decodeSamples, type ToolEvent } from './shared/bridge';
import { gridWindow } from './shared/music';
import { scheduleSong, type Schedule } from './tabs/melody/schedule';
import { songById, songs } from './tabs/melody/songs';

// 'fixed' keeps the single carrier; anything else is a song id from src/tabs/melody/songs.json.
export type Tune = string;
export const FIXED: Tune = 'fixed';
export const tuneOptions = [{ id: FIXED, title: 'Fixed carrier' }, ...songs.map(song => ({ id: song.id, title: song.title }))];

// One note per gate, in evaluation order. Hardware gives every gate a whole 512 ms segment.
export function tuneSchedule(circuit: Circuit, tune: Tune, physical: boolean): Schedule | null {
  return tune === FIXED ? null : scheduleSong(circuit, songById(tune), { wholeBeats: physical });
}

// The capture for a note: 5 Hz-grid carriers need the 200 ms window to hold whole cycles.
export const noteConfig = (base: AcousticConfig, frequency: number): AcousticConfig =>
  ({ ...base, frequency, sampleCount: gridWindow(base.sampleRate) });

// What the speakers play for a gate: input A on the left, B on the right, inverted for XOR/NOT.
// Both inputs 0 is a rest.
export function gateTone(trace: Trace, frequency: number): Tone | null {
  if (trace.status !== 'completed' || !trace.inputs.length) return null;
  const { type } = trace.gate;
  const left = trace.inputs[0]; const right = type === 'NOT' ? 1 : trace.inputs[1];
  if (!left && !right) return null;
  return { frequency, left, right, rightPhase: type === 'XOR' || type === 'NOT' ? Math.PI : 0 };
}

export interface NoteLevels { left: number; right: number }

// Per-frequency speaker levels from the runner's `calibrated` event.
export function noteLevels(event: ToolEvent): Map<number, NoteLevels> {
  const rows = Array.isArray(event.notes) ? event.notes : [];
  return new Map(rows.flatMap(row => typeof row?.frequency === 'number'
    ? [[row.frequency, { left: Number(row.left_level), right: Number(row.right_level) }] as const] : []));
}

const isBit = (value: unknown): value is Bit => value === 0 || value === 1;

// A gate event of tools/feature_melody.py as a Trace the page can draw. These come from real
// speakers and a microphone; the runner already decoded the bit, the fit is only redone for display.
export function toMelodyTrace(event: ToolEvent, gate: Gate, levels: Map<number, NoteLevels>): Trace {
  const { inputs, output, frequency, normalized_amplitude: amplitude, threshold, calibration_scale: scale, speaker_phase_deg: phase } = event;
  if (event.gate !== gate.id || !Array.isArray(inputs) || !inputs.every(isBit) || !isBit(output) || typeof frequency !== 'number' ||
    typeof amplitude !== 'number' || typeof threshold !== 'number' || typeof scale !== 'number' ||
    typeof event.microphone !== 'string' || typeof event.left !== 'string' || typeof event.right !== 'string')
    throw new Error(`The hardware sent an unreadable event for ${gate.id}.`);
  const microphone = decodeSamples(event.microphone);
  const level = levels.get(frequency);
  const config: AcousticConfig = {
    ...idealConfig, frequency, sampleRate: 48000, sampleCount: microphone.length, phase: Number(phase) || 0,
    leftGain: level?.left ?? 0, rightGain: level?.right ?? 0,
  };
  const fit = estimateAmplitude(microphone, config);
  return {
    gate, inputs, output, status: 'completed', timestamp: Date.now(),
    capture: {
      microphone, left: decodeSamples(event.left), right: decodeSamples(event.right), config, calibrationScale: scale,
      measurement: { ...fit, amplitude, residual: fit.residual / scale }, threshold, output, valid: true,
    },
  };
}
