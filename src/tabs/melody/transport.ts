// Playhead over a schedule: play, pause, step, reset, finish. No React and no audio in here,
// so the timing can be tested with a fake clock. Time is kept in beats, which lets the tempo
// change while playing.
import { slotsReached, type Slot } from './schedule';

export type TransportStatus = 'idle' | 'playing' | 'paused' | 'done';

// Sound is queued this far ahead of the playhead so that timer jitter is not audible.
export const LOOKAHEAD_MS = 150;
// A note the playhead passed longer ago than this is dropped instead of being played late.
export const LATE_MS = 60;

export interface TransportHost {
  slots: readonly Slot[];
  totalBeats: number;
  beatMs: number;
  loop: boolean;
  // Sound starting in the beat range (after, until] should now be queued;
  // `msUntil(beat)` is how far ahead of the present that beat lies.
  onQueue: (after: number, until: number, msUntil: (beat: number) => number) => void;
  // A single slot was stepped to and should sound now.
  onStep: (slot: number) => void;
  // Playback halted; queued sound must be cut.
  onHalt: () => void;
}

export function reachedSlots(status: TransportStatus, position: number, slots: readonly Slot[]): number {
  return status === 'idle' ? 0 : status === 'done' ? slots.length : slotsReached(slots, position);
}

export class Transport {
  status: TransportStatus = 'idle';
  position = 0;         // beats
  private time = 0;     // clock reading at `position`
  private queued = 0;   // sound is queued up to this beat; beyond totalBeats means into the next loop

  constructor(private host: () => TransportHost, private now: () => number = () => performance.now()) {}

  play() {
    if (this.status === 'playing') return;
    if (this.status !== 'paused' || this.position >= this.host().totalBeats) this.position = 0;
    this.time = this.now();
    this.queued = this.position - 1e-6;  // include a slot that starts exactly at the playhead
    this.status = 'playing';
    this.tick();
  }

  // Moves the playhead to the present and queues the sound about to start. Call often while playing.
  tick() {
    if (this.status !== 'playing') return;
    const { totalBeats, beatMs, loop, onQueue } = this.host();
    const now = this.now();
    this.position += (now - this.time) / beatMs;
    this.time = now;
    if (this.position >= totalBeats) {
      if (!loop || totalBeats <= 0) { this.settle('done', totalBeats); return; }
      this.position %= totalBeats;
      this.queued -= totalBeats;
    }
    const position = this.position;
    const horizon = position + LOOKAHEAD_MS / beatMs;
    const after = Math.max(this.queued, position - LATE_MS / beatMs);
    if (after < totalBeats) onQueue(after, Math.min(horizon, totalBeats), beat => (beat - position) * beatMs);
    // Near the end of a looping run the start of the next pass is already within earshot.
    if (loop && horizon > totalBeats) onQueue(after < totalBeats ? -1 : after - totalBeats, horizon - totalBeats, beat => (beat + totalBeats - position) * beatMs);
    this.queued = horizon;
  }

  pause() { if (this.status === 'playing') this.settle('paused', this.position); }
  reset() { this.settle('idle', 0); }
  finish() { this.settle('done', this.host().totalBeats); }

  // Halts on the next slot and sounds it once.
  step() {
    const { slots, totalBeats, onStep } = this.host();
    const next = reachedSlots(this.status, this.position, slots);
    if (next >= slots.length) { this.settle('done', totalBeats); return; }
    this.settle('paused', slots[next].start);
    onStep(next);
  }

  // The schedule changed: start over, unless the whole run was already on show.
  retarget() {
    if (this.status === 'done') this.settle('done', this.host().totalBeats); else this.settle('idle', 0);
  }

  private settle(status: TransportStatus, position: number) {
    this.status = status;
    this.position = position;
    this.host().onHalt();
  }
}
