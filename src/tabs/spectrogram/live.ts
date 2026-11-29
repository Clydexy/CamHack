// The scrolling view's column sources. The live microphone and the silent replay of a rendered
// performance go through the same frame analysis and pacing, so one exercises the other.
import { MAX_DISPLAY_HZ } from './blockSpectra';
import { FrameAnalyzer } from './stft';
import { clockedProducer, type ColumnProducer } from './waterfall';

export const LIVE_FRAME = 2048;
export const LIVE_COLUMNS_PER_SECOND = 50;

export const liveBinHz = (sampleRate: number) => sampleRate / LIVE_FRAME;

// Fills `into` with the newest LIVE_FRAME samples for column `index`.
export type FrameReader = (into: Float32Array, index: number) => void;

export function frameProducer(read: FrameReader, sampleRate: number): ColumnProducer {
  const analyzer = new FrameAnalyzer(LIVE_FRAME, LIVE_FRAME, Math.ceil(MAX_DISPLAY_HZ / liveBinHz(sampleRate)) + 1);
  const frame = new Float32Array(LIVE_FRAME);
  return clockedProducer(LIVE_COLUMNS_PER_SECOND, index => {
    read(frame, index);
    return analyzer.column(frame);
  });
}

// Reads a recording as a microphone would hear it in real time: column `index` sees the
// LIVE_FRAME samples that end at that moment. The recording repeats after a pause.
export function replayReader(audio: Float32Array, sampleRate: number, pauseSeconds = 1): FrameReader {
  const samplesPerColumn = sampleRate / LIVE_COLUMNS_PER_SECOND;
  const loop = audio.length + Math.round(pauseSeconds * sampleRate);
  return (into, index) => {
    const end = Math.round(index * samplesPerColumn) % loop;
    for (let i = 0; i < into.length; i++) {
      const at = end - into.length + i;
      into[i] = at >= 0 && at < audio.length ? audio[at] : 0;
    }
  };
}
