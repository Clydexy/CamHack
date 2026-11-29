import { describe, expect, it } from 'vitest';
import { noteFrequency, pentatonic } from '../../shared/music';
import { axisFor, describePitch, formatHz, frequencyAt, frequencyTicks, pianoKeys, positionOf, type FrequencyAxis } from './axis';
import { colourAt, colourLut, cssColour } from './colormap';
import { layoutFor } from './overlay';
import { ColumnRasteriser, levelOf, magnitudeAt, sameSpec, type RasterSpec } from './raster';
import { FrameAnalyzer } from './stft';

const linear: FrequencyAxis = { scale: 'linear', min: 0, max: 6000 };
const log: FrequencyAxis = { scale: 'log', min: 250, max: 6000 };

describe('colour map', () => {
  // Relative luminance of an sRGB colour (WCAG definition).
  const luminance = ([r, g, b]: number[]) => {
    const lin = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };

  it('gets steadily brighter from silence to full level', () => {
    let previous = -1;
    for (let step = 0; step <= 255; step++) {
      const current = luminance(colourAt(step / 255));
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }
    expect(luminance(colourAt(0))).toBeLessThan(0.01);
    expect(luminance(colourAt(1))).toBeGreaterThan(0.85);
  });

  it('stays inside the sRGB gamut and clamps out-of-range levels', () => {
    for (let step = 0; step <= 100; step++) for (const channel of colourAt(step / 100)) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
    expect(colourAt(-3)).toEqual(colourAt(0));
    expect(colourAt(7)).toEqual(colourAt(1));
  });

  it('fills a 256-entry opaque lookup table', () => {
    expect(colourLut.length).toBe(1024);
    for (let index = 0; index < 256; index++) expect(colourLut[index * 4 + 3]).toBe(255);
    expect(cssColour(0)).toMatch(/^rgb\(\d+ \d+ \d+\)$/);
  });
});

describe('frequency axis', () => {
  it('maps frequencies to positions and back on both scales', () => {
    for (const axis of [linear, log]) for (const frequency of [300, 1045, 2200, 5999]) {
      expect(frequencyAt(axis, positionOf(axis, frequency))).toBeCloseTo(frequency, 6);
    }
    expect(positionOf(linear, 3000)).toBeCloseTo(0.5, 12);
    // On the log axis every octave takes the same height.
    expect(positionOf(log, 2000) - positionOf(log, 1000)).toBeCloseTo(positionOf(log, 1000) - positionOf(log, 500), 12);
  });

  it('labels a linear axis with round hertz values', () => {
    const ticks = frequencyTicks(linear, 7);
    expect(ticks.map(tick => tick.frequency)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000]);
    expect(ticks.map(tick => tick.label)).toEqual(['0', '1k', '2k', '3k', '4k', '5k', '6k']);
    expect(frequencyTicks({ scale: 'linear', min: 0, max: 5000 }, 12).map(tick => tick.label)).toContain('2.5k');
  });

  it('labels a piano-roll axis with note names', () => {
    expect(frequencyTicks(log, 6).map(tick => tick.label)).toEqual(['C4', 'C5', 'C6', 'C7', 'C8']);
    const dense = frequencyTicks(log, 20);
    expect(dense.map(tick => tick.label)).toContain('G6');
    expect(dense.length).toBeLessThanOrEqual(20);
    for (const tick of dense) expect(tick.frequency).toBeCloseTo(noteFrequency(tick.label), 6);
  });

  it('names the nearest note and the offset in cents', () => {
    expect(describePitch(440)).toEqual({ note: 'A4', cents: 0 });
    expect(describePitch(2200)).toEqual({ note: 'C#7', cents: -14 });
    expect(describePitch(noteFrequency('C6') * 2 ** (30 / 1200))).toEqual({ note: 'C6', cents: 30 });
    expect(formatHz(2200.4)).toBe('2200 Hz');
    expect(formatHz(12000)).toBe('12.0 kHz');
  });

  it('lays out one piano key per semitone, with the black keys marked', () => {
    const keys = pianoKeys({ scale: 'log', min: noteFrequency('C4') * 2 ** (-0.5 / 12), max: noteFrequency('B4') * 2 ** (0.5 / 12) });
    expect(keys.length).toBe(12);
    expect(keys.map(key => key.black)).toEqual([false, true, false, true, false, false, true, false, true, false, true, false]);
    expect(keys[0].high).toBeCloseTo(keys[1].low, 9);
  });

  it('chooses a range that holds every carrier below Nyquist', () => {
    const tune = pentatonic('C6', 10);
    for (const scale of ['linear', 'log'] as const) {
      const axis = axisFor(scale, tune, 24000);
      for (const carrier of [...tune, 2200]) {
        expect(positionOf(axis, carrier)).toBeGreaterThan(0.05);
        expect(positionOf(axis, carrier)).toBeLessThan(0.95);
      }
    }
    expect(axisFor('linear', [2200], 24000)).toEqual({ scale: 'linear', min: 0, max: 5000 });
    expect(axisFor('linear', [10000], 24000).max).toBe(12000);
    expect(axisFor('linear', [1500], 4000).max).toBe(4000);
    expect(axisFor('log', [300], 24000).min).toBeLessThan(150);
  });
});

