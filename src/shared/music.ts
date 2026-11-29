// Pitch helpers shared by the tabs that turn computation into music.
const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// 'E6', 'F#5', 'Bb4' → Hz, with A4 = 440.
export function noteFrequency(note: string): number {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(note);
  if (!match) throw new Error(`Unknown note ${note}`);
  const midi = 12 * (+match[3] + 1) + SEMITONES[match[1]] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
  return 440 * 2 ** ((midi - 69) / 12);
}

export function noteName(frequency: number): string {
  const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

// The hardware detector integrates 200 ms, so carriers on a 5 Hz grid hold whole cycles
// and are mutually orthogonal. Snapping detunes a note by at most a few cents.
export const snapToGrid = (frequency: number, grid = 5) => Math.round(frequency / grid) * grid;
export const carrierFor = (note: string) => snapToGrid(noteFrequency(note));

// Major pentatonic scale rising from `root`; any subset of it sounds consonant.
export function pentatonic(root = 'C6', count = 10): number[] {
  const base = noteFrequency(root); const steps = [0, 2, 4, 7, 9];
  return Array.from({ length: count }, (_, i) => snapToGrid(base * 2 ** ((steps[i % 5] + 12 * Math.floor(i / 5)) / 12)));
}

// Samples in a capture window that holds whole cycles of every 5 Hz-grid carrier (200 ms).
export const gridWindow = (sampleRate = 48000) => sampleRate / 5;
