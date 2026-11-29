// Acoustic inference: ten neurons in one capture. Both speakers play a ten-note chord, the
// simulated microphone hears their sum, and each class score is read back at its carrier.
import { idealConfig, seededRandom, type AcousticBackend, type AcousticCapture, type AcousticConfig } from '../../engine/acoustic';
import { CARRIERS, fitCarrier, renderChord, SAMPLE_RATE, WINDOW, type Phasor } from './carriers';
import { DRIVE_GAIN, mixDrives, type Drives } from './drives';
import { argmax, CLASS_COUNT } from './model';

// How a phase error in degrees reaches the ten carriers.
// 'per-carrier': every tone of the right speaker is the same number of degrees off, as when
//   a per-carrier calibration has gone stale. A gate on its single carrier and a class on
//   its own carrier then see the same error.
// 'delay': the right speaker is shifted in time, which is what the engine's own phase
//   control does. The setting is in degrees at the gates' 1500 Hz carrier, so a class
//   carrier at f sees phase · f / 1500.
export type PhaseModel = 'per-carrier' | 'delay';
export const DELAY_REFERENCE = idealConfig.frequency;

// Phase error and jitter half-width in degrees, microphone noise in full-scale units.
export interface Channel { phase: number; jitter: number; noise: number; seed: number }
export const QUIET: Channel = { phase: 0, jitter: 0, noise: 0, seed: idealConfig.seed };

export function channelConfig(channel: Channel): AcousticConfig {
  return { ...idealConfig, sampleRate: SAMPLE_RATE, sampleCount: WINDOW, frequency: DELAY_REFERENCE, ...channel };
}

// The phase error of one capture: the fixed error plus one uniform draw within ±jitter,
// taken exactly as the engine takes it (the first number of the capture's seeded generator).
export function phaseErrorOf(config: Pick<AcousticConfig, 'phase' | 'jitter' | 'seed'>): number {
  return config.phase + (seededRandom(config.seed)() * 2 - 1) * config.jitter;
}

// Plays `excitation` on the left speaker and `inhibition` in antiphase on the right (both
// in full-scale amplitude per carrier) and returns what the microphone heard.
export function transmitChords(excitation: ArrayLike<number>, inhibition: ArrayLike<number>, config: AcousticConfig,
  backend: AcousticBackend, phaseModel: PhaseModel = 'per-carrier'): Promise<AcousticCapture> {
  const left = renderChord(excitation);
  if (phaseModel === 'delay') return backend.transmit(left, renderChord(inhibition, Math.PI), config);
  // The right speaker's oscillators carry the error themselves; the engine adds the rest.
  const error = phaseErrorOf(config) * Math.PI / 180;
  return backend.transmit(left, renderChord(inhibition, Math.PI + error), { ...config, phase: 0, jitter: 0 });
}

const PILOT_AMPLITUDE = 1 / CLASS_COUNT;

// What the microphone hears per carrier when only the left speaker plays a known chord,
// normalised to unit drive. It fixes each carrier's amplitude scale and the phase that
// counts as "positive", including any latency the channel has.
export type Pilot = Phasor[];

export async function capturePilot(backend: AcousticBackend, config: AcousticConfig = channelConfig(QUIET)): Promise<Pilot> {
  const chord = renderChord(new Array<number>(CLASS_COUNT).fill(PILOT_AMPLITUDE));
  const capture = await backend.transmit(chord, new Float32Array(WINDOW), config);
  return CARRIERS.map((_, k) => {
    const { inPhase, quadrature } = fitCarrier(capture.microphone, k);
    return { inPhase: inPhase / PILOT_AMPLITUDE, quadrature: quadrature / PILOT_AMPLITUDE };
  });
}

// Signed size of a carrier along its pilot: positive when it arrives in phase with the
// pilot, negative in antiphase. Amplitude alone could not tell the two apart.
export function alongPilot(measured: Phasor, pilot: Phasor): number {
  const power = pilot.inPhase ** 2 + pilot.quadrature ** 2;
  return (measured.inPhase * pilot.inPhase + measured.quadrature * pilot.quadrature) / power;
}

export function readScores(microphone: Float32Array, pilot: Pilot): number[] {
  return pilot.map((reference, k) => alongPilot(fitCarrier(microphone, k), reference) / DRIVE_GAIN);
}

export interface Inference extends AcousticCapture {
  scores: number[];
  prediction: number;
  drives: Drives;
  // Degrees the right speaker was off in this capture (fixed error plus the jitter draw).
  phaseError: number;
}

export async function infer(pixels: ArrayLike<number>, config: AcousticConfig, pilot: Pilot,
  backend: AcousticBackend, phaseModel: PhaseModel = 'per-carrier'): Promise<Inference> {
  const drives = mixDrives(pixels);
  const scale = (values: number[]) => values.map(value => value * DRIVE_GAIN);
  const capture = await transmitChords(scale(drives.excitation), scale(drives.inhibition), config, backend, phaseModel);
  const scores = readScores(capture.microphone, pilot);
  return { ...capture, scores, prediction: argmax(scores), drives, phaseError: phaseErrorOf(config) };
}
