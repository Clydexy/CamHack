import { useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import type { RenderJob } from './job';
import { buildPalette, paintCounts } from './palette';

interface PictureProps {
  job: RenderJob;
  counts: Uint16Array;
  /** Paint pixels that differ from these counts in the divergence colour. */
  compareWith?: Uint16Array;
  /** Changes whenever `counts` has new pixels (the array itself is mutated in place). */
  revision: number;
  selected: number | null;
  onSelect(index: number): void;
  label: string;
  badge: ReactNode;
}

/** One escape-count image, drawn at render resolution and scaled up with hard pixels. */
export function Picture({ job, counts, compareWith, revision, selected, onSelect, label, badge }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = useMemo(() => buildPalette(job.limit), [job.limit]);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const image = context.createImageData(job.width, job.height);
    paintCounts(new Uint32Array(image.data.buffer), counts, palette, compareWith);
    context.putImageData(image, 0, 0);
  }, [job, counts, compareWith, palette, revision]);

  const select = (event: MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const column = Math.min(job.width - 1, Math.max(0, Math.floor((event.clientX - box.left) / box.width * job.width)));
    const row = Math.min(job.height - 1, Math.max(0, Math.floor((event.clientY - box.top) / box.height * job.height)));
    onSelect(row * job.width + column);
  };

  const marker = selected === null ? null : {
    left: `${((selected % job.width) + 0.5) / job.width * 100}%`,
    top: `${(Math.floor(selected / job.width) + 0.5) / job.height * 100}%`,
  };

  return <figure className="mandelbrot-picture">
    <figcaption><span>{label}</span>{badge}</figcaption>
    <div className="mandelbrot-frame" style={{ aspectRatio: `${job.width} / ${job.height}` }}>
      <canvas ref={canvas} width={job.width} height={job.height} onClick={select}
        role="img" aria-label={`${label}. Click a pixel to inspect it.`}/>
      {marker && <i className="mandelbrot-marker" style={marker}/>}
    </div>
  </figure>;
}
