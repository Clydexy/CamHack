// Spectra of capture blocks. Every block gets the same number of columns, so blocks of a run
// have equal width on the time axis whatever their length in samples.
import type { CaptureBlock } from './blocks';
import { nextPowerOfTwo } from './fft';
import { FrameAnalyzer } from './stft';

export const COLUMNS_PER_BLOCK = 12;
// Nothing above this is drawn, so the bins above it are not kept.
export const MAX_DISPLAY_HZ = 12000;

export interface BlockStftPlan { size: number; fftSize: number; offsets: number[] }

// Bins of a short capture are at most this wide. Tying the FFT length to the sample rate keeps
// the bin width the same if the simulated sample rate is changed in the middle of a run.
const COARSEST_BIN_HZ = 47;

// Frames cover three quarters of the capture (at most 1024 samples) and slide evenly from its
// start to its end: long enough to keep the carrier narrow, short enough to show a change
// within the capture. The FFT is at least twice the frame, so the few bins of a short
// simulated capture are interpolated smoothly.
export function planBlockStft(sampleCount: number, sampleRate = 48000, columns = COLUMNS_PER_BLOCK): BlockStftPlan {
  const size = Math.max(8, Math.min(1024, Math.floor(sampleCount * 0.75)));
  const fftSize = nextPowerOfTwo(Math.max(2 * size, sampleRate / COARSEST_BIN_HZ));
  const travel = Math.max(0, sampleCount - size);
  const offsets = Array.from({ length: columns }, (_, index) => Math.round(index * travel / Math.max(1, columns - 1)));
  return { size, fftSize, offsets };
}

export const blockBinHz = (block: Pick<CaptureBlock, 'samples' | 'sampleRate'>) =>
  block.sampleRate / planBlockStft(block.samples?.length ?? 0, block.sampleRate).fftSize;

const analyzers = new Map<string, FrameAnalyzer>();
function analyzerFor(size: number, fftSize: number, keepBins: number) {
  const key = `${size}/${fftSize}/${keepBins}`;
  let analyzer = analyzers.get(key);
  if (!analyzer) analyzers.set(key, analyzer = new FrameAnalyzer(size, fftSize, keepBins));
  return analyzer;
}

const cache = new WeakMap<Float32Array, Float32Array[]>();
const SILENT_COLUMN = new Float32Array(1);
const silentBlock = Array.from({ length: COLUMNS_PER_BLOCK }, () => SILENT_COLUMN);

export const hasSpectra = (block: CaptureBlock) => !block.samples || cache.has(block.samples);

// Columns of one block, computed on first use. A block without samples is silent.
export function spectraOf(block: CaptureBlock): Float32Array[] {
  if (!block.samples) return silentBlock;
  const cached = cache.get(block.samples);
  if (cached) return cached;
  const plan = planBlockStft(block.samples.length, block.sampleRate);
  const keepBins = Math.ceil(MAX_DISPLAY_HZ / (block.sampleRate / plan.fftSize)) + 1;
  const analyzer = analyzerFor(plan.size, plan.fftSize, keepBins);
  const columns = plan.offsets.map(offset => analyzer.column(block.samples!, offset));
  cache.set(block.samples, columns);
  return columns;
}

// Columns for a block whose spectra have not been computed yet.
export const pendingColumns = silentBlock;

export interface CaptureSpectrum { magnitudes: Float32Array; binHz: number }

const LONGEST_FRAME = 16384;

// One high-resolution spectrum of a whole capture, for inspecting a single gate. The frame is
// zero-padded to at least twice its length so that a narrow carrier peak is drawn smoothly.
export function captureSpectrum(samples: Float32Array, sampleRate: number): CaptureSpectrum {
  const size = Math.max(1, Math.min(samples.length, LONGEST_FRAME));
  const fftSize = Math.max(2048, 2 * nextPowerOfTwo(size));
  const binHz = sampleRate / fftSize;
  const analyzer = new FrameAnalyzer(size, fftSize, Math.ceil(MAX_DISPLAY_HZ / binHz) + 1);
  // A capture longer than the longest frame is read around its middle.
  return { magnitudes: analyzer.column(samples, Math.floor((samples.length - size) / 2)), binHz };
}
