// Goertzel's recurrence: the signal's projection onto one exact frequency, which need not sit on
// an FFT bin. This is how the carriers themselves are read.

export interface Projection {
  // Amplitude A and phase φ (radians) of the component A·sin(ωn + φ), n counted from `start`.
  amplitude: number;
  phase: number;
}

export function goertzel(samples: ArrayLike<number>, frequency: number, sampleRate: number,
  start = 0, length = samples.length - start): Projection {
  if (length < 1) return { amplitude: 0, phase: 0 };
  const omega = 2 * Math.PI * frequency / sampleRate;
  const coefficient = 2 * Math.cos(omega);
  let previous = 0;
  let beforePrevious = 0;
  for (let index = start; index < start + length; index++) {
    const state = samples[index] + coefficient * previous - beforePrevious;
    beforePrevious = previous;
    previous = state;
  }
  // previous − e^(−iω)·beforePrevious equals e^(iω(N−1))·X(ω); undo that rotation to get X(ω).
  const real = previous - beforePrevious * Math.cos(omega);
  const imaginary = beforePrevious * Math.sin(omega);
  const rotation = -omega * (length - 1);
  const xr = real * Math.cos(rotation) - imaginary * Math.sin(rotation);
  const xi = real * Math.sin(rotation) + imaginary * Math.cos(rotation);
  return { amplitude: 2 * Math.hypot(xr, xi) / length, phase: Math.atan2(xi, xr) + Math.PI / 2 };
}
