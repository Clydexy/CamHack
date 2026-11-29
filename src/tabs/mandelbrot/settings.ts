// The choices the tab offers, and what a new render starts from.
import type { Disturbance, RenderJob, View } from './job';

export interface Settings {
  width: number;
  bits: number;
  limit: number;
  view: string;
  disturbance: Disturbance;
}

export const RESOLUTIONS = [80, 120, 160, 240, 320];
export const WORD_SIZES = [10, 12, 14, 16, 20];
export const LIMITS = [16, 24, 32, 48, 64, 96];
export const ASPECT = 3 / 4;

export const VIEWS: Record<string, { label: string; view: View }> = {
  whole: { label: 'Whole set', view: { centerX: -0.7, centerY: 0, span: 3.2 } },
  seahorse: { label: 'Seahorse valley ×6', view: { centerX: -0.78, centerY: 0.14, span: 0.53 } },
  antenna: { label: 'Mini-set on the antenna ×10', view: { centerX: -1.76, centerY: 0, span: 0.32 } },
};

export const SYNCED: Disturbance = { phase: 0, drift: 0, jitter: 0, noise: 0 };

export interface Preset { id: string; label: string; note: string; disturbance: Disturbance }

// Tuned by eye on the whole-set view: XOR misreads 1,1 once the phase error nears 29°,
// and room noise smears that cliff into a band a few degrees wide.
export const PRESETS: Preset[] = [
  { id: 'perfect', label: 'Perfect sync', note: 'Both speakers exactly in phase, in a silent room.', disturbance: SYNCED },
  {
    id: 'drift', label: 'Slight drift',
    note: 'The right speaker slides 27° out of phase during the scan, in a noisy room.',
    disturbance: { phase: 0, drift: 27, jitter: 3, noise: 0.4 },
  },
  {
    id: 'lock', label: 'Losing lock',
    note: 'A steady 18° error with jitter: a few gates in 100,000 misread and the set already rots.',
    disturbance: { phase: 18, drift: 0, jitter: 5, noise: 0.3 },
  },
  {
    id: 'collapse', label: 'Collapse',
    note: 'A 125° error, as in the Multiplier tab: AND never fires and the fractal is gone.',
    disturbance: { phase: 125, drift: 0, jitter: 20, noise: 0.3 },
  },
];

export const DEFAULT_SETTINGS: Settings = { width: 160, bits: 12, limit: 32, view: 'whole', disturbance: SYNCED };

// A fixed seed: the same settings always give the same picture, glitches included.
const NOISE_SEED = 0x50485348;
let nextJobId = 1;

export function createJob(settings: Settings): RenderJob {
  return {
    id: nextJobId++,
    width: settings.width,
    height: Math.round(settings.width * ASPECT),
    bits: settings.bits,
    limit: settings.limit,
    view: VIEWS[settings.view].view,
    disturbance: { ...settings.disturbance },
    seed: NOISE_SEED,
  };
}

export const sameDisturbance = (a: Disturbance, b: Disturbance) =>
  a.phase === b.phase && a.drift === b.drift && a.jitter === b.jitter && a.noise === b.noise;
