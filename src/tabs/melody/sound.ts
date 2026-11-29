// The only place the tab touches the speakers. Sound is opt-in: nothing here runs until the
// user turns it on. The speaker is injected so the timing can be tested without an AudioContext.
import { audioContext, playTones, stopAudio, type Tone } from '../../shared/audio';
import type { AudioEvent } from './playback';

export interface Speaker {
  now: () => number;  // seconds on the speaker's own clock
  play: (tones: Tone[], durationMs: number, when: number) => void;
  stop: () => void;
}

export const browserSpeaker: Speaker = {
  now: () => audioContext().currentTime,
  play: (tones, durationMs, when) => { playTones(tones, durationMs, when); },
  stop: stopAudio,
};

export class SoundQueue {
  private pending = false;
  constructor(private speaker: Speaker = browserSpeaker) {}

  // Schedules one event `delayMs` from now; a silent event (both inputs 0) schedules nothing.
  queue(event: AudioEvent | undefined, beatMs: number, delayMs: number) {
    if (!event || event.tones.length === 0) return;
    this.speaker.play(event.tones, event.beats * beatMs, this.speaker.now() + Math.max(0, delayMs) / 1000);
    this.pending = true;
  }

  // Cuts queued sound, but only if this tab queued any: stopAudio is shared with the other tabs.
  halt() {
    if (this.pending) this.speaker.stop();
    this.pending = false;
  }
}
