// Turns magnitude columns into pixels: frequency along the rows, level through the colour map.
import { frequencyAt, type FrequencyAxis } from './axis';
import { colourLut } from './colormap';

export interface RasterSpec {
  // Pixel rows; row 0 is the top of the axis (highest frequency).
  rows: number;
  axis: FrequencyAxis;
  binHz: number;
  // Levels at or below floorDb take the darkest colour, at or above ceilDb the brightest.
  floorDb: number;
  ceilDb: number;
}

export function sameSpec(a: RasterSpec | null, b: RasterSpec): boolean {
  return !!a && a.rows === b.rows && a.binHz === b.binHz && a.floorDb === b.floorDb && a.ceilDb === b.ceilDb &&
    a.axis.scale === b.axis.scale && a.axis.min === b.axis.min && a.axis.max === b.axis.max;
}

const DECIBELS_PER_NEPER = 20 / Math.LN10;

// Maps a magnitude to 0..1 between the floor and the ceiling.
export function levelOf(magnitude: number, floorDb: number, ceilDb: number): number {
  if (!(magnitude > 0)) return 0;
  const level = (DECIBELS_PER_NEPER * Math.log(magnitude) - floorDb) / (ceilDb - floorDb);
  return level < 0 ? 0 : level > 1 ? 1 : level;
}

// Linear interpolation of a column at a fractional bin; silent outside the column.
export function magnitudeAt(column: ArrayLike<number>, bin: number): number {
  if (!(bin >= 0) || bin > column.length - 1) return 0;
  const below = Math.floor(bin);
  const above = Math.min(column.length - 1, below + 1);
  return column[below] + (column[above] - column[below]) * (bin - below);
}

export class ColumnRasteriser {
  // Fractional bins at the lower and upper edge of each pixel row.
  private readonly low: Float32Array;
  private readonly high: Float32Array;
  private readonly firstBin: number;
  private readonly lastBin: number;
  private levels = new Float32Array(0);

  constructor(readonly spec: RasterSpec, private readonly lut: Uint8ClampedArray = colourLut) {
    const { rows, axis, binHz } = spec;
    this.low = new Float32Array(rows);
    this.high = new Float32Array(rows);
    for (let row = 0; row < rows; row++) {
      this.low[row] = Math.max(0, frequencyAt(axis, 1 - (row + 1) / rows) / binHz);
      this.high[row] = Math.max(0, frequencyAt(axis, 1 - row / rows) / binHz);
    }
    this.firstBin = rows ? Math.floor(this.low[rows - 1]) : 0;
    this.lastBin = rows ? Math.ceil(this.high[0]) : 0;
  }

  // Colour-map index (0..255) of each row: the loudest bin the row covers, or an
  // interpolated value where rows are finer than bins. Taking the maximum keeps a
  // narrow carrier line visible however far the axis is squeezed.
  indices(column: ArrayLike<number>, out = new Uint8Array(this.spec.rows)): Uint8Array {
    const { floorDb, ceilDb, rows } = this.spec;
    const last = Math.min(this.lastBin, column.length - 1);
    if (last < this.firstBin) return out.fill(0);
    if (this.levels.length < last + 2) this.levels = new Float32Array(last + 2);
    const levels = this.levels;
    for (let bin = this.firstBin; bin <= last; bin++) levels[bin] = 255 * levelOf(column[bin], floorDb, ceilDb);
    const sample = (bin: number) => {
      if (bin >= last) return bin > last ? 0 : levels[last];
      const below = Math.floor(bin);
      return levels[below] + (levels[below + 1] - levels[below]) * (bin - below);
    };
    for (let row = 0; row < rows; row++) {
      const low = this.low[row];
      const high = this.high[row];
      let level = Math.max(sample(low), sample(high));
      for (let bin = Math.ceil(low); bin <= high && bin <= last; bin++) level = Math.max(level, levels[bin]);
      out[row] = level + 0.5;
    }
    return out;
  }

  // Writes one RGBA pixel per row into `out`, `stride` bytes apart starting at `offset`,
  // so a column can be painted into a one-pixel strip or straight into a wider image.
  paint(column: ArrayLike<number>, out: Uint8ClampedArray, offset = 0, stride = 4): void {
    const indices = this.indices(column, this.scratch ??= new Uint8Array(this.spec.rows));
    const lut = this.lut;
    for (let row = 0, at = offset; row < indices.length; row++, at += stride) {
      const colour = indices[row] * 4;
      out[at] = lut[colour]; out[at + 1] = lut[colour + 1]; out[at + 2] = lut[colour + 2]; out[at + 3] = 255;
    }
  }

  private scratch?: Uint8Array;
}
