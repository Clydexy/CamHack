// Decides when each gate is evaluated and on which carrier.
// A slot is one capture window: one gate in song mode, a batch of parallel gates in chord mode.
import type { Circuit, Gate } from '../../engine/circuit';
import { noteName, pentatonic } from '../../shared/music';
import type { Song } from './songs';

export interface ScheduledGate {
  gate: Gate;
  slot: number;
  start: number;      // beats from the start of the run
  beats: number;
  frequency: number;  // carrier in Hz, on the 5 Hz grid
  note: string;
}
export interface Slot { index: number; start: number; beats: number; gates: number[] }
export interface Schedule {
  mode: 'song' | 'chord';
  // Evaluation order. `Slot.gates` and every per-gate result array index into this list.
  gates: ScheduledGate[];
  slots: Slot[];
  totalBeats: number;
}

// On hardware a gate needs a whole 512 ms segment, so shorter notes stretch to one beat.
export const wholeBeats = (beats: number) => Math.max(1, Math.floor(beats));

// One gate per note, in the circuit's own evaluation order. The song loops if the circuit is longer.
export function scheduleSong(circuit: Circuit, song: Song, options: { wholeBeats?: boolean } = {}): Schedule {
  let start = 0;
  const gates = circuit.gates.map((gate, order): ScheduledGate => {
    const note = song.notes[order % song.notes.length];
    const beats = options.wholeBeats ? wholeBeats(note.beats) : note.beats;
    const entry = { gate, slot: order, start, beats, frequency: note.frequency, note: note.name };
    start += beats;
    return entry;
  });
  const slots = gates.map((entry, index): Slot => ({ index, start: entry.start, beats: entry.beats, gates: [index] }));
  return { mode: 'song', gates, slots, totalBeats: start };
}

// A gate's level is the length of the longest chain of gates that feeds it.
// Gates on the same level do not depend on each other, so they can share a capture.
export function gateLevels(circuit: Circuit): number[] {
  const level = new Map<string, number>();
  return circuit.gates.map(gate => {
    const own = 1 + Math.max(0, ...gate.inputs.map(input => level.get(input) ?? 0));
    level.set(gate.id, own);
    return own;
  });
}

// Each level becomes one or more chords of at most `maxCarriers` pentatonic notes, one beat each.
export function scheduleChords(circuit: Circuit, maxCarriers: number): Schedule {
  const carriers = pentatonic('C6', maxCarriers);
  const levels = gateLevels(circuit);
  const gates: ScheduledGate[] = [];
  const slots: Slot[] = [];
  for (let level = 1; level <= Math.max(0, ...levels); level++) {
    const members = circuit.gates.filter((_, index) => levels[index] === level);
    for (let first = 0; first < members.length; first += maxCarriers) {
      const slot: Slot = { index: slots.length, start: slots.length, beats: 1, gates: [] };
      members.slice(first, first + maxCarriers).forEach((gate, lane) => {
        // Start one step higher each capture, so a run of single gates climbs the scale instead of repeating its root.
        const frequency = carriers[(lane + slot.index) % carriers.length];
        slot.gates.push(gates.length);
        gates.push({ gate, slot: slot.index, start: slot.start, beats: 1, frequency, note: noteName(frequency) });
      });
      slots.push(slot);
    }
  }
  return { mode: 'chord', gates, slots, totalBeats: slots.length };
}

// Slots the playhead has reached, given that slots are sorted by start.
export function slotsReached(slots: readonly Slot[], position: number): number {
  let count = 0;
  while (count < slots.length && slots[count].start <= position + 1e-9) count++;
  return count;
}
