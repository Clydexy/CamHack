// Turns a multiplier run into one point per gate: the microphone's fitted phasor,
// normalised so the thresholds are the 0.5 and 1.5 rings.
import {
  idealConfig, seededRandom, type AcousticBackend, type Bit, type GateCapture, type GateType,
} from '../../engine/acoustic';
import { buildMultiplier, executeCircuit, type Circuit, type Trace } from '../../engine/circuit';
import { digitalReference } from '../../engine/reference';
import { mixSeed, truthTable } from './gateLab';
import { fitPhasor, meanDirection, phaseOf, rotatePhasor, scalePhasor, type Phasor, type PhasorFit } from './phasor';

/** The part of a published multiplier run this tab reads. */
export interface RunSource { circuit: Circuit; traces: Trace[]; a: number; b: number; physical: boolean }

export interface ConstellationPoint extends Phasor {
  index: number;
  id: string;
  type: GateType;
  inputs: Bit[];
  output: Bit | null;
  /** What the digital reference says this gate should output. */
  expected: Bit | null;
  /** Output differs from the digital reference. */
  wrong: boolean;
  /** Output differs from the gate's own truth table on the inputs it was given: the error started here. */
  misread: boolean;
  amplitude: number;
  phaseDeg: number;
  threshold: number;
  frequency: number;
}

/**
 * What 0° means on the plot.
 * - `carrier`: the transmitted carrier itself (simulation: nothing unknown in the path).
 * - `left-only`: the left speaker as heard on its own in this run.
 * - `both-on` / `right-only`: fallbacks when no gate played the left speaker alone.
 * - `none`: nothing loud enough to take a reference from; angles are raw.
 */
export type PhaseReference = 'carrier' | 'left-only' | 'both-on' | 'right-only' | 'none';

export interface Constellation {
  points: ConstellationPoint[];
  reference: PhaseReference;
  wrong: number;
  misread: number;
  /** Traces with no capture or an unusable one (failed microphone, invalid inputs). */
  unplotted: number;
  maxAmplitude: number;
}

// Captures are immutable once traced, and a run is republished after every gate,
// so each capture is fitted once and remembered.
const fits = new WeakMap<GateCapture, PhasorFit>();

function fitCapture(trace: Trace): PhasorFit | null {
  const capture = trace.capture;
  if (!capture) return null;
  let fit = fits.get(capture);
  if (!fit) { fit = fitPhasor(capture.microphone, capture.config); fits.set(capture, fit); }
  return fit.valid ? fit : null;
}

const AUDIBLE = 0.3;
const referenceOrder: PhaseReference[] = ['left-only', 'both-on', 'right-only', 'none'];

interface Heard { type: GateType; inputs: Bit[]; phasor: Phasor; amplitude: number }

/**
 * A real microphone's phase includes the speaker-to-microphone delay and the audio
 * round trip, which are arbitrary. This finds the direction of the left speaker heard
 * alone, so that angles can be measured from it instead.
 */
export function leftSpeakerDirection(gates: Heard[]): { degrees: number; reference: PhaseReference } {
  const audible = gates.filter(gate => gate.amplitude > AUDIBLE && gate.type !== 'NOT');
  const leftOnly = audible.filter(gate => gate.inputs[0] === 1 && gate.inputs[1] === 0);
  // With both speakers adding in phase, the sum points the way each of them does.
  const bothOn = audible.filter(gate => gate.inputs[0] === 1 && gate.inputs[1] === 1 && gate.type !== 'XOR');
  // The right speaker alone points the same way too, except in XOR, where it is driven half a cycle late.
  const rightOnly = audible.filter(gate => gate.inputs[0] === 0 && gate.inputs[1] === 1)
    .map(gate => gate.type === 'XOR' ? { ...gate, phasor: rotatePhasor(gate.phasor, 180) } : gate);
  const candidates: [PhaseReference, Heard[]][] = [['left-only', leftOnly], ['both-on', bothOn], ['right-only', rightOnly]];
  for (const [reference, group] of candidates) {
    const degrees = meanDirection(group.map(gate => gate.phasor));
    if (degrees !== null) return { degrees, reference };
  }
  return { degrees: 0, reference: 'none' };
}

