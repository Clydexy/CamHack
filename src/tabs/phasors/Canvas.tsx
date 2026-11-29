import { useEffect, useRef, type CanvasHTMLAttributes } from 'react';
import { prepareCanvas } from './planeCanvas';

interface CanvasProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'width' | 'height'> {
  width: number;
  height: number;
  /** Called with a cleared context in CSS pixels. Give it a stable identity (useCallback). */
  draw: (context: CanvasRenderingContext2D) => void;
  label: string;
}

/** A canvas that redraws when `draw` changes and stays sharp on high-density displays. */
export function Canvas({ width, height, draw, label, style, ...rest }: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const context = prepareCanvas(canvas.current, width, height);
    if (context) draw(context);
  }, [draw, width, height]);
  // The width caps the canvas and the aspect ratio keeps it square as the card narrows.
  return <canvas ref={canvas} role="img" aria-label={label}
    style={{ width, aspectRatio: `${width} / ${height}`, ...style }} {...rest}/>;
}
