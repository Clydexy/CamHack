import { describe, expect, it } from 'vitest';
import { SimulatedAcousticBackend } from '../../engine/acoustic';
import { renderTones } from '../../shared/audio';
import { CARRIERS, renderChord, SAMPLE_RATE, WINDOW } from './carriers';
import { DRIVE_GAIN } from './drives';
import { capturePilot, channelConfig, infer } from './inference';
import { glyphs, PIXEL_COUNT } from './model';
import { CAPTURE_MS, PLAYBACK_GAIN, speakerTones } from './sound';

const backend = new SimulatedAcousticBackend();
const RAMP = 0.015 * SAMPLE_RATE;

describe('sound', () => {
  it('plays the buffers the simulated speakers were given, between the fade in and out', async () => {
    const capture = await infer(glyphs[5], channelConfig({ phase: 35, jitter: 20, noise: 0, seed: 77 }), await capturePilot(backend), backend);
    const [left, right] = renderTones(speakerTones(capture, 1), CAPTURE_MS, SAMPLE_RATE);
    expect(left).toHaveLength(WINDOW);
    const scale = (values: number[]) => values.map(value => value * DRIVE_GAIN);
    const sentLeft = renderChord(scale(capture.drives.excitation));
    const sentRight = renderChord(scale(capture.drives.inhibition), Math.PI + capture.phaseError * Math.PI / 180);
    for (let i = RAMP; i < WINDOW - RAMP; i += 7) {
      expect(left[i]).toBeCloseTo(sentLeft[i], 6);
      expect(right[i]).toBeCloseTo(sentRight[i], 6);
    }
    // With no gains or delays in the simulated room, that is also what the room delivered.
    expect(left[4800]).toBeCloseTo(capture.left[4800], 6);
    expect(right[4800]).toBeCloseTo(capture.right[4800], 6);
  });

  it('uses one tone per class carrier and stays within full scale', async () => {
    const lit = await infer(new Float32Array(PIXEL_COUNT).fill(1), channelConfig({ phase: 0, jitter: 0, noise: 0, seed: 1 }), await capturePilot(backend), backend);
    const tones = speakerTones(lit);
    expect(tones.map(tone => tone.frequency)).toEqual(CARRIERS);
    expect(tones.reduce((sum, tone) => sum + tone.left, 0)).toBeLessThanOrEqual(PLAYBACK_GAIN + 1e-9);
    const [left, right] = renderTones(tones, CAPTURE_MS, SAMPLE_RATE);
    for (const channel of [left, right]) expect(Math.max(...channel.map(Math.abs))).toBeLessThanOrEqual(1);
  });
});
