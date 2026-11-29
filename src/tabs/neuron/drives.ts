// The electronic half of a neuron: before any sound is made, each speaker's amplitude at
// each class carrier is mixed from the pixels. The subtraction is left to the air.
import { CLASS_COUNT, model, type Model } from './model';

// Per class, in score units: what the left (excitatory) and right (inhibitory) speaker play.
export interface Drives { excitation: number[]; inhibition: number[] }

// Excitation is the sum of a class's positive weights times the pixels; inhibition is the
// sum of the magnitudes of its negative weights times the pixels. The class bias is a
// constant tone on whichever side matches its sign. Both are never negative.
export function mixDrives(pixels: ArrayLike<number>, { weights, bias }: Model = model): Drives {
  const excitation = bias.map(value => Math.max(value, 0));
  const inhibition = bias.map(value => Math.max(-value, 0));
  for (let k = 0; k < CLASS_COUNT; k++) {
    const row = weights[k];
    for (let i = 0; i < row.length; i++) {
      if (row[i] > 0) excitation[k] += row[i] * pixels[i];
      else inhibition[k] -= row[i] * pixels[i];
    }
  }
  return { excitation, inhibition };
}

// Score units → speaker amplitude (full scale is 1). Chosen so that even with every pixel
// fully lit the ten amplitudes of a speaker sum to at most 1: no drawable input can clip.
export function driveGain(candidate: Model = model): number {
  const lit = new Array<number>(candidate.weights[0].length).fill(1);
  const { excitation, inhibition } = mixDrives(lit, candidate);
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  return 1 / Math.max(total(excitation), total(inhibition));
}

export const DRIVE_GAIN = driveGain();
