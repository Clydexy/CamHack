// Public-domain tunes as note lists. The same songs.json is read by tools/feature_melody.py,
// so the simulated tab and the hardware runner always play the same notes.
import catalogue from './songs.json';
import { carrierFor } from '../../shared/music';

export interface SongNote { name: string; beats: number; frequency: number }
export interface Song {
  id: string; title: string; detail: string;
  notes: SongNote[];
  // Accompaniment: same total length as `notes`, on frequencies no gate uses.
  bass: SongNote[];
  beats: number;
}

// 'E6 E6 E6:2' → three notes; a bare name lasts one beat (a quarter note).
export function parseNotes(text: string): SongNote[] {
  return text.trim().split(/\s+/).map(token => {
    const [name, beats = '1'] = token.split(':');
    return { name, beats: Number(beats), frequency: carrierFor(name) };
  });
}

export const totalBeats = (notes: readonly SongNote[]) => notes.reduce((sum, note) => sum + note.beats, 0);

export const songs: Song[] = catalogue.map(entry => {
  const notes = parseNotes(entry.notes);
  return { id: entry.id, title: entry.title, detail: entry.detail, notes, bass: parseNotes(entry.bass), beats: totalBeats(notes) };
});

export const songById = (id: string): Song => songs.find(song => song.id === id) ?? songs[0];

// Accompaniment for chord mode, clear of every pentatonic carrier and of its own first harmonics.
export const chordBass: SongNote[] = parseNotes('C4:2 G4:2 D4:2 G4:2');