describe('column rasteriser', () => {
  const RATE = 48000;
  const binHz = RATE / 2048;
  const tone = (frequency: number, amplitude = 1) =>
    new FrameAnalyzer(2048).column(Float32Array.from({ length: 2048 }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / RATE)));
  const spec = (axis: FrequencyAxis, rows = 300): RasterSpec => ({ rows, axis, binHz, floorDb: -60, ceilDb: 0 });
  const brightestRow = (indices: Uint8Array) => indices.indexOf(Math.max(...indices));

  it('maps levels between the floor and the ceiling', () => {
    expect(levelOf(1, -60, 0)).toBe(1);
    expect(levelOf(0.001, -60, 0)).toBeCloseTo(0, 9);
    expect(levelOf(10 ** (-30 / 20), -60, 0)).toBeCloseTo(0.5, 9);
    expect(levelOf(0, -60, 0)).toBe(0);
    expect(levelOf(NaN, -60, 0)).toBe(0);
    expect(levelOf(5, -60, 0)).toBe(1);
  });

  it('interpolates magnitudes between bins and is silent outside the column', () => {
    const column = Float32Array.from([0, 2, 4]);
    expect(magnitudeAt(column, 0.5)).toBe(1);
    expect(magnitudeAt(column, 2)).toBe(4);
    expect(magnitudeAt(column, 2.5)).toBe(0);
    expect(magnitudeAt(column, -1)).toBe(0);
  });

  it('puts a 2200 Hz tone on the right row of a linear and a log axis', () => {
    for (const axis of [linear, log]) {
      const indices = new ColumnRasteriser(spec(axis)).indices(tone(2200));
      const row = brightestRow(indices);
      const expected = (1 - positionOf(axis, 2200)) * 300;
      expect(Math.abs(row + 0.5 - expected)).toBeLessThan(3);
      expect(indices[row]).toBeGreaterThan(240);
      // Far from the tone the picture is dark.
      expect(indices[Math.round((1 - positionOf(axis, 4500)) * 300)]).toBeLessThan(10);
    }
  });

  it('keeps a narrow carrier visible when many bins share one row', () => {
    const indices = new ColumnRasteriser(spec(linear, 24)).indices(tone(2200, 0.5));
    expect(Math.max(...indices)).toBeGreaterThan(220);
    expect(brightestRow(indices)).toBe(Math.floor((1 - 2200 / 6000) * 24));
  });

  it('paints silence, short columns and missing bins in the darkest colour', () => {
    const rasteriser = new ColumnRasteriser(spec(linear, 50));
    expect(Array.from(rasteriser.indices(new Float32Array(1025)))).toEqual(new Array(50).fill(0));
    expect(Array.from(rasteriser.indices(new Float32Array(1)))).toEqual(new Array(50).fill(0));
    // A column that stops at 3 kHz leaves the rows above it dark.
    const truncated = tone(2200).slice(0, Math.round(3000 / binHz));
    const indices = rasteriser.indices(truncated);
    expect(Math.max(...indices.slice(0, 20))).toBe(0);
    expect(Math.max(...indices)).toBeGreaterThan(240);
  });

  it('writes RGBA pixels at the requested offset and stride', () => {
    const rasteriser = new ColumnRasteriser(spec(linear, 40));
    const column = tone(2200);
    const strip = new Uint8ClampedArray(40 * 4);
    rasteriser.paint(column, strip);
    const width = 5;
    const image = new Uint8ClampedArray(width * 40 * 4);
    rasteriser.paint(column, image, 3 * 4, width * 4);
    const row = brightestRow(rasteriser.indices(column));
    for (const at of [row, 0, 39]) {
      const pixel = Array.from(strip.slice(at * 4, at * 4 + 4));
      expect(Array.from(image.slice((at * width + 3) * 4, (at * width + 3) * 4 + 4))).toEqual(pixel);
      expect(pixel[3]).toBe(255);
    }
    expect(Array.from(strip.slice(row * 4, row * 4 + 3))).toEqual(Array.from(colourLut.slice(rasteriser.indices(column)[row] * 4, rasteriser.indices(column)[row] * 4 + 3)));
    // Pixels of the other columns of the image are untouched.
    expect(image[0]).toBe(0);
  });

  it('compares raster specs by value', () => {
    expect(sameSpec(spec(linear), spec({ ...linear }))).toBe(true);
    expect(sameSpec(spec(linear), spec(log))).toBe(false);
    expect(sameSpec(spec(linear), { ...spec(linear), floorDb: -70 })).toBe(false);
    expect(sameSpec(null, spec(linear))).toBe(false);
  });
});

describe('plot layout', () => {
  it('snaps the plot to device pixels at fractional ratios', () => {
    for (const ratio of [1, 1.25, 1.5, 2, 3]) {
      const { plot } = layoutFor(1003, 437, 62, ratio);
      for (const value of [plot.x, plot.y, plot.width, plot.height]) expect(value * ratio).toBeCloseTo(Math.round(value * ratio), 9);
      expect(plot.x + plot.width).toBeLessThanOrEqual(1003);
      expect(plot.y + plot.height).toBeLessThanOrEqual(437);
    }
  });
});
