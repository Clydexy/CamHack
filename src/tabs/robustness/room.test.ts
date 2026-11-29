import { describe, expect, it } from 'vitest';
import { CALM, CARRIERS, delayToDegrees, SEGMENT_SECONDS, WINDOW, type Disturbance } from './model';
import { Room, type Drive } from './room';
import { encodeTone, fitPhasor, toneTable } from './signal';

const tables = CARRIERS.map(frequency => toneTable(frequency, WINDOW));
const silence = new Float32Array(WINDOW);
const both: Drive[] = tables.map(table => ({ frequency: table.frequency, left: encodeTone(table, 1), right: encodeTone(table, 1) }));
const rightOnly: Drive[] = tables.map(table => ({ frequency: table.frequency, left: silence, right: encodeTone(table, 1) }));
const degrees = (radians: number) => radians * 180 / Math.PI;

/** Phase by which the right speaker arrives late on each carrier, in degrees. */
async function rightLag(disturbance: Disturbance, seed: number, key: number) {
  const microphone = await new Room(disturbance, seed).capture(rightOnly, key);
  return tables.map(table => -degrees(fitPhasor(microphone, table).phase));
}

describe('simulated room', () => {
  it('adds two in-step speakers to twice the amplitude on every carrier', async () => {
    const microphone = await new Room(CALM, 1).capture(both, 0);
    for (const table of tables) expect(fitPhasor(microphone, table).amplitude).toBeCloseTo(2, 4);
  });

  it('turns a delay mismatch into a phase error proportional to the carrier frequency', async () => {
    const lags = await rightLag({ ...CALM, mismatchUs: 60 }, 1, 0);
    tables.forEach((table, k) => expect(lags[k]).toBeCloseTo(delayToDegrees(60, table.frequency), 0));
    expect(delayToDegrees(60, 2200)).toBeCloseTo(47.52, 2);
  });

  it('weakens the sum by the cosine of half the phase error', async () => {
    const microphone = await new Room({ ...CALM, mismatchUs: 60 }, 1).capture(both.slice(0, 1), 0);
    expect(fitPhasor(microphone, tables[0]).amplitude).toBeCloseTo(2 * Math.cos(47.52 / 2 * Math.PI / 180), 2);
  });

  it('lets the delay grow with every capture when there is drift', async () => {
    const room = new Room({ ...CALM, driftDegPerMin: 120 }, 1);
    expect(room.rightDelay).toBe(0);
    for (let i = 0; i < 10; i++) await room.capture(both.slice(0, 1), i);
    expect(room.captures).toBe(10);
    expect(room.elapsedSeconds).toBeCloseTo(10 * SEGMENT_SECONDS, 9);
    // 120°/min for 5.12 s is 10.24° at the reference carrier.
    expect(delayToDegrees(room.rightDelay * 1e6)).toBeCloseTo(10.24, 6);
  });

  it('moves all carriers together under common jitter, each in proportion to its frequency', async () => {
    for (const key of [1, 2, 3]) {
      const lags = await rightLag({ ...CALM, jitterDeg: 30, jitterModel: 'common' }, 9, key);
      expect(Math.abs(lags[0])).toBeLessThanOrEqual(30.5);
      expect(lags[1] / lags[0]).toBeCloseTo(CARRIERS[1] / CARRIERS[0], 1);
      expect(lags[2] / lags[0]).toBeCloseTo(CARRIERS[2] / CARRIERS[0], 1);
    }
  });

  it('draws a separate jitter for each carrier under independent jitter', async () => {
    let proportional = 0;
    for (let key = 0; key < 20; key++) {
      const lags = await rightLag({ ...CALM, jitterDeg: 30, jitterModel: 'independent' }, 9, key);
      for (const lag of lags) expect(Math.abs(lag)).toBeLessThanOrEqual(30.5);
      if (Math.abs(lags[1] / lags[0] - CARRIERS[1] / CARRIERS[0]) < 0.05) proportional += 1;
    }
    expect(proportional).toBeLessThan(3);
  });

  it('gives the reference carrier the same jitter whether or not other carriers play', async () => {
    const disturbance: Disturbance = { ...CALM, jitterDeg: 40 };
    const alone = await new Room(disturbance, 4).capture(rightOnly.slice(0, 1), 7, 0);
    const together = await new Room(disturbance, 4).capture(rightOnly, 7, 0);
    expect(fitPhasor(together, tables[0]).phase).toBeCloseTo(fitPhasor(alone, tables[0]).phase, 5);
  });

  it('repeats a capture exactly for the same key and changes it for another', async () => {
    const disturbance: Disturbance = { ...CALM, jitterDeg: 40, noise: 0.5 };
    const first = await new Room(disturbance, 4).capture(both, 3, 1);
    expect(await new Room(disturbance, 4).capture(both, 3, 1)).toEqual(first);
    expect(await new Room(disturbance, 4).capture(both, 3, 2)).not.toEqual(first);
    expect(await new Room(disturbance, 5).capture(both, 3, 1)).not.toEqual(first);
  });

  it('charges three shared carriers three times the noise of one', async () => {
    const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((total, sample) => total + sample * sample, 0) / samples.length);
    const quiet: Drive[] = tables.map(table => ({ frequency: table.frequency, left: silence, right: silence }));
    const one = rms(await new Room({ ...CALM, noise: 1 }, 2).capture(quiet.slice(0, 1), 0));
    const three = rms(await new Room({ ...CALM, noise: 1 }, 2).capture(quiet, 0));
    expect(one).toBeCloseTo(1 / Math.sqrt(3), 1);
    expect(three / one).toBeCloseTo(3, 1);
  });
});
