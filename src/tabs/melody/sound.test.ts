import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import type { Tone } from '../../shared/audio';
import { BASS_LEVEL, performRun } from './engine';
import { bassEvents, eventsBetween, melodyEvents } from './playback';
import { scheduleSong } from './schedule';
import { SoundQueue, type Speaker } from './sound';
import { songById } from './songs';
import { Transport } from './transport';

// A speaker that only writes down what it was asked to play.
function recorder() {
  const clock = { ms: 0 };
  const played: { tones: Tone[]; durationMs: number; when: number }[] = [];
  const state = { stops: 0 };
  const speaker: Speaker = {
    now: () => clock.ms / 1000,
    play: (tones, durationMs, when) => played.push({ tones, durationMs, when }),
    stop: () => { state.stops++; },
  };
  return { clock, played, state, speaker };
}

describe('SoundQueue', () => {
  it('schedules tones on the speaker clock and skips silent gates', () => {
    const { clock, played, speaker } = recorder();
    const queue = new SoundQueue(speaker);
    clock.ms = 2000;
    queue.queue({ start: 0, beats: 2, tones: [{ frequency: 1320, left: 1, right: 0 }] }, 512, 100);
    queue.queue({ start: 2, beats: 1, tones: [] }, 512, 0);
    queue.queue(undefined, 512, 0);
    expect(played).toEqual([{ tones: [{ frequency: 1320, left: 1, right: 0 }], durationMs: 1024, when: 2.1 }]);
  });
  it('stops the speaker only if it queued something', () => {
    const { state, speaker } = recorder();
    const queue = new SoundQueue(speaker);
    queue.halt();
    expect(state.stops).toBe(0);
    queue.queue({ start: 0, beats: 1, tones: [{ frequency: 1320, left: 1, right: 1 }] }, 512, 0);
    queue.halt(); queue.halt();
    expect(state.stops).toBe(1);
  });
});

describe('a whole performance, as the tab wires it', () => {
  const circuit = buildMultiplier(4);
  const song = songById('jingle');
  const schedule = scheduleSong(circuit, song);
  const beatMs = 512;

  async function perform(a: number, b: number, bass: boolean, untilMs: number) {
    const run = (await performRun(circuit, schedule, { a, b, phase: 0, jitter: 0, bass: bass ? song.bass : null }))!;
    const melody = melodyEvents(schedule, run.results);
    const bassline = bass ? bassEvents(song.bass, schedule.totalBeats) : [];
    const { clock, played, state, speaker } = recorder();
    const queue = new SoundQueue(speaker);
    const transport = new Transport(() => ({
      slots: schedule.slots, totalBeats: schedule.totalBeats, beatMs, loop: false,
      onQueue: (after, until, msUntil) => {
        for (const event of [...eventsBetween(melody, after, until), ...eventsBetween(bassline, after, until)]) queue.queue(event, beatMs, msUntil(event.start));
      },
      onStep: slot => queue.queue(melody[slot], beatMs, 0),
      onHalt: () => queue.halt(),
    }), () => clock.ms);
    transport.play();
    while (clock.ms < untilMs && transport.status === 'playing') { clock.ms += 16; transport.tick(); }
    return { run, played, state, transport };
  }

  it('plays 15 × 15 as the full tune: every note, on its beat, for its length', async () => {
    const { played, transport, state } = await perform(15, 15, false, 60000);
    expect(transport.status).toBe('done');
    expect(state.stops).toBe(1);
    expect(played).toHaveLength(64);
    played.forEach((note, order) => {
      const entry = schedule.gates[order];
      expect(note.tones).toHaveLength(1);
      expect(note.tones[0].frequency).toBe(entry.frequency);
      expect(note.durationMs).toBe(entry.beats * beatMs);
      expect(note.when).toBeCloseTo(entry.start * beatMs / 1000, 6);
    });
    expect(played.slice(0, 11).map(note => note.tones[0].frequency)).toEqual([1320, 1320, 1320, 1320, 1320, 1320, 1320, 1570, 1045, 1175, 1320]);
  });
  it('leaves out the notes whose gate has two 0 inputs', async () => {
    const { run, played } = await perform(13, 11, false, 60000);
    const audible = run.results.filter(result => result.left || result.right).length;
    expect(audible).toBeLessThan(64);
    expect(played).toHaveLength(audible);
  });
  it('adds the bass line underneath, equally on both speakers', async () => {
    const { played } = await perform(15, 15, true, 5000);
    const bass = played.filter(note => note.tones[0].frequency < 600);
    expect(bass.length).toBeGreaterThan(3);
    expect(bass[0]).toEqual({ tones: [{ frequency: 260, left: BASS_LEVEL, right: BASS_LEVEL }], durationMs: 1024, when: 0 });
    expect(played.some(note => note.tones[0].frequency === 1320)).toBe(true);
  });
  it('cuts the sound when paused mid-tune', async () => {
    const { transport, state, played } = await perform(15, 15, false, 3000);
    transport.pause();
    expect(state.stops).toBe(1);
    expect(played.length).toBeLessThan(10);
  });
});
