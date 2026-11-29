// In-place iterative radix-2 FFT (Cooley–Tukey) and the Hann window used by the spectrogram.

interface Plan { reversed: Uint32Array; cos: Float64Array; sin: Float64Array }

const plans = new Map<number, Plan>();

export const isPowerOfTwo = (value: number) => Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;

export function nextPowerOfTwo(value: number): number {
  let size = 1;
  while (size < value) size *= 2;
  return size;
}

export function previousPowerOfTwo(value: number): number {
  let size = 1;
  while (size * 2 <= value) size *= 2;
  return size;
}

// Bit-reversal order and twiddle factors depend only on the size, so they are built once per size.
function planFor(size: number): Plan {
  const cached = plans.get(size);
  if (cached) return cached;
  if (!isPowerOfTwo(size)) throw new Error(`FFT size must be a power of two, got ${size}`);
  const bits = Math.log2(size);
  const reversed = new Uint32Array(size);
  for (let index = 0; index < size; index++) {
    let mirrored = 0;
    for (let bit = 0; bit < bits; bit++) mirrored |= ((index >> bit) & 1) << (bits - 1 - bit);
    reversed[index] = mirrored;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let index = 0; index < size / 2; index++) {
    const angle = -2 * Math.PI * index / size;
    cos[index] = Math.cos(angle);
    sin[index] = Math.sin(angle);
  }
  const plan = { reversed, cos, sin };
  plans.set(size, plan);
  return plan;
}

// Replaces (re, im) with its discrete Fourier transform: X[k] = Σ x[n]·e^(−2πi·kn/N).
export function fft(re: Float64Array, im: Float64Array): void {
  const size = re.length;
  if (im.length !== size) throw new Error('FFT needs real and imaginary parts of equal length');
  const { reversed, cos, sin } = planFor(size);
  for (let index = 0; index < size; index++) {
    const other = reversed[index];
    if (other <= index) continue;
    const real = re[index]; re[index] = re[other]; re[other] = real;
    const imaginary = im[index]; im[index] = im[other]; im[other] = imaginary;
  }
  for (let half = 1; half < size; half *= 2) {
    const stride = size / (2 * half);
    for (let start = 0; start < size; start += 2 * half) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * stride];
        const wi = sin[k * stride];
        const low = start + k;
        const high = low + half;
        const tr = re[high] * wr - im[high] * wi;
        const ti = re[high] * wi + im[high] * wr;
        re[high] = re[low] - tr; im[high] = im[low] - ti;
        re[low] += tr; im[low] += ti;
      }
    }
  }
}

// Periodic Hann window: overlapping copies sum to a constant, which suits an STFT.
export function hann(size: number): Float64Array {
  return Float64Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / size));
}
