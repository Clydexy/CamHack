// Short-time Fourier transform: Hann-windowed frames turned into magnitude columns.
import { fft, hann, isPowerOfTwo } from './fft';
import { runSliced } from './slices';

// Turns frames of `size` samples into magnitude spectra, reusing its buffers between frames.
// Magnitudes are scaled so that a sine of amplitude A centred on a bin reads A.
export class FrameAnalyzer {
  readonly bins: number;
  private readonly window: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly scale: number;

  // `fftSize` above `size` zero-pads, which interpolates the spectrum between bins.
  // `keepBins` drops the bins above a frequency of interest to save memory.
  constructor(readonly size: number, readonly fftSize = size, keepBins = fftSize / 2 + 1) {
    if (!isPowerOfTwo(fftSize) || size < 1 || size > fftSize) {
      throw new Error(`Cannot analyse ${size}-sample frames with a ${fftSize}-point FFT`);
    }
    this.window = hann(size);
    this.re = new Float64Array(fftSize);
    this.im = new Float64Array(fftSize);
    this.scale = 2 / this.window.reduce((sum, weight) => sum + weight, 0);
    this.bins = Math.max(1, Math.min(fftSize / 2 + 1, Math.floor(keepBins)));
  }

  // Spectrum of the frame starting at `offset`. Samples outside `samples` count as silence.
  column(samples: ArrayLike<number>, offset = 0, out = new Float32Array(this.bins)): Float32Array {
    const { re, im, window, size } = this;
    re.fill(0);
    im.fill(0);
    const from = Math.max(0, -offset);
    const to = Math.min(size, samples.length - offset);
    for (let index = from; index < to; index++) re[index] = samples[offset + index] * window[index];
    fft(re, im);
    for (let bin = 0; bin < this.bins; bin++) out[bin] = this.scale * Math.hypot(re[bin], im[bin]);
    return out;
  }
}

export interface StftOptions {
  size: number;
  hop: number;
  sampleRate: number;
  fftSize?: number;
  // Centre column k on sample k·hop (edges padded with silence) instead of starting it there.
  centered?: boolean;
  // Keep only the bins up to this frequency.
  maxFrequency?: number;
}

export interface Spectrogram {
  columns: Float32Array[];
  binHz: number;
  secondsPerColumn: number;
  // Time at the centre of column 0.
  startSeconds: number;
  sampleRate: number;
}

export function columnCount(sampleCount: number, options: Pick<StftOptions, 'size' | 'hop' | 'centered'>): number {
  if (options.centered) return Math.max(1, Math.ceil(sampleCount / options.hop));
  return sampleCount <= options.size ? 1 : Math.floor((sampleCount - options.size) / options.hop) + 1;
}

// An STFT that can be advanced a few columns at a time, so a long signal need not block the page.
export class StftJob {
  readonly total: number;
  readonly spectrogram: Spectrogram;
  private readonly analyzer: FrameAnalyzer;
  private readonly firstOffset: number;

  constructor(private readonly samples: ArrayLike<number>, private readonly options: StftOptions) {
    const { size, hop, sampleRate, centered } = options;
    if (!(hop >= 1) || !(sampleRate > 0)) throw new Error('STFT needs a positive hop and sample rate');
    const fftSize = options.fftSize ?? size;
    const binHz = sampleRate / fftSize;
    const keepBins = options.maxFrequency === undefined ? undefined : Math.ceil(options.maxFrequency / binHz) + 1;
    this.analyzer = new FrameAnalyzer(size, fftSize, keepBins);
    this.total = columnCount(samples.length, options);
    this.firstOffset = centered ? -size / 2 : 0;
    this.spectrogram = {
      columns: [], binHz, sampleRate,
      secondsPerColumn: hop / sampleRate,
      startSeconds: centered ? 0 : size / 2 / sampleRate,
    };
  }

  get done() { return this.spectrogram.columns.length >= this.total; }

  // Computes up to `count` more columns and reports whether the job is finished.
  advance(count = Infinity): boolean {
    const { columns } = this.spectrogram;
    for (let made = 0; made < count && columns.length < this.total; made++) {
      const offset = Math.round(this.firstOffset + columns.length * this.options.hop);
      columns.push(this.analyzer.column(this.samples, offset));
    }
    return this.done;
  }
}

export function stft(samples: ArrayLike<number>, options: StftOptions): Spectrogram {
  const job = new StftJob(samples, options);
  job.advance();
  return job.spectrogram;
}

export interface StftProgress {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  // Longest stretch of work between two yields to the event loop.
  sliceMs?: number;
}

// Same result as `stft`, computed in short slices. Rejects with the signal's reason if aborted.
export function stftAsync(samples: ArrayLike<number>, options: StftOptions, progress: StftProgress = {}): Promise<Spectrogram> {
  const job = new StftJob(samples, options);
  function* work() {
    while (!job.advance(8)) yield progress.onProgress?.(job.spectrogram.columns.length / job.total);
    progress.onProgress?.(1);
    return job.spectrogram;
  }
  return runSliced(work(), progress.signal, progress.sliceMs);
}
