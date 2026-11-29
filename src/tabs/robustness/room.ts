// The simulated room: every capture goes through SimulatedAcousticBackend.transmit, which
// applies the delay mismatch, the jitter and the noise to the speaker samples themselves.
import { idealConfig, SimulatedAcousticBackend, type AcousticConfig } from '../../engine/acoustic';
import { driftPerSecond, REFERENCE_CARRIER, SAMPLE_RATE, SEGMENT_SECONDS, type Disturbance } from './model';
import { mixSeed } from './random';

/** What the two speakers play on one carrier during a capture. */
export interface Drive {
  frequency: number;
  left: Float32Array;
  right: Float32Array;
}

export class Room {
  /** Captures taken so far. Each one is a hardware segment, so this is also the run's clock. */
  captures = 0;
  private readonly backend = new SimulatedAcousticBackend();

  constructor(private readonly disturbance: Disturbance, private readonly seed: number) {}

  /** Seconds of simulated hardware time since the run started. */
  get elapsedSeconds() { return this.captures * SEGMENT_SECONDS; }

  /** The right speaker's extra delay right now: the fixed mismatch plus the drift so far. */
  get rightDelay() {
    return this.disturbance.mismatchUs * 1e-6 + driftPerSecond(this.disturbance.driftDegPerMin) * this.elapsedSeconds;
  }

  /**
   * One microphone capture of all `drives` sounding together.
   *
   * `key` names the capture (gate, attempt, ...) and seeds its jitter and noise, so two
   * strategies replaying the same capture hear the same disturbance.
   */
  async capture(drives: Drive[], ...key: number[]): Promise<Float32Array> {
    const { jitterDeg, jitterModel, noise } = this.disturbance;
    const shared: Partial<AcousticConfig> = {
      sampleRate: SAMPLE_RATE, sampleCount: drives[0].left.length, jitter: jitterDeg, rightDelay: this.rightDelay,
    };
    // Tones played together share the speakers' headroom: with the peak level fixed, each of
    // n carriers gets 1/n of it, which is the same as n times the noise at unit amplitude.
    const sharedNoise = noise * drives.length;
    this.captures += 1;

    if (jitterModel === 'common') {
      // One transmit of the summed tones: the jitter is a single time shift, set in degrees
      // at the reference carrier, so a carrier at twice the frequency turns twice as far.
      const config = { ...idealConfig, ...shared, frequency: REFERENCE_CARRIER, noise: sharedNoise, seed: mixSeed(this.seed, ...key) };
      const capture = await this.backend.transmit(sum(drives.map(drive => drive.left)), sum(drives.map(drive => drive.right)), config);
      return capture.microphone;
    }

    // Independent jitter: transmit each carrier with its own jitter draw and add the
    // microphone signals. Transmission is linear, so this is one capture of a room whose
    // phase error differs per carrier. The noise is added once, with the first carrier.
    const microphones: Float32Array[] = [];
    for (const [index, drive] of drives.entries()) {
      const config = {
        ...idealConfig, ...shared, frequency: drive.frequency,
        noise: index === 0 ? sharedNoise : 0, seed: mixSeed(this.seed, ...key, index),
      };
      microphones.push((await this.backend.transmit(drive.left, drive.right, config)).microphone);
    }
    return sum(microphones);
  }
}

function sum(signals: Float32Array[]): Float32Array {
  if (signals.length === 1) return signals[0];
  const total = new Float32Array(signals[0].length);
  for (const signal of signals) for (let i = 0; i < total.length; i++) total[i] += signal[i];
  return total;
}
