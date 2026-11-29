// Opt-in playback of what the simulation transmits: the ten-carrier chord of each speaker.
import { audioContext, playTones, stopAudio, type Tone } from '../../shared/audio';
import { CARRIERS, SAMPLE_RATE, WINDOW } from './carriers';
import { DRIVE_GAIN } from './drives';
import type { Inference } from './inference';

// The drives are scaled for the worst-case input, so an ordinary digit is quiet. Playback
// raises both speakers by the same factor; the shared helper scales back if that would clip.
export const PLAYBACK_GAIN = 3;
export const CAPTURE_MS = WINDOW / SAMPLE_RATE * 1000;

// The left and right chords of one capture as tones for the shared audio helper. Rendered
// at gain 1 they are, sample for sample, the buffers the simulated speakers were given.
export function speakerTones(capture: Pick<Inference, 'drives' | 'phaseError'>, gain = PLAYBACK_GAIN): Tone[] {
  const rightPhase = Math.PI + capture.phaseError * Math.PI / 180;
  return CARRIERS.map((frequency, k) => ({
    frequency,
    left: capture.drives.excitation[k] * DRIVE_GAIN * gain,
    right: capture.drives.inhibition[k] * DRIVE_GAIN * gain,
    rightPhase,
  }));
}

let busyUntil = 0;

// One chord at a time: a capture that arrives while the previous chord still sounds (as
// happens while painting) is not played, so chords never pile up.
export function playCapture(capture: Inference) {
  if (audioContext().currentTime < busyUntil) return;
  busyUntil = playTones(speakerTones(capture), CAPTURE_MS);
}

export { stopAudio };
