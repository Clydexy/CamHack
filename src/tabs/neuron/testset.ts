// Held-out synthetic digits, generated with the training set but never trained on.
import testFile from './testset.json';
import { decodeImage } from './model';

export interface Sample { pixels: Float32Array; label: number }

export const testset: Sample[] = testFile.images.map((image, index) => (
  { pixels: decodeImage(image), label: testFile.labels[index] }));
