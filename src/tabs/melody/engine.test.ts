import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import { compareWithReference } from './annotate';
import { bassAt, performRun, type RunSettings } from './engine';
import { scheduleChords, scheduleSong } from './schedule';
import { songById, songs } from './songs';

const circuit = buildMultiplier(4);
const clean = (a: number, b: number, extra: Partial<RunSettings> = {}): RunSettings => ({ a, b, phase: 0, jitter: 0, bass: null, ...extra });

describe('song-driven multiplier', () => {
  for (const song of songs) it(`multiplies while playing ${song.title}`, async () => {
    const schedule = scheduleSong(circuit, song);
    for (const [a, b] of [[13, 11], [15, 15], [0, 9], [7, 12]]) {
      const run = (await performRun(circuit, schedule, clean(a, b)))!;
      expect(run.product).toBe(a * b);
      expect(run.captures).toBe(64);
      expect(compareWithReference(circuit, a, b, schedule, run.results.map(result => result.output)).wrongCount).toBe(0);
    }
  });
  it('lets the data decide which notes sound: bit 0 is silence', async () => {
    const schedule = scheduleSong(circuit, songById('jingle'));
    const silent = (await performRun(circuit, schedule, clean(0, 0)))!;
    expect(silent.results.every(result => result.left === 0 && result.right === 0)).toBe(true);
    const full = (await performRun(circuit, schedule, clean(15, 15)))!;
    expect(full.results.slice(0, 16).every(result => result.left === 1 && result.right === 1)).toBe(true);
  });
  it('drives XOR gates in antiphase so two tones cancel at the microphone', async () => {
    const schedule = scheduleSong(circuit, songById('jingle'));
    const run = (await performRun(circuit, schedule, clean(15, 15)))!;
    const order = schedule.gates.findIndex((entry, i) => entry.gate.type === 'XOR' && run.results[i].left && run.results[i].right);
    expect(run.results[order].rightPhase).toBeCloseTo(Math.PI);
    expect(run.results[order].amplitude).toBeLessThan(1e-3);
    expect(run.results[order].output).toBe(0);
  });
  it('falls apart under phase error and recovers when resynchronised', async () => {
    const schedule = scheduleSong(circuit, songById('jingle'));
    const broken = (await performRun(circuit, schedule, clean(13, 11, { phase: 60 })))!;
    const verdict = compareWithReference(circuit, 13, 11, schedule, broken.results.map(result => result.output));
    expect(verdict.wrongCount).toBeGreaterThan(0);
    expect(broken.product).not.toBe(143);
    // Wrong bits upstream change which notes sound downstream.
    const restored = (await performRun(circuit, schedule, clean(13, 11)))!;
    const sounding = (run: typeof broken) => run.results.map(result => `${result.left}${result.right}`).join(' ');
    expect(sounding(broken)).not.toBe(sounding(restored));
    expect(restored.product).toBe(143);
  });
  it('is reproducible under jitter and changes with the seed', async () => {
    const schedule = scheduleSong(circuit, songById('ode'));
    const run = async (seed: number) => (await performRun(circuit, schedule, clean(13, 11, { jitter: 120, seed })))!.results.map(result => result.amplitude);
    expect(await run(1)).toEqual(await run(1));
    expect(await run(1)).not.toEqual(await run(2));
  });
  it('stops when cancelled', async () => {
    const schedule = scheduleSong(circuit, songById('jingle'));
    let slots = 0;
    expect(await performRun(circuit, schedule, clean(13, 11), { cancelled: () => ++slots > 5, breathe: async () => undefined })).toBeNull();
  });
});

describe('accompaniment', () => {
  it('finds the bass note under a beat, looping the line', () => {
    const { bass, beats } = songById('jingle');
    expect(bassAt(bass, 0).name).toBe('C4');
    expect(bassAt(bass, 2).name).toBe('G4');
    expect(bassAt(bass, beats + 2.5).name).toBe('G4');
  });
  for (const mode of ['song', 'chord'] as const) it(`is ignored by the detector in ${mode} mode`, async () => {
    const song = songById('jingle');
    const schedule = mode === 'song' ? scheduleSong(circuit, song) : scheduleChords(circuit, 5);
    const run = (await performRun(circuit, schedule, clean(13, 11, { bass: song.bass })))!;
    expect(run.product).toBe(143);
    expect(run.maxBassShift).not.toBeNull();
    expect(run.maxBassShift!).toBeLessThan(1e-4);
    const dry = (await performRun(circuit, schedule, clean(13, 11)))!;
    expect(dry.maxBassShift).toBeNull();
    run.results.forEach((result, order) => expect(result.amplitude).toBeCloseTo(dry.results[order].amplitude, 4));
  });
});

describe('chord mode', () => {
  for (const cap of [2, 5, 10]) it(`multiplies with up to ${cap} gates sharing a capture`, async () => {
    const schedule = scheduleChords(circuit, cap);
    for (const [a, b] of [[13, 11], [15, 15], [9, 6]]) {
      const run = (await performRun(circuit, schedule, clean(a, b)))!;
      expect(run.product).toBe(a * b);
      expect(run.captures).toBe(schedule.slots.length);
      expect(run.captures).toBeLessThan(64);
    }
  });
  it('separates carriers that share a window: each fit sees only its own gate', async () => {
    const schedule = scheduleChords(circuit, 5);
    const run = (await performRun(circuit, schedule, clean(5, 3)))!;
    for (const result of run.results) {
      const ideal = result.left + result.right === 2 ? (result.rightPhase ? 0 : 2) : result.left + result.right;
      expect(result.amplitude).toBeCloseTo(ideal, 4);
    }
  });
  it('breaks under phase error too', async () => {
    const schedule = scheduleChords(circuit, 5);
    expect((await performRun(circuit, schedule, clean(13, 11, { phase: 90 })))!.product).not.toBe(143);
  });
});
