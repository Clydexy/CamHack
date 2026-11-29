// Drift lab: a long run of simulated gates while the right speaker's phase wanders,
// with or without the left/right pilot pairs the hardware runner uses to track it.
import {
  decode, encode, estimateAmplitude, idealConfig, seededRandom, thresholdFor,
  type AcousticBackend, type AcousticConfig, type Bit, type GateType,
} from '../../engine/acoustic';
import { mixSeed, truthTable, type RunHooks } from './gateLab';
import { fitPhasor, phaseBetween, toRadians, wrapDegrees } from './phasor';

/** The hardware runner prerenders its tones in 15° steps, so that is as finely as it can compensate. */
export const PILOT_PHASE_STEP = 15;
/** Captures spent on one recalibration: a left-only tone and a right-only tone. */
export const PILOT_SLOTS = 2;

export type GateMix = GateType | 'MIXED';
export const GATE_MIXES: GateMix[] = ['XOR', 'AND', 'OR', 'NOT', 'MIXED'];

export interface DriftSettings {
  gates: number;
  mix: GateMix;
  /** Steady drift of the phase error, degrees per capture. */
  linearRate: number;
  /** Standard deviation of the random step the phase error takes each capture, degrees. */
  randomWalk: number;
  noise: number;
  seed: number;
}

export const defaultDrift: DriftSettings = { gates: 400, mix: 'XOR', linearRate: 0.15, randomWalk: 1.5, noise: 0.05, seed: 3 };

export interface PlannedGate { type: GateType; inputs: Bit[] }

export interface DriftGate extends PlannedGate {
  index: number;
  /** Capture slot: time in units of one capture, pilots included. */
  slot: number;
  /** Phase error the room applied to the right speaker during this capture. */
  roomPhase: number;
  /** Phase the runner added to the right speaker to compensate. */
  speakerPhase: number;
  /** What is left over, in (-180, 180]: the phase error the gate actually suffered. */
  residual: number;
  /** Fitted amplitude divided by the calibration scale. */
  amplitude: number;
  threshold: number;
  output: Bit | null;
  expected: Bit;
  misread: boolean;
}

export interface DriftPilot { slot: number; speakerPhase: number; scale: number }

export interface DriftRun {
  /** 0 when the run calibrated once at the start and never again. */
  pilotEvery: number;
  gates: DriftGate[];
  pilots: DriftPilot[];
  misreads: number;
  slots: number;
}

function gaussian(random: () => number) {
  // Box-Muller; the lower bound keeps the logarithm finite.
  return Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
}

/** The room's phase error at each capture slot: a steady drift plus a random walk, starting in sync. */
export function roomPhasePath(slots: number, settings: Pick<DriftSettings, 'linearRate' | 'randomWalk' | 'seed'>): Float64Array {
  const random = seededRandom(mixSeed(settings.seed, 1));
  const path = new Float64Array(slots);
  for (let slot = 1; slot < slots; slot++) path[slot] = path[slot - 1] + settings.linearRate + settings.randomWalk * gaussian(random);
  return path;
}

export function planGates(settings: Pick<DriftSettings, 'gates' | 'mix' | 'seed'>): PlannedGate[] {
  const random = seededRandom(mixSeed(settings.seed, 2));
  const mixed: GateType[] = ['AND', 'XOR', 'OR'];
  return Array.from({ length: settings.gates }, () => {
    const type = settings.mix === 'MIXED' ? mixed[Math.floor(random() * mixed.length)] : settings.mix;
    const a = (random() < 0.5 ? 0 : 1) as Bit; const b = (random() < 0.5 ? 0 : 1) as Bit;
    return { type, inputs: type === 'NOT' ? [a] : [a, b] };
  });
}

/** Slots a run takes: the opening calibration, the gates, and a pilot pair before every `pilotEvery`-th gate. */
export function slotsNeeded(gates: number, pilotEvery: number): number {
  const pilots = pilotEvery > 0 && gates > 0 ? Math.floor((gates - 1) / pilotEvery) : 0;
  return PILOT_SLOTS * (1 + pilots) + gates;
}

