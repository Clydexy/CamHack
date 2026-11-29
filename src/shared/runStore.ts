// The Multiplier tab publishes its latest run here so other tabs can visualise it.
import { useSyncExternalStore } from 'react';
import type { Circuit, Trace } from '../engine/circuit';

export interface MultiplierRun {
  circuit: Circuit; traces: Trace[]; a: number; b: number; width: number;
  physical: boolean; carriers: number; running: boolean;
  // Final event of a physical run (report without the trace), e.g. `calibrations` with the
  // constructive phase measured at each pilot. Undefined for simulated runs.
  summary?: Record<string, unknown>;
}

let current: MultiplierRun | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function publishRun(run: MultiplierRun) { current = run; listeners.forEach(listener => listener()); }
export const latestRun = () => current;
export function useMultiplierRun(): MultiplierRun | null { return useSyncExternalStore(subscribe, latestRun); }
