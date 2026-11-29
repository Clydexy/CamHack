// Off-screen canvases holding the rasterised spectrogram, one pixel per column. The visible
// canvas stretches them to its plot area, so panning, hovering and axis labels never redo the maths.
import { ColumnRasteriser, sameSpec, type RasterSpec } from './raster';
import { theme } from './theme';

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  return [canvas, canvas.getContext('2d')!];
}

// Rasterises one column into a 1-pixel-wide strip and copies it onto a canvas.
class StripPainter {
  private readonly rasteriser: ColumnRasteriser;
  private readonly strip: ImageData;

  constructor(readonly spec: RasterSpec) {
    this.rasteriser = new ColumnRasteriser(spec);
    this.strip = new ImageData(1, Math.max(1, spec.rows));
  }

  paint(context: CanvasRenderingContext2D, column: Float32Array, x: number) {
    this.rasteriser.paint(column, this.strip.data);
    context.putImageData(this.strip, x, 0);
  }
}

// A whole recording, all columns side by side. Columns already painted are recognised by
// identity, so appending to a run costs only the new columns.
export class StaticHeat {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private painter: StripPainter | null = null;
  private painted: Float32Array[] = [];

  constructor() { [this.canvas, this.context] = createCanvas(1, 1); }

  update(spec: RasterSpec, columns: Float32Array[]) {
    if (!this.painter || !sameSpec(this.painter.spec, spec)) {
      this.painter = new StripPainter(spec);
      this.painted = [];
    }
    if (this.canvas.height !== spec.rows || this.canvas.width < columns.length) {
      const keep = this.canvas.height === spec.rows && this.painted.length > 0;
      const [canvas, context] = createCanvas(Math.max(columns.length, Math.ceil(this.canvas.width * 1.5)), spec.rows);
      if (keep) context.drawImage(this.canvas, 0, 0); else this.painted = [];
      this.canvas = canvas;
      this.context = context;
    }
    for (let x = 0; x < columns.length; x++) {
      if (this.painted[x] !== columns[x]) this.painter.paint(this.context, columns[x], x);
    }
    this.painted = columns.slice();
  }

  // Draws every column across the given rectangle of the target.
  draw(target: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
    if (!this.painted.length || width <= 0 || height <= 0) return;
    target.imageSmoothingEnabled = true;
    target.drawImage(this.canvas, 0, 0, this.painted.length, this.canvas.height, x, y, width, height);
  }
}

// A scrolling window on a live signal. The canvas is used as a ring: each new column
// overwrites the oldest, and drawing stitches the two halves back into time order.
export class RingHeat {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private painter: StripPainter | null = null;
  private written = 0;

  constructor() { [this.canvas, this.context] = createCanvas(1, 1); }

  get capacity() { return this.canvas.width; }

  // Changes the geometry or colour scaling and repaints from `history` (oldest first).
  reset(spec: RasterSpec, capacity: number, history: Iterable<Float32Array>) {
    this.painter = new StripPainter(spec);
    [this.canvas, this.context] = createCanvas(capacity, spec.rows);
    this.context.fillStyle = theme.plot;
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.written = 0;
    for (const column of history) this.push(column);
  }

  matches(spec: RasterSpec, capacity: number) {
    return !!this.painter && sameSpec(this.painter.spec, spec) && this.canvas.width === Math.max(1, capacity);
  }

  push(column: Float32Array) {
    if (!this.painter) return;
    this.painter.paint(this.context, column, this.written % this.capacity);
    this.written++;
  }

  // Draws the newest column at the right edge of the rectangle, older ones to its left.
  draw(target: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
    if (!this.written || width <= 0 || height <= 0) return;
    const { capacity } = this;
    const scale = width / capacity;
    const filled = Math.min(this.written, capacity);
    const head = this.written % capacity;
    target.imageSmoothingEnabled = false;
    const piece = (from: number, count: number, slot: number) => {
      if (count > 0) target.drawImage(this.canvas, from, 0, count, this.canvas.height, x + slot * scale, y, count * scale, height);
    };
    if (this.written <= capacity) {
      piece(0, filled, capacity - filled);
    } else {
      piece(head, capacity - head, 0);
      piece(0, head, capacity - head);
    }
  }
}
