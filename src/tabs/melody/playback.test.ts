import { describe, expect, it } from 'vitest';
import { renderTones } from '../../shared/audio';
import { buildMultiplier } from '../../engine/circuit';
import { BASS_LEVEL, performRun } from './engine';
import { bassEvents, eventsBetween, gateTone, melodyEvents } from './playback';
import { scheduleChords, scheduleSong } from './schedule';
import { songById } from './songs';

const circuit = buildMultiplier(4);
const jingle = songById('jingle');
const settings = { a: 13, b: 11, phase: 0, jitter: 0, bass: null };

describe('what the speakers play', () => {
  it('puts input A on the left and input B on the right, inverted for XOR', async () => {
    const schedule = scheduleSong(circuit, jingle);
    const run = (await performRun(circuit, schedule, settings))!;
    const events = melodyEvents(schedule, run.results);
    expect(events).toHaveLength(64);
    schedule.gates.forEach((entry, order) => {
      const [a, b] = run.results[order].inputs;
      const tones = events[order].tones;
      expect(events[order].start).toBe(entry.start);
      expect(events[order].beats).toBe(entry.beats);
      if (a === 0 && b === 0) { expect(tones).toEqual([]); return; }
      expect(tones).toEqual([{ frequency: entry.frequency, left: a, right: b, rightPhase: entry.gate.type === 'XOR' ? Math.PI : 0 }]);
    });
  });
  it('renders an XOR of two ones as opposite waveforms on the two speakers', () => {
    const tone = gateTone(1320, { inputs: [1, 1], left: 1, right: 1, rightPhase: Math.PI, amplitude: 0, threshold: 0.5, output: 0, bassShift: null });
    const [left, right] = renderTones([tone], 100);
    for (let i = 0; i < left.length; i += 97) expect(left[i] + right[i]).toBeCloseTo(0, 5);
  });
  it('plays a chord per capture in chord mode', async () => {
    const schedule = scheduleChords(circuit, 5);
    const run = (await performRun(circuit, schedule, { ...settings, a: 15, b: 15 }))!;
    const events = melodyEvents(schedule, run.results);
    expect(events).toHaveLength(schedule.slots.length);
    expect(events[0].tones.map(tone => tone.frequency)).toEqual(schedule.slots[0].gates.map(order => schedule.gates[order].frequency));
    expect(new Set(events[0].tones.map(tone => tone.frequency)).size).toBe(5);
  });
  it('plays nothing for gates that have not been evaluated', () => {
    const schedule = scheduleSong(circuit, jingle);
    expect(melodyEvents(schedule, []).every(event => event.tones.length === 0)).toBe(true);
  });
});

describe('bass events', () => {
  it('loops the line to cover the run and stops with it', () => {
    const total = jingle.beats + 10;
    const events = bassEvents(jingle.bass, total);
    expect(events[0]).toEqual({ start: 0, beats: 2, tones: [{ frequency: 260, left: BASS_LEVEL, right: BASS_LEVEL }] });
    const last = events[events.length - 1];
    expect(last.start + last.beats).toBe(total);
    expect(events.find(event => event.start === jingle.beats)!.tones[0].frequency).toBe(260);
  });
});

describe('eventsBetween', () => {
  const events = [0, 1, 2, 4].map(start => ({ start, beats: 1, tones: [] }));
  it('takes events after the last queued beat, up to the horizon', () => {
    expect(eventsBetween(events, 0, 2).map(event => event.start)).toEqual([1, 2]);
    expect(eventsBetween(events, -1, 0.2).map(event => event.start)).toEqual([0]);
    expect(eventsBetween(events, 2, 3.9)).toEqual([]);
  });
  it('can include the starting beat', () => {
    expect(eventsBetween(events, 1, 2, true).map(event => event.start)).toEqual([1, 2]);
  });
});
