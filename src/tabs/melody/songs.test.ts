import { describe, expect, it } from 'vitest';
import { gridWindow } from '../../shared/music';
import { parseNotes, songs, totalBeats } from './songs';

describe('song catalogue', () => {
  it('parses names and beat counts', () => {
    expect(parseNotes('E6 E6:2 G6:0.5')).toEqual([
      { name: 'E6', beats: 1, frequency: 1320 }, { name: 'E6', beats: 2, frequency: 1320 }, { name: 'G6', beats: 0.5, frequency: 1570 },
    ]);
  });
  it('has Jingle Bells in C on E6 G6 C6 D6 F6', () => {
    const jingle = songs.find(song => song.id === 'jingle')!;
    expect(new Set(jingle.notes.map(note => note.name))).toEqual(new Set(['E6', 'G6', 'C6', 'D6', 'F6']));
    expect(jingle.notes.slice(0, 11).map(note => note.name).join(' ')).toBe('E6 E6 E6 E6 E6 E6 E6 G6 C6 D6 E6');
  });
  for (const song of songs) describe(song.title, () => {
    it('keeps every pitch where laptop speakers work well', () => {
      for (const note of song.notes) {
        expect(note.frequency).toBeGreaterThanOrEqual(900);
        expect(note.frequency).toBeLessThanOrEqual(2150);
      }
    });
    it('puts every carrier on the 5 Hz grid, so the 200 ms window holds whole cycles', () => {
      for (const note of [...song.notes, ...song.bass]) {
        expect(note.frequency % 5).toBe(0);
        expect(Number.isInteger(note.frequency * gridWindow() / 48000)).toBe(true);
      }
    });
    it('fills whole 4/4 bars', () => expect(song.beats % 4).toBe(0));
    it('has a bass line as long as the tune, on frequencies no gate uses', () => {
      expect(totalBeats(song.bass)).toBe(song.beats);
      const carriers = new Set(song.notes.map(note => note.frequency));
      for (const note of song.bass) {
        expect(carriers.has(note.frequency)).toBe(false);
        // Not a harmonic of the bass either, in case a real speaker distorts.
        for (const harmonic of [2, 3, 4]) expect(carriers.has(note.frequency * harmonic)).toBe(false);
      }
    });
  });
});
