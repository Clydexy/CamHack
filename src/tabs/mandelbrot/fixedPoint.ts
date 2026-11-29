// The fixed-point format, and the plain digital reference for one Mandelbrot step.
// The reference is ordinary integer arithmetic. It exists for comparison only and never feeds
// the gate-level path, which iteration.ts builds to perform the identical operations.

/** Two's complement words with four integer bits (range −8 … 8) and `fraction` fractional bits. */
export interface FixedFormat { bits: number; fraction: number; scale: number }

export const INTEGER_BITS = 4;
export const MIN_BITS = 6;
// Products of two magnitudes must stay exact in a double.
export const MAX_BITS = 26;

export function fixedFormat(bits: number): FixedFormat {
  if (!Number.isInteger(bits) || bits < MIN_BITS || bits > MAX_BITS) throw new Error(`Word size must be ${MIN_BITS} to ${MAX_BITS} bits.`);
  const fraction = bits - INTEGER_BITS;
  return { bits, fraction, scale: 2 ** fraction };
}

export const formatName = (format: FixedFormat) => `Q${INTEGER_BITS}.${format.fraction}`;

/** Reduces an integer to a signed word, as dropping the bits above `format.bits` does. */
export function wrap(format: FixedFormat, value: number): number {
  const modulus = 2 ** format.bits;
  const low = ((value % modulus) + modulus) % modulus;
  return low >= modulus / 2 ? low - modulus : low;
}

export const toWord = (format: FixedFormat, value: number) => wrap(format, Math.round(value * format.scale));
export const toNumber = (format: FixedFormat, word: number) => word / format.scale;

/** |word| in bits − 1 bits. The most negative word has no such magnitude and gives 0. */
export function magnitudeOf(format: FixedFormat, word: number): number {
  return Math.abs(word) % 2 ** (format.bits - 1);
}

export interface Step { escaped: boolean; x: number; y: number }

/**
 * One step of z ← z² + c on words:
 *   x² and y² are truncated to the format, |z|² > 4 is tested on those,
 *   2xy is truncated towards zero, and the sums wrap to the word size.
 */
export function referenceStep(format: FixedFormat, x: number, y: number, cx: number, cy: number): Step {
  const ax = magnitudeOf(format, x), ay = magnitudeOf(format, y);
  const xx = Math.floor(ax * ax / format.scale);
  const yy = Math.floor(ay * ay / format.scale);
  const twiceCross = Math.floor(ax * ay / (format.scale / 2));
  const twoXY = (x < 0) !== (y < 0) ? -twiceCross : twiceCross;
  return {
    escaped: xx + yy > 4 * format.scale,
    x: wrap(format, xx - yy + cx),
    y: wrap(format, twoXY + cy),
  };
}

/** Iterations survived by the orbit of c before |z|² > 4, up to `limit` (= never escaped). */
export function referenceEscape(format: FixedFormat, cx: number, cy: number, limit: number): number {
  let x = cx, y = cy;
  for (let i = 0; i < limit; i++) {
    const step = referenceStep(format, x, y, cx, cy);
    if (step.escaped) return i;
    x = step.x; y = step.y;
  }
  return limit;
}
