// A generation as chords: what the two speakers play for its gates.
import { playTones, type Tone } from '../../shared/audio';
import type { GateResult, GenerationResult } from './simulation';

// For every gate the left speaker plays input A and the right speaker input B on the cell's
// carrier, with the phase the gate used (180° for XOR and NOT, plus any sync error).
// A NOT gate's right speaker always plays its constant one.
function layerTones(gates: GateResult[]): Tone[] {
  const playing = gates
    .map(gate => ({ gate, left: gate.inputs[0], right: gate.type === 'NOT' ? 1 : gate.inputs[1] }))
    .filter(({ left, right }) => left || right);
  // Keep a full row no louder than a single tone at 0.3.
  const level = Math.min(0.3, 0.6 / Math.sqrt(playing.length));
  return playing.map(({ gate, left, right }) => ({
    frequency: gate.frequency,
    left: left * level,
    right: right * level,
    rightPhase: ((gate.type === 'XOR' || gate.type === 'NOT' ? 180 : 0) + gate.phase) * Math.PI / 180,
  }));
}

// One chord per gate of the rule, in the order the captures happen: a column's gates share
// its carrier, so they sound one after another, never together.
export function generationChords(result: GenerationResult): Tone[][] {
  const cells = result.bits.length;
  const chords: Tone[][] = [];
  for (let first = 0; first < result.gates.length; first += cells) chords.push(layerTones(result.gates.slice(first, first + cells)));
  return chords;
}

// Length of each chord so a generation's chords roughly fill its slot at this speed.
export function chordMilliseconds(generationsPerSecond: number, chords: number): number {
  return Math.max(45, Math.min(360, 900 / generationsPerSecond) / chords);
}

export function playGeneration(result: GenerationResult, generationsPerSecond: number) {
  const chords = generationChords(result);
  const duration = chordMilliseconds(generationsPerSecond, chords.length);
  let when: number | undefined;
  for (const chord of chords) when = playTones(chord, duration, when);
}
