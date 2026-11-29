// Finds the loudest spectral peak and refines its frequency between bins.

export interface Peak { frequency: number; magnitude: number }

// A parabola through the log-magnitudes of the top bin and its neighbours locates a
// Hann-windowed tone to a small fraction of a bin.
export function findPeak(column: ArrayLike<number>, binHz: number, minHz = 0, maxHz = Infinity): Peak | null {
  const first = Math.max(1, Math.ceil(minHz / binHz));
  const last = Math.min(column.length - 2, Math.floor(maxHz / binHz));
  let top = -1;
  for (let bin = first; bin <= last; bin++) {
    if (column[bin] > 0 && (top < 0 || column[bin] > column[top])) top = bin;
  }
  if (top < 0) return null;
  const below = column[top - 1];
  const above = column[top + 1];
  if (!(below > 0) || !(above > 0)) return { frequency: top * binHz, magnitude: column[top] };
  const a = Math.log(below);
  const b = Math.log(column[top]);
  const c = Math.log(above);
  const curvature = a - 2 * b + c;
  const shift = curvature < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / curvature)) : 0;
  return { frequency: (top + shift) * binHz, magnitude: Math.exp(b - 0.25 * (a - c) * shift) };
}

export const toDecibels = (magnitude: number) => magnitude > 0 ? 20 * Math.log10(magnitude) : -Infinity;
