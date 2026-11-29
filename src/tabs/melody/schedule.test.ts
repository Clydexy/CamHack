import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import { gateLevels, scheduleChords, scheduleSong, slotsReached, wholeBeats } from './schedule';
import { songById } from './songs';

const circuit = buildMultiplier(4);
const jingle = songById('jingle');

describe('song schedule', () => {
  const schedule = scheduleSong(circuit, jingle);
  it('gives each of the 64 gates the next note, in evaluation order', () => {
    expect(schedule.gates).toHaveLength(64);
    expect(schedule.slots).toHaveLength(64);
    schedule.gates.forEach((entry, order) => {
      expect(entry.gate).toBe(circuit.gates[order]);
      expect(entry.note).toBe(jingle.notes[order % jingle.notes.length].name);
      expect(schedule.slots[order].gates).toEqual([order]);
    });
  });
  it('loops the song when the circuit has more gates than notes', () => {
    expect(jingle.notes.length).toBeLessThan(64);
    expect(schedule.gates[jingle.notes.length].note).toBe(jingle.notes[0].name);
    expect(schedule.gates[jingle.notes.length].start).toBe(jingle.beats);
  });
  it('lays notes end to end, a two-beat note holding its gate for two beats', () => {
    expect(schedule.gates.slice(0, 4).map(entry => [entry.start, entry.beats])).toEqual([[0, 1], [1, 1], [2, 2], [4, 1]]);
    const last = schedule.gates[63];
    expect(schedule.totalBeats).toBe(last.start + last.beats);
  });
  it('stretches short notes to a whole segment for hardware', () => {
    expect([0.5, 1, 1.5, 2, 4].map(wholeBeats)).toEqual([1, 1, 1, 2, 4]);
    const hardware = scheduleSong(circuit, jingle, { wholeBeats: true });
    expect(hardware.gates.every(entry => Number.isInteger(entry.beats) && entry.beats >= 1)).toBe(true);
  });
});

describe('chord schedule', () => {
  for (const cap of [1, 3, 5, 8]) it(`batches independent gates, at most ${cap} per capture`, () => {
    const schedule = scheduleChords(circuit, cap);
    expect(schedule.gates.map(entry => entry.gate.id).sort()).toEqual(circuit.gates.map(gate => gate.id).sort());
    const slotOf = new Map(schedule.gates.map(entry => [entry.gate.id, entry.slot]));
    for (const slot of schedule.slots) {
      expect(slot.gates.length).toBeGreaterThan(0);
      expect(slot.gates.length).toBeLessThanOrEqual(cap);
      const carriers = slot.gates.map(order => schedule.gates[order].frequency);
      expect(new Set(carriers).size).toBe(carriers.length);
      // Every input was decoded in an earlier capture.
      for (const order of slot.gates) for (const input of schedule.gates[order].gate.inputs)
        if (slotOf.has(input)) expect(slotOf.get(input)!).toBeLessThan(slot.index);
    }
    if (cap === 1) expect(schedule.slots).toHaveLength(64); else expect(schedule.slots.length).toBeLessThan(64);
  });
  it('puts all sixteen partial products on the first level', () => {
    expect(gateLevels(circuit).filter(level => level === 1)).toHaveLength(16);
  });
});

describe('slotsReached', () => {
  const { slots } = scheduleSong(circuit, jingle);
  it('counts slots whose start the playhead has passed', () => {
    expect(slotsReached(slots, -0.1)).toBe(0);
    expect(slotsReached(slots, 0)).toBe(1);
    expect(slotsReached(slots, 2.5)).toBe(3);
    expect(slotsReached(slots, 1e9)).toBe(64);
  });
});
