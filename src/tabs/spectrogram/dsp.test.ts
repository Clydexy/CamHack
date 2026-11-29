import { describe, expect, it } from 'vitest';
import { encode, estimateAmplitude, idealConfig } from '../../engine/acoustic';
import { fft, hann, isPowerOfTwo, nextPowerOfTwo, previousPowerOfTwo } from './fft';
import { goertzel } from './goertzel';
import { findPeak, toDecibels } from './peak';
import { columnCount, FrameAnalyzer, stft, stftAsync } from './stft';

const RATE = 48000;

function tone(frequency: number, count: number, amplitude = 1, phase = 0, sampleRate = RATE) {
  return Float32Array.from({ length: count }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / sampleRate + phase));
}

function mix(...signals: Float32Array[]) {
  return Float32Array.from({ length: signals[0].length }, (_, i) => signals.reduce((sum, signal) => sum + signal[i], 0));
}

function naiveDft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) {
    const angle = -2 * Math.PI * k * i / n;
    outRe[k] += re[i] * Math.cos(angle) - im[i] * Math.sin(angle);
    outIm[k] += re[i] * Math.sin(angle) + im[i] * Math.cos(angle);
  }
  return [outRe, outIm];
}

const argmax = (values: ArrayLike<number>) => Array.from(values).reduce((best, value, i, all) => value > all[best] ? i : best, 0);

describe('radix-2 FFT', () => {
  it('matches a direct DFT on arbitrary complex input', () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    for (const size of [1, 2, 8, 64, 256]) {
      const re = Float64Array.from({ length: size }, random);
      const im = Float64Array.from({ length: size }, random);
      const [expectedRe, expectedIm] = naiveDft(re, im);
      fft(re, im);
      for (let k = 0; k < size; k++) {
        expect(re[k]).toBeCloseTo(expectedRe[k], 9);
        expect(im[k]).toBeCloseTo(expectedIm[k], 9);
      }
    }
  });

  it('turns an impulse into a flat spectrum and a constant into a single DC bin', () => {
    const re = new Float64Array(16); const im = new Float64Array(16);
    re[0] = 1;
    fft(re, im);
    expect(Array.from(re)).toEqual(new Array(16).fill(1));
    expect(Array.from(im)).toEqual(new Array(16).fill(0));
    const flat = new Float64Array(16).fill(1); const zero = new Float64Array(16);
    fft(flat, zero);
    expect(flat[0]).toBeCloseTo(16, 12);
    expect(Math.max(...Array.from(flat.slice(1)).map(Math.abs))).toBeLessThan(1e-12);
  });

  it('conserves energy (Parseval)', () => {
    const re = Float64Array.from(tone(1234, 512)); const im = new Float64Array(512);
    const energy = re.reduce((sum, v) => sum + v * v, 0);
    fft(re, im);
    const spectral = re.reduce((sum, v, k) => sum + v * v + im[k] * im[k], 0) / 512;
    expect(spectral).toBeCloseTo(energy, 8);
  });

  it('rejects sizes that are not powers of two', () => {
    expect(() => fft(new Float64Array(12), new Float64Array(12))).toThrow(/power of two/);
    expect(() => fft(new Float64Array(8), new Float64Array(4))).toThrow();
  });

  it('rounds sizes to powers of two', () => {
    expect([1, 2, 3, 1024, 1025].map(nextPowerOfTwo)).toEqual([1, 2, 4, 1024, 2048]);
    expect([1, 3, 128, 9600].map(previousPowerOfTwo)).toEqual([1, 2, 128, 8192]);
    expect([0, 1, 6, 4096].map(isPowerOfTwo)).toEqual([false, true, false, true]);
  });

  it('builds a periodic Hann window', () => {
    const window = hann(8);
    expect(window[0]).toBe(0);
    expect(window[4]).toBeCloseTo(1, 12);
    expect(window[1]).toBeCloseTo(window[7], 12);
  });
});

