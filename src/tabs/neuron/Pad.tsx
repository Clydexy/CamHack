import { useRef, type PointerEvent } from 'react';
import { GRID, PIXEL_COUNT } from './model';

interface PadProps {
  pixels: Float32Array;
  // Called for every cell the pointer paints; `value` is 1 to light a cell, 0 to clear it.
  onPaint: (index: number, value: number) => void;
}

interface Stroke { value: number; column: number; row: number }

// Click or drag to paint. A stroke that starts on a lit cell erases instead.
export function Pad({ pixels, onPaint }: PadProps) {
  const stroke = useRef<Stroke | null>(null);

  // Pointer position in cell units, e.g. (2.5, 0.5) is the middle of column 2 in the top row.
  const locate = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { column: (event.clientX - box.left) / box.width * GRID, row: (event.clientY - box.top) / box.height * GRID };
  };
  const cell = (column: number, row: number) => {
    const clamp = (value: number) => Math.min(GRID - 1, Math.max(0, Math.floor(value)));
    return clamp(row) * GRID + clamp(column);
  };

  const begin = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const { column, row } = locate(event);
    const value = pixels[cell(column, row)] > 0.5 ? 0 : 1;
    stroke.current = { value, column, row };
    onPaint(cell(column, row), value);
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const from = stroke.current;
    if (!from) return;
    const to = locate(event);
    // A fast pointer skips cells between two events, so paint along the line it travelled.
    const steps = Math.max(1, Math.ceil(2 * Math.hypot(to.column - from.column, to.row - from.row)));
    for (let step = 1; step <= steps; step++) {
      const along = step / steps;
      onPaint(cell(from.column + (to.column - from.column) * along, from.row + (to.row - from.row) * along), from.value);
    }
    stroke.current = { ...from, ...to };
  };
  const end = () => { stroke.current = null; };

  return <div className="neuron-pad" role="img" aria-label={`${GRID} by ${GRID} drawing pad`}
    onPointerDown={begin} onPointerMove={drag} onPointerUp={end} onPointerCancel={end}>
    {Array.from({ length: PIXEL_COUNT }, (_, index) =>
      <span key={index} className="neuron-cell"><i style={{ opacity: pixels[index] }}/></span>)}
  </div>;
}
