// Keeps an acoustic reading of the pad up to date. A still channel is read once per change;
// a channel with jitter or noise (or with sound on) is captured again and again, each time
// with a fresh seed, so the scores move the way repeated real captures would.
import { useEffect, useRef, useState } from 'react';
import { SimulatedAcousticBackend } from '../../engine/acoustic';
import { capturePilot, channelConfig, infer, type Inference, type Pilot } from './inference';
import { spreadSeed } from './sweep';

export interface Disturbance { phase: number; jitter: number; noise: number }
export interface Reading { inference: Inference; captures: number }

export const CAPTURE_PERIOD_MS = 400;

const backend = new SimulatedAcousticBackend();
let pilot: Promise<Pilot> | null = null;
// The pilot chord is captured once, in sync, before anything is disturbed.
const sharedPilot = () => pilot ??= capturePilot(backend);

export function useInference(pixels: Float32Array, { phase, jitter, noise }: Disturbance, repeat: boolean, active: boolean): Reading | null {
  const [reading, setReading] = useState<Reading | null>(null);
  const captures = useRef(0);
  useEffect(() => {
    let current = true;
    const capture = async () => {
      const config = channelConfig({ phase, jitter, noise, seed: spreadSeed(captures.current) });
      const inference = await infer(pixels, config, await sharedPilot(), backend);
      if (current) setReading({ inference, captures: ++captures.current });
    };
    void capture();
    const timer = active && (repeat || jitter > 0 || noise > 0) ? window.setInterval(capture, CAPTURE_PERIOD_MS) : undefined;
    return () => { current = false; window.clearInterval(timer); };
  }, [pixels, phase, jitter, noise, repeat, active]);
  return reading;
}
