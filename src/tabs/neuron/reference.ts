// Comparison only: the same classifier as ordinary arithmetic. Nothing in the acoustic
// path imports this module; the tab uses it to show where the acoustic scores diverge.
import { argmax, model, type Model } from './model';

export function referenceScores(pixels: ArrayLike<number>, { weights, bias }: Model = model): number[] {
  return weights.map((row, k) => row.reduce((sum, weight, i) => sum + weight * pixels[i], bias[k]));
}

export const referencePrediction = (pixels: ArrayLike<number>) => argmax(referenceScores(pixels));