export function buildConstellation(run: RunSource): Constellation {
  const reference = digitalReference(run.circuit, run.a, run.b).values;
  const measured = run.traces.flatMap((trace, index) => {
    const fit = fitCapture(trace);
    const scale = trace.capture?.calibrationScale ?? 1;
    if (!fit || !trace.capture || !(scale > 0)) return [];
    return [{ trace, index, phasor: scalePhasor(fit, 1 / scale), frequency: trace.capture.config.frequency, threshold: trace.capture.threshold }];
  });

  // Each carrier travels its own path, so each gets its own zero angle.
  const rotations = new Map<number, number>();
  let weakest: PhaseReference = run.physical ? 'left-only' : 'carrier';
  if (run.physical) {
    for (const frequency of new Set(measured.map(gate => gate.frequency))) {
      const heard = measured.filter(gate => gate.frequency === frequency).map(gate => ({
        type: gate.trace.gate.type, inputs: gate.trace.inputs, phasor: gate.phasor, amplitude: Math.hypot(gate.phasor.i, gate.phasor.q),
      }));
      const direction = leftSpeakerDirection(heard);
      rotations.set(frequency, -direction.degrees);
      if (referenceOrder.indexOf(direction.reference) > referenceOrder.indexOf(weakest)) weakest = direction.reference;
    }
  }

  const points = measured.map(({ trace, index, phasor, frequency, threshold }): ConstellationPoint => {
    const plotted = rotatePhasor(phasor, rotations.get(frequency) ?? 0);
    const expected = reference[trace.gate.id] ?? null;
    return {
      ...plotted, index, id: trace.gate.id, type: trace.gate.type, inputs: trace.inputs, output: trace.output, expected,
      wrong: trace.output !== expected,
      misread: trace.inputs.length > 0 && trace.output !== truthTable(trace.gate.type, trace.inputs),
      amplitude: Math.hypot(plotted.i, plotted.q), phaseDeg: phaseOf(plotted), threshold, frequency,
    };
  });
  return {
    points, reference: points.length ? weakest : (run.physical ? 'none' : 'carrier'),
    wrong: points.filter(point => point.wrong).length,
    misread: points.filter(point => point.misread).length,
    unplotted: run.traces.length - points.length,
    maxAmplitude: points.reduce((max, point) => Math.max(max, point.amplitude), 0),
  };
}

export interface LocalRunSettings {
  /** Phase error applied to every gate, degrees. */
  phase: number;
  /** Extra phase error drawn per gate, uniform within ± this many degrees. */
  spread: number;
  noise: number;
  seed: number;
}

export const defaultLocalRun: LocalRunSettings = { phase: 15, spread: 20, noise: 0.25, seed: 7 };

/** A simulated multiplier run for when the Multiplier tab has not produced one yet. */
export async function runLocalMultiplier(settings: LocalRunSettings, backend: AcousticBackend, a = 13, b = 11, width = 4): Promise<RunSource> {
  const circuit = buildMultiplier(width);
  // The engine reseeds each gate with consecutive seeds, which barely moves its own
  // jitter from gate to gate, so the per-gate phase error is set here instead.
  const random = seededRandom(mixSeed(settings.seed, 0));
  const overrides = Object.fromEntries(circuit.gates.map(gate =>
    [gate.id, { phase: settings.phase + (random() * 2 - 1) * settings.spread }]));
  const config = { ...idealConfig, noise: settings.noise, seed: settings.seed };
  const { trace } = await executeCircuit(circuit, a, b, config, backend, overrides);
  return { circuit, traces: trace, a, b, physical: false };
}
