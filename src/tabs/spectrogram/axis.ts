// Frequency axis: linear Hz or logarithmic ("piano roll"), with ticks and pitch names.
import { noteName } from '../../shared/music';

export type FrequencyScale = 'linear' | 'log';
export interface FrequencyAxis { scale: FrequencyScale; min: number; max: number }
export interface Tick { frequency: number; label: string }

// 0 at the bottom of the axis (min), 1 at the top (max).
export function positionOf(axis: FrequencyAxis, frequency: number): number {
  if (axis.scale === 'linear') return (frequency - axis.min) / (axis.max - axis.min);
  return Math.log(Math.max(frequency, 1e-9) / axis.min) / Math.log(axis.max / axis.min);
}

export function frequencyAt(axis: FrequencyAxis, position: number): number {
  if (axis.scale === 'linear') return axis.min + position * (axis.max - axis.min);
  return axis.min * (axis.max / axis.min) ** position;
}

export function formatHz(frequency: number): string {
  if (frequency >= 10000) return `${(frequency / 1000).toFixed(1)} kHz`;
  return `${Math.round(frequency)} Hz`;
}

const shortHz = (frequency: number) => frequency >= 1000 ? `${+(frequency / 1000).toFixed(2)}k` : `${frequency}`;

const midiOf = (frequency: number) => 69 + 12 * Math.log2(frequency / 440);
export const midiFrequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// Nearest equal-tempered note and how far the frequency is from it, in cents.
export function describePitch(frequency: number): { note: string; cents: number } {
  const midi = midiOf(frequency);
  return { note: noteName(frequency), cents: Math.round(100 * (midi - Math.round(midi))) };
}

function niceStep(rough: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find(multiple => multiple * magnitude >= rough) ?? 10;
  return step * magnitude;
}

// Ticks to label: round Hz values on a linear axis, notes on a log one (every C, or more
// notes of the scale when only an octave or two is showing).
export function frequencyTicks(axis: FrequencyAxis, maxLabels: number): Tick[] {
  const limit = Math.max(2, maxLabels);
  if (axis.scale === 'linear') {
    const step = niceStep((axis.max - axis.min) / limit);
    const ticks: Tick[] = [];
    for (let value = Math.ceil(axis.min / step) * step; value <= axis.max + 1e-6; value += step) {
      ticks.push({ frequency: value, label: shortHz(value) });
    }
    return ticks;
  }
  const lowest = Math.ceil(midiOf(axis.min) - 1e-6);
  const highest = Math.floor(midiOf(axis.max) + 1e-6);
  // Pitch classes to show, densest set that still fits: all, C-E-G, or C alone.
  const choices = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [0, 2, 4, 5, 7, 9, 11], [0, 4, 7], [0]];
  for (const classes of choices) {
    const ticks: Tick[] = [];
    for (let midi = lowest; midi <= highest; midi++) {
      if (classes.includes(((midi % 12) + 12) % 12)) ticks.push({ frequency: midiFrequency(midi), label: noteName(midiFrequency(midi)) });
    }
    if (ticks.length <= limit || classes.length === 1) return ticks;
  }
  return [];
}

export interface PianoKey { low: number; high: number; black: boolean }

// The semitone bands a log axis covers, for drawing a keyboard beside it.
export function pianoKeys(axis: FrequencyAxis): PianoKey[] {
  // Key m spans m ± half a semitone; the tolerance drops slivers left by rounding at the ends.
  const first = Math.ceil(midiOf(axis.min) - 0.5 + 1e-6);
  const last = Math.floor(midiOf(axis.max) + 0.5 - 1e-6);
  const keys: PianoKey[] = [];
  for (let midi = first; midi <= last; midi++) {
    keys.push({
      low: Math.max(axis.min, midiFrequency(midi - 0.5)),
      high: Math.min(axis.max, midiFrequency(midi + 0.5)),
      black: [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12),
    });
  }
  return keys;
}

const LOWEST_C = 32.7;

// A range that shows every carrier with headroom, whatever the source.
export function axisFor(scale: FrequencyScale, carriers: number[], nyquist: number): FrequencyAxis {
  const highest = Math.max(2200, ...carriers);
  const lowest = Math.min(2200, ...carriers);
  const max = Math.min(nyquist, 12000, Math.max(5000, Math.ceil(highest * 1.5 / 1000) * 1000));
  if (scale === 'linear') return { scale, min: 0, max };
  // The piano roll starts on the C about an octave below the lowest carrier (C5 at the highest),
  // half a semitone early so that key is drawn whole.
  const octaves = Math.max(0, Math.floor(Math.log2(Math.min(lowest / 1.8, 530) / LOWEST_C)));
  return { scale, min: LOWEST_C * 2 ** octaves * 2 ** (-0.5 / 12), max };
}
