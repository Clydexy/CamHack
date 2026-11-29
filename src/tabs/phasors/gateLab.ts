// One acoustic gate, measured: run it through the engine and fit the three arrows
// (left speaker, right speaker, microphone) from the captured samples.
import {
  acousticGate, idealConfig, type AcousticBackend, type AcousticConfig, type Bit, type GateType,
} from '../../engine/acoustic';
import { fitPhasor, type PhasorFit } from './phasor';

export const GATE_TYPES: GateType[] = ['AND', 'OR', 'XOR', 'NOT'];

/** What the gate should output. Used only to mark readings right or wrong, never to make them. */
export function truthTable(type: GateType, inputs: Bit[]): Bit {
  const [a, b] = inputs;
  switch (type) {
    case 'AND': return (a & b) as Bit;
    case 'OR': return (a | b) as Bit;
    case 'XOR': return (a ^ b) as Bit;
    case 'NOT': return (1 - a) as Bit;
  }
}

export function inputCombinations(type: GateType): Bit[][] {
  return type === 'NOT' ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
}

/**
 * The backend's generator gives neighbouring seeds almost the same first draw, which
 * is the one that sets a capture's jitter. Scrambling keeps captures independent.
 */
export function mixSeed(seed: number, index: number): number {
  let hash = (seed + Math.imul(index, 0x9e3779b1)) | 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export interface GateSettings {
  phase: number; leftGain: number; rightGain: number; noise: number; jitter: number; seed: number;
}

export const defaultSettings: GateSettings = { phase: 0, leftGain: 1, rightGain: 1, noise: 0, jitter: 0, seed: 1 };

export function configFor(settings: GateSettings): AcousticConfig {
  const { phase, leftGain, rightGain, noise, jitter } = settings;
  return { ...idealConfig, phase, leftGain, rightGain, noise, jitter, seed: mixSeed(settings.seed, Math.round(phase)) };
}

export interface GateReading {
  type: GateType;
  inputs: Bit[];
  left: PhasorFit;
  right: PhasorFit;
  /** The microphone's phasor: what the detector actually measures. */
  sum: PhasorFit;
  threshold: number;
  output: Bit | null;
  expected: Bit;
  correct: boolean;
}

export async function readGate(type: GateType, inputs: Bit[], config: AcousticConfig, backend: AcousticBackend): Promise<GateReading> {
  const capture = await acousticGate(type, inputs, config, backend);
  const expected = truthTable(type, inputs);
  return {
    type, inputs,
    left: fitPhasor(capture.left, config),
    right: fitPhasor(capture.right, config),
    sum: fitPhasor(capture.microphone, config),
    threshold: capture.threshold,
    output: capture.output,
    expected,
    correct: capture.output === expected,
  };
}

/** The gate at every input combination, under the same conditions. */
export function readTruthTable(type: GateType, config: AcousticConfig, backend: AcousticBackend): Promise<GateReading[]> {
  return Promise.all(inputCombinations(type).map(inputs => readGate(type, inputs, config, backend)));
}

export interface SweepPoint { phase: number; sum: PhasorFit; output: Bit | null }

/** Lets a long computation hand control back to the page between chunks, and be abandoned. */
export interface RunHooks {
  /** Called between chunks; resolve to continue. */
  pause?: () => Promise<void>;
  cancelled?: () => boolean;
  /** Steps per chunk. */
  chunk?: number;
}

/**
 * Captures the gate at each whole degree of phase error from 0° to 360°. Every step
 * is its own capture with its own noise and jitter, as it would be on hardware.
 * Returns null if cancelled.
 */
export async function sweepPhase(type: GateType, inputs: Bit[], settings: GateSettings, backend: AcousticBackend, hooks: RunHooks = {}): Promise<SweepPoint[] | null> {
  const points: SweepPoint[] = [];
  const chunk = hooks.chunk ?? 90;
  for (let phase = 0; phase <= 360; phase++) {
    if (phase > 0 && phase % chunk === 0) {
      await hooks.pause?.();
      if (hooks.cancelled?.()) return null;
    }
    const config = configFor({ ...settings, phase });
    const capture = await acousticGate(type, inputs, config, backend);
    points.push({ phase, sum: fitPhasor(capture.microphone, config), output: capture.output });
  }
  return points;
}

export interface BitFlip { phase: number; from: Bit | null; to: Bit | null }

/** Phase errors at which the decoded bit differs from the step before. */
export function findFlips(points: SweepPoint[]): BitFlip[] {
  const flips: BitFlip[] = [];
  for (let n = 1; n < points.length; n++) {
    if (points[n].output !== points[n - 1].output) {
      flips.push({ phase: points[n].phase, from: points[n - 1].output, to: points[n].output });
    }
  }
  return flips;
}