/**
 * Evaluates the planned gates in order. With `pilotEvery` > 0 a left-only and a
 * right-only capture before every `pilotEvery`-th gate re-measure the phase between
 * the speakers and the amplitude scale, as `tools/run_physical_multiplier.py` does.
 * Returns null if cancelled.
 */
export async function runDrift(settings: DriftSettings, pilotEvery: number, backend: AcousticBackend, hooks: RunHooks = {}): Promise<DriftRun | null> {
  const plan = planGates(settings);
  // Both arms of a comparison read the same room, so the path covers the longest possible run.
  const room = roomPhasePath(slotsNeeded(settings.gates, 1), settings);
  const base: AcousticConfig = { ...idealConfig, noise: settings.noise };
  const configAt = (slot: number): AcousticConfig => ({ ...base, phase: room[slot], seed: mixSeed(settings.seed, 10 + slot) });
  const silence = encode(0, base); const tone = encode(1, base);

  let slot = 0; let speakerPhase = 0; let scale = 1;
  const pilots: DriftPilot[] = [];
  const calibrate = async () => {
    const leftOnly = await backend.transmit(tone, silence, configAt(slot));
    const rightOnly = await backend.transmit(silence, tone, configAt(slot + 1));
    slot += PILOT_SLOTS;
    const left = fitPhasor(leftOnly.microphone, base); const right = fitPhasor(rightOnly.microphone, base);
    const measuredScale = (left.amplitude + right.amplitude) / 2;
    // Too quiet to trust: keep the previous calibration, as the hardware runner does.
    if (!left.valid || !right.valid || !(Math.min(left.amplitude, right.amplitude) > 0.05)) return;
    // Turning the right speaker by θ turns its phasor by θ, so θ = arg(left / right) lines them up.
    speakerPhase = Math.round(phaseBetween(left, right) / PILOT_PHASE_STEP) * PILOT_PHASE_STEP;
    scale = measuredScale;
    pilots.push({ slot: slot - 1, speakerPhase, scale });
  };

  await calibrate();
  const gates: DriftGate[] = [];
  const chunk = hooks.chunk ?? 120;
  for (let index = 0; index < plan.length; index++) {
    if (index > 0 && index % chunk === 0) {
      await hooks.pause?.();
      if (hooks.cancelled?.()) return null;
    }
    if (pilotEvery > 0 && index > 0 && index % pilotEvery === 0) await calibrate();
    const { type, inputs } = plan[index];
    const gatePhase = type === 'XOR' || type === 'NOT' ? Math.PI : 0;
    const config = configAt(slot);
    const capture = await backend.transmit(
      encode(inputs[0], config), encode(type === 'NOT' ? 1 : inputs[1], config, gatePhase + toRadians(speakerPhase)), config);
    const measurement = estimateAmplitude(capture.microphone, config);
    measurement.valid = measurement.valid && capture.valid;
    measurement.amplitude /= scale;
    const threshold = thresholdFor(type);
    const output = decode(measurement, threshold);
    const expected = truthTable(type, inputs);
    gates.push({
      type, inputs, index, slot, roomPhase: room[slot], speakerPhase, residual: wrapDegrees(room[slot] + speakerPhase),
      amplitude: measurement.amplitude, threshold, output, expected, misread: output !== expected,
    });
    slot++;
  }
  return { pilotEvery, gates, pilots, misreads: gates.filter(gate => gate.misread).length, slots: slot };
}

/**
 * Phase error (either way) at which a gate with both speakers at unit level crosses
 * its threshold: two arrows θ apart sum to 2·cos(θ/2), or 2·sin(θ/2) when one is inverted.
 */
export function phaseTolerance(mix: GateMix): number {
  switch (mix) {
    case 'AND': return 2 * Math.acos(0.75) * 180 / Math.PI;
    case 'OR': return 2 * Math.acos(0.25) * 180 / Math.PI;
    default: return 2 * Math.asin(0.25) * 180 / Math.PI;
  }
}