describe('frame spectrum', () => {
  it('peaks in the bin of a 2200 Hz sine and reads its amplitude', () => {
    const analyzer = new FrameAnalyzer(4096);
    const binHz = RATE / 4096;
    const column = analyzer.column(tone(2200, 4096, 0.8));
    expect(argmax(column)).toBe(Math.round(2200 / binHz));
    // 2200 Hz sits between bins, so the Hann main lobe reads slightly under the true 0.8.
    expect(column[argmax(column)]).toBeGreaterThan(0.7);
    expect(column[argmax(column)]).toBeLessThanOrEqual(0.8);
    const onBin = analyzer.column(tone(188 * binHz, 4096, 0.8));
    expect(onBin[188]).toBeCloseTo(0.8, 6);
  });

  it('resolves two tones as two separate peaks', () => {
    const binHz = RATE / 2048;
    const column = new FrameAnalyzer(2048).column(mix(tone(1045, 2048), tone(1175, 2048, 0.5)));
    const low = Math.round(1045 / binHz);
    const high = Math.round(1175 / binHz);
    const valley = Math.min(...Array.from(column.slice(low + 1, high)));
    expect(column[low]).toBeGreaterThan(0.85);
    expect(column[high]).toBeGreaterThan(0.4);
    expect(valley).toBeLessThan(0.1 * column[high]);
  });

  it('is silent for silence', () => {
    const column = new FrameAnalyzer(1024).column(new Float32Array(1024));
    expect(Math.max(...Array.from(column))).toBe(0);
  });

  it('treats samples outside the signal as silence and can drop high bins', () => {
    const analyzer = new FrameAnalyzer(256, 1024, 100);
    expect(analyzer.bins).toBe(100);
    const signal = tone(3000, 256);
    const whole = analyzer.column(signal, 0);
    const half = analyzer.column(signal, 128);
    const before = analyzer.column(signal, -400);
    expect(argmax(whole)).toBe(Math.round(3000 / (RATE / 1024)));
    expect(half[argmax(whole)]).toBeLessThan(whole[argmax(whole)]);
    expect(Math.max(...Array.from(before))).toBe(0);
  });

  it('interpolates between bins when zero-padded', () => {
    const coarse = new FrameAnalyzer(256).column(tone(1500, 256));
    const fine = new FrameAnalyzer(256, 2048).column(tone(1500, 256));
    expect(fine.length).toBe(1025);
    expect(fine[argmax(fine)]).toBeCloseTo(coarse[argmax(coarse)], 5);
    expect(argmax(fine) * RATE / 2048).toBeCloseTo(1500, 0);
  });
});

