// One microphone capture shared by several gates, each on its own carrier.
import type { AcousticBackend, AcousticCapture, AcousticConfig } from '../../engine/acoustic';

interface Request {
  left: Float32Array; right: Float32Array; config: AcousticConfig;
  resolve: (capture: AcousticCapture) => void;
}

// A gate that transmits here waits until `flush`. Each gate's speaker pair then goes through
// the inner backend with its own phase error and jitter, the air adds all of them into a
// single microphone signal with one helping of room noise, and every gate gets that shared
// signal back. Carriers on the 5 Hz grid are orthogonal over the capture window, so fitting
// one carrier's amplitude ignores the rest of the chord.
export class ChordBackend implements AcousticBackend {
  private pending: Request[] = [];

  constructor(private readonly inner: AcousticBackend) {}

  calibrate() { return this.inner.calibrate(); }

  transmit(left: Float32Array, right: Float32Array, config: AcousticConfig): Promise<AcousticCapture> {
    return new Promise(resolve => this.pending.push({ left, right, config, resolve }));
  }

  // `pause` is awaited between gates so a caller can yield to the browser.
  async flush(noise: number, noiseSeed: number, pause: () => Promise<void> | void = () => undefined): Promise<void> {
    const requests = this.pending;
    this.pending = [];
    if (!requests.length) return;
    const length = requests[0].left.length;
    const microphone = new Float32Array(length);
    const heard: AcousticCapture[] = [];
    let valid = true;

    for (const { left, right, config } of requests) {
      if (left.length !== length) throw new Error('Gates sharing a capture need the same window.');
      const capture = await this.inner.transmit(left, right, { ...config, noise: 0 });
      for (let i = 0; i < length; i++) microphone[i] += capture.microphone[i];
      valid &&= capture.valid;
      heard.push(capture);
      await pause();
    }
    if (noise > 0) {
      // The room's noise is what the microphone hears while both speakers are silent.
      const silence = new Float32Array(length);
      const room = await this.inner.transmit(silence, silence, { ...requests[0].config, noise, seed: noiseSeed });
      for (let i = 0; i < length; i++) microphone[i] += room.microphone[i];
    }
    for (const [index, request] of requests.entries()) {
      request.resolve({ left: heard[index].left, right: heard[index].right, microphone, valid });
      await pause();
    }
  }
}
