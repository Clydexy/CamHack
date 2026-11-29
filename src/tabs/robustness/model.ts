// The disturbance model and the strategies under test. Everything here is plain data;
// the sample-level physics is in room.ts and the decisions are in strategy.ts.

export const SAMPLE_RATE = 48000;

// The Monte Carlo uses a 10 ms capture window instead of the hardware's 200 ms so that a
// sweep finishes in seconds. Every carrier below holds whole cycles in both windows, so
// phase effects are identical; only noise averages less (by a factor of sqrt(20)).
export const WINDOW = 480;

// Carrier 0 is the one single-carrier strategies use: 2.2 kHz, the hardware runner's carrier.
// The other two are spread to either side for the frequency-diversity vote.
export const CARRIERS = [2200, 1500, 3100] as const;
export const REFERENCE_CARRIER = CARRIERS[0];

// One playback segment on hardware: every capture, retry and pilot tone costs this much.
export const SEGMENT_SECONDS = 0.512;

export interface Disturbance {
  /** Random phase error of the right speaker, drawn per capture, uniform in ±jitterDeg. */
  jitterDeg: number;
  /**
   * `independent`: each carrier draws its own jitter (a moving reflector changes each
   * frequency's phase differently). `common`: one time shift per capture, so every carrier
   * moves together and the error scales with its frequency.
   */
  jitterModel: 'independent' | 'common';
  /** Extra path of the right speaker in microseconds; a phase error of 360° × f × delay. */
  mismatchUs: number;
  /** Growth of that delay over the run, quoted as degrees per minute at REFERENCE_CARRIER. */
  driftDegPerMin: number;
  /** Uniform microphone noise in ±noise, where one speaker alone has amplitude 1. */
  noise: number;
}

export const CALM: Disturbance = { jitterDeg: 0, jitterModel: 'independent', mismatchUs: 0, driftDegPerMin: 0, noise: 0 };

export type StrategyId = 'baseline' | 'retry' | 'diversity' | 'pilot'
  | 'retry+diversity' | 'retry+pilot' | 'diversity+pilot' | 'all';

export interface Strategy {
  id: StrategyId;
  label: string;
  retry: boolean;
  diversity: boolean;
  pilot: boolean;
}

const strategy = (id: StrategyId, label: string, retry: boolean, diversity: boolean, pilot: boolean): Strategy =>
  ({ id, label, retry, diversity, pilot });

export const STRATEGIES: Strategy[] = [
  strategy('baseline', 'Baseline', false, false, false),
  strategy('retry', 'Retry', true, false, false),
  strategy('diversity', 'Diversity', false, true, false),
  strategy('pilot', 'Pilot', false, false, true),
  strategy('retry+diversity', 'Retry + diversity', true, true, false),
  strategy('retry+pilot', 'Retry + pilot', true, false, true),
  strategy('diversity+pilot', 'Diversity + pilot', false, true, true),
  strategy('all', 'All three', true, true, true),
];

export const strategyById = (id: StrategyId) => STRATEGIES.find(item => item.id === id)!;

export interface StrategyParams {
  /** Retry while the combined amplitude is closer than this to the threshold. */
  retryMargin: number;
  /** How the captures of one gate are combined; see `combine` in strategy.ts. */
  retryCombine: 'strongest' | 'mean';
  /** Extra captures a gate may spend (k). */
  maxRetries: number;
  /** Gates between left/right pilot pairs (N). */
  pilotEvery: number;
  /** Left/right pairs averaged before the first gate. */
  pilotStartPairs: number;
  /** Weight of a new pilot against the running estimate; 1 replaces it outright. */
  pilotBlend: number;
}

export const DEFAULT_PARAMS: StrategyParams = {
  retryMargin: 0.35, retryCombine: 'strongest', maxRetries: 2, pilotEvery: 8, pilotStartPairs: 3, pilotBlend: 0.4,
};

/** Phase error in degrees that a delay of `microseconds` causes at `frequency`. */
export const delayToDegrees = (microseconds: number, frequency: number = REFERENCE_CARRIER) =>
  360 * frequency * microseconds * 1e-6;

/** Delay growth in seconds per second for a drift quoted in degrees per minute at the reference carrier. */
export const driftPerSecond = (driftDegPerMin: number) => driftDegPerMin / 360 / REFERENCE_CARRIER / 60;
