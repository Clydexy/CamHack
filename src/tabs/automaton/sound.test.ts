import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bit } from '../../engine/acoustic';
import { renderTones, stopAudio } from '../../shared/audio';
import { buildAutomaton } from './rules';
import { AcousticAutomaton, IN_SYNC } from './simulation';
import { chordMilliseconds, generationChords, playGeneration } from './sound';

async function firstGeneration(rule: 90 | 110, start: Bit[], phase = 0) {
  const automaton = new AcousticAutomaton(buildAutomaton(rule, start.length, 1, 'wrap'), start, 26);
  return automaton.step({ ...IN_SYNC, phase });
}

const peak = (samples: Float32Array) => samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);

describe('generation chords', () => {
  it('plays input A on the left and input B on the right of the cell\'s carrier, in antiphase for XOR', async () => {
    const result = await firstGeneration(90, [1, 0, 0, 1, 1, 0, 1, 0]);
    const chords = generationChords(result);
    expect(chords).toHaveLength(1);
    const tones = chords[0];
    // Cells whose two neighbours are both silent play nothing.
    const playing = result.gates.filter(gate => gate.inputs[0] || gate.inputs[1]);
    expect(tones).toHaveLength(playing.length);
    tones.forEach((tone, index) => {
      const gate = playing[index];
      expect(tone.frequency).toBe(gate.frequency);
      expect(tone.left > 0).toBe(gate.inputs[0] === 1);
      expect(tone.right > 0).toBe(gate.inputs[1] === 1);
      expect(tone.rightPhase).toBeCloseTo(Math.PI, 9);
    });
    expect(new Set(tones.map(tone => tone.frequency)).size).toBe(tones.length);
  });

  it('cancels in the air where a cell hears both neighbours', async () => {
    const result = await firstGeneration(90, [1, 1, 1, 1, 1, 1, 1, 1]);
    const [left, right] = renderTones(generationChords(result)[0], 200);
    expect(peak(left)).toBeGreaterThan(0.2);
    expect(peak(left.map((sample, index) => sample + right[index]))).toBeLessThan(1e-5);
  });

  it('carries the sync error into the right speaker\'s phase', async () => {
    const result = await firstGeneration(90, [1, 1, 1, 1], 40);
    for (const tone of generationChords(result)[0]) expect(tone.rightPhase).toBeCloseTo((180 + 40) * Math.PI / 180, 9);
  });

  it('plays a rule\'s gates as successive chords, with a NOT gate\'s constant one on the right', async () => {
    const [xor, not, and, or] = generationChords(await firstGeneration(110, [0, 0, 0, 0]));
    // Every cell is 0: C XOR R is silent, NOT L plays only its constant, C AND (NOT L) plays
    // only the NOT output it was fed, and the final OR hears two zeros.
    expect(xor).toHaveLength(0);
    expect(not).toHaveLength(4);
    for (const tone of not) expect(tone).toMatchObject({ left: 0, rightPhase: Math.PI });
    expect(and).toHaveLength(4);
    for (const tone of and) expect(tone).toMatchObject({ left: 0, rightPhase: 0 });
    expect([...not, ...and].every(tone => tone.right > 0)).toBe(true);
    expect(or).toHaveLength(0);
  });

  it('keeps a full row from clipping and fits chords to the speed', async () => {
    const start = Array.from({ length: 64 }, () => 1 as Bit);
    const [tones] = generationChords(await firstGeneration(90, start));
    const [left] = renderTones(tones, 100);
    expect(peak(left)).toBeLessThanOrEqual(1);
    expect(tones[0].left).toBeLessThan(0.1);
    expect(chordMilliseconds(30, 1)).toBe(45);
    expect(chordMilliseconds(1, 1)).toBe(360);
    expect(chordMilliseconds(1, 4)).toBe(90);
  });
});

// No sound is made here: the Web Audio API does not exist under vitest, so a stand-in
// records what would have been scheduled.
describe('playing a generation', () => {
  const started: { when: number; seconds: number; stopped: boolean }[] = [];

  class SilentContext {
    state = 'running';
    currentTime = 2;
    sampleRate = 48000;
    destination = {};
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBuffer(_channels: number, length: number, sampleRate: number) {
      return { duration: length / sampleRate, getChannelData: () => new Float32Array(length) };
    }
    createBufferSource() {
      const entry = { when: 0, seconds: 0, stopped: false };
      return {
        buffer: null as { duration: number } | null, onended: null, connect() {},
        start(when: number) { entry.when = when; entry.seconds = this.buffer!.duration; started.push(entry); },
        stop() { entry.stopped = true; },
      };
    }
  }

  afterEach(() => vi.unstubAllGlobals());

  it('schedules the rule\'s chords back to back and stops them on request', async () => {
    vi.stubGlobal('AudioContext', SilentContext);
    const start: Bit[] = [1, 1, 0, 1, 0, 0, 1, 1];
    playGeneration(await firstGeneration(110, start), 2);
    // Rule 110 has four gates per cell; at 2 generations a second each chord gets 90 ms.
    expect(started).toHaveLength(4);
    expect(started.map(source => source.seconds)).toEqual([0.09, 0.09, 0.09, 0.09]);
    started.forEach((source, index) => expect(source.when).toBeCloseTo(2 + 0.09 * index, 9));
    stopAudio();
    expect(started.every(source => source.stopped)).toBe(true);
  });
});
