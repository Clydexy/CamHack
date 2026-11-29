// What the speakers would play, as timed tone lists for shared/audio.ts.
import type { Tone } from '../../shared/audio';
import { BASS_LEVEL, type GateResult } from './engine';
import type { Schedule } from './schedule';
import type { SongNote } from './songs';

export interface AudioEvent { start: number; beats: number; tones: Tone[] }

// Left speaker = input A, right speaker = input B with the gate's phase.
export const gateTone = (frequency: number, result: GateResult): Tone =>
  ({ frequency, left: result.left, right: result.right, rightPhase: result.rightPhase });

// One event per capture. A gate whose inputs are both 0 contributes silence.
export function melodyEvents(schedule: Schedule, results: readonly (GateResult | undefined)[]): AudioEvent[] {
  return schedule.slots.map(slot => ({
    start: slot.start, beats: slot.beats,
    tones: slot.gates.flatMap(order => {
      const result = results[order];
      return result && (result.left || result.right) ? [gateTone(schedule.gates[order].frequency, result)] : [];
    }),
  }));
}

// The bass line repeated until it covers `totalBeats`, cut off at the end of the run.
export function bassEvents(bass: readonly SongNote[], totalBeats: number): AudioEvent[] {
  const events: AudioEvent[] = [];
  let start = 0;
  for (let i = 0; bass.length > 0 && start < totalBeats - 1e-9; i++) {
    const note = bass[i % bass.length];
    const beats = Math.min(note.beats, totalBeats - start);
    events.push({ start, beats, tones: [{ frequency: note.frequency, left: BASS_LEVEL, right: BASS_LEVEL }] });
    start += note.beats;
  }
  return events;
}

// Events that begin inside (after, until], or [after, until] when `inclusive`, in beats.
export function eventsBetween(events: readonly AudioEvent[], after: number, until: number, inclusive = false): AudioEvent[] {
  return events.filter(event => (inclusive ? event.start >= after - 1e-9 : event.start > after + 1e-9) && event.start <= until + 1e-9);
}
