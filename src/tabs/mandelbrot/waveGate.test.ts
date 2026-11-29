import { describe, expect, it } from 'vitest';
import { acousticGate, idealConfig, seededRandom, SimulatedAcousticBackend, type AcousticConfig, type Bit } from '../../engine/acoustic';
import { AND, FAST_WINDOW, IDEAL_OUTPUT, lastAmplitude, microphone, NOT, OP_NAMES, OR, PERFECT_AIR, tuneAir, waveGate, XOR } from './waveGate';

const backend = new SimulatedAcousticBackend();
const windowConfig: AcousticConfig = { ...idealConfig, ...FAST_WINDOW };

describe('fast wave gate', () => {
  it('reads every truth table with perfect synchronisation', () => {
    tuneAir(PERFECT_AIR);
    for (const op of [AND, OR, XOR, NOT]) for (const a of [0, 1]) for (const b of [0, 1]) {
      expect(waveGate(op, a, b, 1), `${OP_NAMES[op]}(${a},${b})`).toBe(IDEAL_OUTPUT[op * 4 + a * 2 + b]);
    }
  });

  it('decodes the same bit and amplitude as acousticGate on the simulated backend', async () => {
    const random = seededRandom(2026);
    const pick = <T,>(options: T[]) => options[Math.floor(random() * options.length)];
    let ones = 0, misreads = 0;
    for (let trial = 0; trial < 4000; trial++) {
      const op = pick([AND, OR, XOR, NOT]);
      const a = pick([0, 1]) as Bit, b = pick([0, 1]) as Bit;
      // A third of the trials leave each disturbance at zero so the clean paths are covered too.
      const phase = pick([0, (random() * 2 - 1) * 200, (random() * 2 - 1) * 40]);
      const jitter = pick([0, random() * 90, random() * 10]);
      const noise = pick([0, random() * 2, random() * 0.3]);
      const seed = Math.floor(random() * 4294967296);
      const config = { ...windowConfig, phase, jitter, noise, seed };

      const expected = await acousticGate(OP_NAMES[op], op === NOT ? [a] : [a, b], config, backend);
      tuneAir({ phase, jitter, noise });
      const bit = waveGate(op, a, b, seed);

      const label = `${OP_NAMES[op]}(${a},${b}) phase ${phase} jitter ${jitter} noise ${noise} seed ${seed}`;
      expect(bit, label).toBe(expected.output);
      expect(Math.abs(lastAmplitude() - expected.measurement.amplitude), label).toBeLessThan(1e-9);
      // `===` so that the engine's -0 samples (0 × a negative sine) equal this gate's +0.
      expect(microphone.every((sample, i) => sample === expected.microphone[i]), label).toBe(true);
      ones += bit;
      if (bit !== IDEAL_OUTPUT[op * 4 + a * 2 + b]) misreads++;
    }
    // The disturbances must actually have bitten, or the comparison proves little.
    expect(ones).toBeGreaterThan(500);
    expect(misreads).toBeGreaterThan(100);
  });

  it('uses a window of whole carrier cycles', () => {
    expect(Number.isInteger(FAST_WINDOW.frequency * FAST_WINDOW.sampleCount / FAST_WINDOW.sampleRate)).toBe(true);
    expect(microphone).toHaveLength(FAST_WINDOW.sampleCount);
  });
});
