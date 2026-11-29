// Recomputes the simulated run whenever its inputs change, without blocking the page.
import { useEffect, useState } from 'react';
import type { Circuit } from '../../engine/circuit';
import { pacer, performRun, type AcousticRun, type RunSettings } from './engine';
import type { Schedule } from './schedule';

// Slider drags arrive many times a second; wait this long for them to settle.
const SETTLE_MS = 40;

export function useAcousticRun(circuit: Circuit, schedule: Schedule, settings: RunSettings) {
  const [run, setRun] = useState<AcousticRun | null>(null);
  const [computing, setComputing] = useState(true);
  const { a, b, phase, jitter, bass } = settings;
  useEffect(() => {
    let cancelled = false;
    setComputing(true);
    const timer = setTimeout(() => {
      void performRun(circuit, schedule, { a, b, phase, jitter, bass }, { cancelled: () => cancelled, breathe: pacer() })
        .then(result => {
          if (!result || cancelled) return;
          setRun(result);
          setComputing(false);
        });
    }, SETTLE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [circuit, schedule, a, b, phase, jitter, bass]);
  return { run, computing };
}
