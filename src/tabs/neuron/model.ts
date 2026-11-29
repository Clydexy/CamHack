// The trained classifier: one weight vector and one bias per digit, fitted offline by
// tools/feature_neuron_train.py. Nothing here knows about sound.
import weightsFile from './weights.json';

export const GRID = weightsFile.size;
export const PIXEL_COUNT = GRID * GRID;
export const CLASS_COUNT = weightsFile.weights.length;
// Pixel intensities are stored as one hex digit, 0..LEVELS.
export const LEVELS = weightsFile.levels;

export interface Model { weights: number[][]; bias: number[] }
export const model: Model = { weights: weightsFile.weights, bias: weightsFile.bias };
export const training = weightsFile.training;

// 'f0a…' (row by row) → intensities in [0, 1].
export function decodeImage(hex: string): Float32Array {
  return Float32Array.from(hex, digit => parseInt(digit, 16) / LEVELS);
}

export const glyphs: Float32Array[] = weightsFile.glyphs.map(decodeImage);

export function argmax(values: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
}
