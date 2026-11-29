// Canvas rendering of a board: one square per cell, one row per generation.
import { INHERITED, ORIGIN, type Board } from './board';

export interface Layout { cell: number; width: number; height: number }

export const COLOURS = {
  background: '#080f19',
  off: '#111b2a',
  offInCone: '#22161f',
  pending: '#0b131f',
  simulated: '#63d5ee',
  physical: '#6bdab0',
  originOn: '#ff7489',
  originOff: '#5a1a28',
  inheritedOn: '#b34a61',
  inheritedOff: '#3c1823',
  mark: '#fff4f6',
  cursor: '#e8b56a',
  threshold: '#e8b56a',
  muted: '#7e90a6',
};

// Square cells sized to fit `maxWidth` by `maxHeight` CSS pixels.
export function layoutFor(cells: number, rows: number, maxWidth: number, maxHeight: number): Layout {
  const cell = Math.max(4, Math.min(28, Math.floor(Math.min(maxWidth / cells, maxHeight / rows))));
  return { cell, width: cell * cells, height: cell * rows };
}

// Sizes the backing store for the device's pixel ratio and returns a context in CSS pixels.
export function prepareCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.aspectRatio = `${width} / ${height}`;
  }
  const context = canvas.getContext('2d');
  context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  return context;
}

// `cursorRow` is the generation being computed next, marked with a line; null hides it.
export function drawBoard(context: CanvasRenderingContext2D, board: Board, layout: Layout, cursorRow: number | null) {
  const { cell } = layout;
  const gap = cell >= 6 ? 1 : 0;
  const on = board.source === 'physical' ? COLOURS.physical : COLOURS.simulated;
  context.fillStyle = COLOURS.background;
  context.fillRect(0, 0, layout.width, layout.height);

  board.rows.forEach((row, generation) => {
    const y = generation * cell;
    row.forEach((bit, column) => {
      const x = column * cell;
      const mark = board.marks[generation][column];
      if (bit === null) context.fillStyle = COLOURS.pending;
      else if (mark === ORIGIN) context.fillStyle = bit ? COLOURS.originOn : COLOURS.originOff;
      else if (mark === INHERITED) context.fillStyle = bit ? COLOURS.inheritedOn : COLOURS.inheritedOff;
      else if (bit) context.fillStyle = on;
      else context.fillStyle = board.cone[generation][column] ? COLOURS.offInCone : COLOURS.off;
      context.fillRect(x, y, cell - gap, cell - gap);

      if (mark !== ORIGIN) return;
      // The cell where a scar starts: outlined, with a dot, whichever bit it shows.
      context.strokeStyle = COLOURS.originOn;
      context.lineWidth = 1;
      context.strokeRect(x + 0.5, y + 0.5, cell - gap - 1, cell - gap - 1);
      if (cell >= 6) {
        context.fillStyle = COLOURS.mark;
        const dot = Math.max(2, Math.round(cell / 4));
        context.fillRect(x + Math.floor((cell - gap - dot) / 2), y + Math.floor((cell - gap - dot) / 2), dot, dot);
      }
    });
  });

  if (cursorRow !== null && cursorRow < board.rows.length) {
    context.fillStyle = COLOURS.cursor;
    context.fillRect(0, cursorRow * cell - 1, layout.width, 1);
  }
}

// Bars of the fitted amplitude behind each cell of one generation, with the threshold line.
export function drawAmplitudes(context: CanvasRenderingContext2D, board: Board, generation: number, layout: Layout, height: number) {
  const { cell } = layout;
  const gap = cell >= 6 ? 1 : 0;
  const top = 2.2;  // amplitudes run from 0 (cancelled) to 2 (both speakers in phase)
  const scale = (amplitude: number) => Math.round(Math.min(amplitude, top) / top * (height - 2));
  context.fillStyle = COLOURS.background;
  context.fillRect(0, 0, layout.width, height);
  if (generation < 1) return;

  const amplitudes = board.amplitudes[generation];
  const on = board.source === 'physical' ? COLOURS.physical : COLOURS.simulated;
  let threshold = NaN;
  for (let column = 0; column < amplitudes.length; column++) {
    const amplitude = amplitudes[column];
    if (Number.isNaN(amplitude)) continue;
    threshold = board.thresholds[generation][column];
    const mark = board.marks[generation][column];
    const bar = Math.max(1, scale(amplitude));
    context.fillStyle = mark === ORIGIN ? COLOURS.originOn : mark === INHERITED ? COLOURS.inheritedOn
      : board.rows[generation][column] ? on : COLOURS.muted;
    context.fillRect(column * cell, height - bar, cell - gap, bar);
  }
  if (!Number.isNaN(threshold)) {
    context.fillStyle = COLOURS.threshold;
    context.fillRect(0, height - scale(threshold) - 1, layout.width, 1);
  }
}

// The cell under a pointer event, in board coordinates.
export function cellAt(canvas: HTMLCanvasElement, layout: Layout, clientX: number, clientY: number): { generation: number; cell: number } | null {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const cell = Math.floor((clientX - box.left) / box.width * layout.width / layout.cell);
  const generation = Math.floor((clientY - box.top) / box.height * layout.height / layout.cell);
  const inside = cell >= 0 && cell * layout.cell < layout.width && generation >= 0 && generation * layout.cell < layout.height;
  return inside ? { generation, cell } : null;
}