describe('short-time Fourier transform', () => {
  it('counts columns for plain and centred framing', () => {
    expect(columnCount(256, { size: 128, hop: 16 })).toBe(9);
    expect(columnCount(100, { size: 128, hop: 16 })).toBe(1);
    expect(columnCount(12000, { size: 2048, hop: 480, centered: true })).toBe(25);
  });

  it('follows a tone that changes pitch halfway through', () => {
    const signal = new Float32Array(RATE);
    signal.set(tone(1045, RATE / 2), 0);
    signal.set(tone(2095, RATE / 2), RATE / 2);
    const result = stft(signal, { size: 1024, hop: 512, sampleRate: RATE, centered: true });
    expect(result.binHz).toBeCloseTo(46.875, 6);
    expect(result.secondsPerColumn).toBeCloseTo(512 / RATE, 9);
    expect(result.startSeconds).toBe(0);
    const pitchAt = (seconds: number) => argmax(result.columns[Math.round(seconds / result.secondsPerColumn)]) * result.binHz;
    expect(Math.abs(pitchAt(0.25) - 1045)).toBeLessThan(result.binHz);
    expect(Math.abs(pitchAt(0.75) - 2095)).toBeLessThan(result.binHz);
  });

  it('shows silence between two bursts', () => {
    const signal = new Float32Array(3 * 4800);
    // 2250 Hz is exactly bin 24 of a 512-point frame, so a full frame reads the amplitude.
    signal.set(tone(2250, 4800), 0);
    signal.set(tone(2250, 4800), 9600);
    const { columns, binHz } = stft(signal, { size: 512, hop: 256, sampleRate: RATE });
    const bin = Math.round(2250 / binHz);
    expect(columns[2][bin]).toBeGreaterThan(0.9);
    expect(columns[Math.round(7200 / 256) - 1][bin]).toBeLessThan(1e-6);
    expect(columns[columns.length - 2][bin]).toBeGreaterThan(0.9);
  });

  it('keeps only the bins up to maxFrequency', () => {
    const result = stft(tone(2200, 4096), { size: 1024, hop: 256, sampleRate: RATE, maxFrequency: 6000 });
    expect(result.columns[0].length).toBe(Math.ceil(6000 / result.binHz) + 1);
  });

  it('gives the same columns when computed in slices, and stops when aborted', async () => {
    const signal = mix(tone(1320, 30000), tone(3520, 30000, 0.3));
    const options = { size: 1024, hop: 128, sampleRate: RATE };
    const fractions: number[] = [];
    const sliced = await stftAsync(signal, options, { sliceMs: 0, onProgress: fraction => fractions.push(fraction) });
    expect(sliced.columns).toEqual(stft(signal, options).columns);
    expect(fractions.length).toBeGreaterThan(1);
    expect(fractions.at(-1)).toBe(1);
    const controller = new AbortController();
    const pending = stftAsync(signal, options, { sliceMs: 0, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe('Goertzel projection', () => {
  it('recovers amplitude and phase of an exact carrier', () => {
    const window = RATE / 5;
    const { amplitude, phase } = goertzel(tone(2200, window, 0.37, 0.7), 2200, RATE);
    // The test tone is float32, which limits agreement to about seven digits.
    expect(amplitude).toBeCloseTo(0.37, 6);
    expect(phase).toBeCloseTo(0.7, 6);
  });

  it('agrees with the engine’s least-squares fit over whole cycles', () => {
    const signal = encode(1.7, idealConfig, 1.3);
    expect(goertzel(signal, idealConfig.frequency, idealConfig.sampleRate).amplitude)
      .toBeCloseTo(estimateAmplitude(signal, idealConfig).amplitude, 6);
  });

  it('separates carriers on the 5 Hz grid within a 200 ms window', () => {
    const window = RATE / 5;
    const signal = mix(tone(1045, window, 1), tone(1050, window, 0.25, 1), tone(3520, window, 0.5, 2));
    expect(goertzel(signal, 1045, RATE).amplitude).toBeCloseTo(1, 5);
    expect(goertzel(signal, 1050, RATE).amplitude).toBeCloseTo(0.25, 5);
    expect(goertzel(signal, 3520, RATE).amplitude).toBeCloseTo(0.5, 5);
    expect(goertzel(signal, 2200, RATE).amplitude).toBeLessThan(1e-5);
  });

  it('reads a sub-range and returns zero for silence', () => {
    const signal = new Float32Array(2 * 9600);
    signal.set(tone(2200, 9600, 0.6), 9600);
    expect(goertzel(signal, 2200, RATE, 0, 9600).amplitude).toBe(0);
    expect(goertzel(signal, 2200, RATE, 9600, 9600).amplitude).toBeCloseTo(0.6, 6);
    expect(goertzel(new Float32Array(0), 2200, RATE).amplitude).toBe(0);
  });
});

describe('peak finder', () => {
  it('locates an off-bin tone far more finely than the bin spacing', () => {
    const binHz = RATE / 2048;
    for (const frequency of [1045, 2200, 3137.5]) {
      const peak = findPeak(new FrameAnalyzer(2048).column(tone(frequency, 2048, 0.5)), binHz, 200, 8000)!;
      expect(Math.abs(peak.frequency - frequency)).toBeLessThan(binHz / 10);
      expect(peak.magnitude).toBeCloseTo(0.5, 1);
    }
  });

  it('respects the search band and reports nothing for silence', () => {
    const binHz = RATE / 2048;
    const column = new FrameAnalyzer(2048).column(mix(tone(500, 2048), tone(3000, 2048, 0.2)));
    expect(findPeak(column, binHz, 2000, 4000)!.frequency).toBeCloseTo(3000, -1);
    expect(findPeak(column, binHz)!.frequency).toBeCloseTo(500, -1);
    expect(findPeak(new Float32Array(1025), binHz)).toBeNull();
  });

  it('converts magnitudes to decibels', () => {
    expect(toDecibels(1)).toBe(0);
    expect(toDecibels(2)).toBeCloseTo(6.0206, 4);
    expect(toDecibels(0)).toBe(-Infinity);
  });
});
