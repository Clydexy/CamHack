// Edits to the 8x8 pad. Every function returns a new array so React sees the change.
import { LEVELS, PIXEL_COUNT } from './model';

export const blank = () => new Float32Array(PIXEL_COUNT);

export function withPixel(pixels: Float32Array, index: number, value: number): Float32Array {
  if (pixels[index] === value) return pixels;
  const next = pixels.slice();
  next[index] = value;
  return next;
}

// The same kinds of damage the synthetic test set carries: a few pixels flip outright and
// every pixel's brightness wanders a little. Brightness stays on the 0..15 grid of the data.
export function addNoise(pixels: Float32Array, random: () => number = Math.random, flip = 0.04, wander = 0.08): Float32Array {
  return pixels.map(value => {
    const flipped = random() < flip ? (value > 0.5 ? 0 : 1) : value;
    const noisy = flipped + (random() + random() + random() - 1.5) * 2 * wander;
    return Math.round(Math.min(1, Math.max(0, noisy)) * LEVELS) / LEVELS;
  });
}
