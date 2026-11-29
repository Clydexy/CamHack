// Stereo tone playback for sonifying simulated gates in the browser.
// Sound is opt-in: nothing plays until a tab calls playTones after a user gesture.
export interface Tone { frequency: number; left: number; right: number; rightPhase?: number }

let context: AudioContext | null = null;
let master: GainNode | null = null;
const live = new Set<AudioBufferSourceNode>();

export function audioContext(): AudioContext {
  if (!context) {
    context = new AudioContext();
    master = context.createGain();
    master.gain.value = 0.2;
    master.connect(context.destination);
  }
  if (context.state === 'suspended') void context.resume();
  return context;
}

export function setVolume(volume: number) {
  audioContext();
  master!.gain.value = Math.max(0, Math.min(1, volume));
}

// Superposes `tones` into left/right buffers with 15 ms ramps. `rightPhase` is in radians.
// Pure, so tabs can unit-test what they play. Scaled down only if the mix would clip.
export function renderTones(tones: Tone[], durationMs: number, sampleRate = 48000): [Float32Array, Float32Array] {
  const count = Math.max(2, Math.round(durationMs / 1000 * sampleRate));
  const ramp = Math.max(1, Math.min(Math.round(0.015 * sampleRate), count >> 1));
  const left = new Float32Array(count); const right = new Float32Array(count);
  for (const tone of tones) {
    const omega = 2 * Math.PI * tone.frequency / sampleRate; const phase = tone.rightPhase ?? 0;
    for (let i = 0; i < count; i++) {
      left[i] += tone.left * Math.sin(omega * i);
      right[i] += tone.right * Math.sin(omega * i + phase);
    }
  }
  let peak = 1;
  for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  for (let i = 0; i < count; i++) {
    const envelope = Math.min(1, i / ramp, (count - 1 - i) / ramp) / peak;
    left[i] *= envelope; right[i] *= envelope;
  }
  return [left, right];
}

// A listening timbre for sonification. Unlike renderTones this is not the physical signal:
// it may transpose the pitch and adds a few decaying harmonics, so it is only for the ears.
export interface Voice {
  transpose?: number;   // frequency multiplier, e.g. 0.25 = two octaves down
  partials?: number[];  // amplitudes of harmonics 1, 2, 3, ...
  attackMs?: number;
  decayMs?: number;     // time constant of the fundamental; harmonic h decays h times faster
}

// A soft mallet: quick attack, warm 2nd/3rd harmonics that fade first, natural decay.
export const softVoice: Voice = { partials: [1, 0.4, 0.12], attackMs: 6 };

export function renderVoice(tones: Tone[], durationMs: number, voice: Voice = softVoice, sampleRate = 48000): [Float32Array, Float32Array] {
  const count = Math.max(2, Math.round(durationMs / 1000 * sampleRate));
  const attack = Math.max(1, Math.round((voice.attackMs ?? 6) / 1000 * sampleRate));
  const release = Math.max(1, Math.min(Math.round(0.012 * sampleRate), count >> 1));
  const tau = (voice.decayMs ?? durationMs / 2.5) / 1000 * sampleRate;
  const partials = voice.partials ?? [1];
  const left = new Float32Array(count); const right = new Float32Array(count);
  for (const tone of tones) {
    const frequency = tone.frequency * (voice.transpose ?? 1); const phase = tone.rightPhase ?? 0;
    partials.forEach((amplitude, index) => {
      const harmonic = index + 1;
      if (!amplitude || harmonic * frequency >= sampleRate / 2) return;
      const omega = 2 * Math.PI * harmonic * frequency / sampleRate;
      for (let i = 0; i < count; i++) {
        const level = amplitude * Math.exp(-i * harmonic / tau);
        left[i] += tone.left * level * Math.sin(omega * i);
        right[i] += tone.right * level * Math.sin(omega * i + phase);
      }
    });
  }
  let peak = 1;
  for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  for (let i = 0; i < count; i++) {
    const envelope = Math.min(1, i / attack, (count - 1 - i) / release) / peak;
    left[i] *= envelope; right[i] *= envelope;
  }
  return [left, right];
}

// Schedules `tones` at AudioContext time `when` (default: now) and returns the end time,
// so consecutive calls can be chained without gaps. With a `voice`, plays renderVoice instead
// of the plain sines of renderTones.
export function playTones(tones: Tone[], durationMs: number, when?: number, voice?: Voice): number {
  const ctx = audioContext();
  const start = Math.max(when ?? 0, ctx.currentTime);
  if (tones.some(tone => tone.left || tone.right)) {
    const [left, right] = voice ? renderVoice(tones, durationMs, voice, ctx.sampleRate) : renderTones(tones, durationMs, ctx.sampleRate);
    const buffer = ctx.createBuffer(2, left.length, ctx.sampleRate);
    buffer.getChannelData(0).set(left); buffer.getChannelData(1).set(right);
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(master!); source.start(start);
    live.add(source); source.onended = () => live.delete(source);
  }
  return start + durationMs / 1000;
}

export function stopAudio() {
  for (const source of live) { try { source.stop(); } catch { /* already stopped */ } }
  live.clear();
}
