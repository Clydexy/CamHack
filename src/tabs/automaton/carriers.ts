// Which tone each cell column computes on, and what a run costs in captures.
import { pentatonic } from '../../shared/music';

// Carriers that may share one capture. The hardware has been driven with 1 to 26.
export const CARRIER_CHOICES = [1, 8, 26];
export const SEGMENT_SECONDS = 0.512;

// `count` distinct pentatonic tones on the 5 Hz grid. Larger banks start lower so the top
// tone stays near 4 kHz; 26 tones already span five octaves, which is why 64 columns
// cannot each have their own and wider rows reuse the bank in further captures.
export function carrierBank(count: number): number[] {
  const root = count > 15 ? 'C3' : count > 10 ? 'C4' : 'C5';
  const bank = pentatonic(root, count);
  if (new Set(bank).size !== bank.length) throw new Error(`${count} pentatonic carriers collide on the 5 Hz grid.`);
  return bank;
}

export const columnCarrier = (bank: number[], cell: number) => bank[cell % bank.length];

interface Shape { cells: number; generations: number; gatesPerCell: number }

// A column's gates run one after another on its carrier, and a capture holds one gate per
// carrier, so every gate of the rule costs ceil(cells / carriers) captures per generation.
export function capturesPerGeneration(shape: Omit<Shape, 'generations'>, carriers: number): number {
  return shape.gatesPerCell * Math.ceil(shape.cells / carriers);
}

export const captureCount = (shape: Shape, carriers: number) => shape.generations * capturesPerGeneration(shape, carriers);

// Segments the speakers would play: the runner's 20 calibration tones, the captures, and a
// 5-tone pilot (left, right, both at three phases) after every 8 captures to follow drift.
// For one carrier this is exactly what tools/feature_automaton.py plays; for 8 and 26 it
// assumes the same overhead.
export function hardwareSegments(captures: number): number {
  return captures ? 20 + captures + 5 * Math.floor((captures - 1) / 8) : 0;
}

export const hardwareSeconds = (captures: number) => hardwareSegments(captures) * SEGMENT_SECONDS;

export function formatDuration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}
