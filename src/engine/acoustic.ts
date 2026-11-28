export type Bit = 0 | 1;
export type GateType = 'AND' | 'XOR' | 'OR' | 'NOT';
export interface AcousticConfig {
  sampleRate: number; frequency: number; sampleCount: number; phase: number; drift: number; jitter: number;
  leftGain: number; rightGain: number; noise: number; leftMuted: boolean; rightMuted: boolean;
  microphoneFailed: boolean; leftDelay: number; rightDelay: number; seed: number;
}
export const idealConfig: AcousticConfig = { sampleRate: 48000, frequency: 1500, sampleCount: 256,
  phase: 0, drift: 0, jitter: 0, leftGain: 1, rightGain: 1, noise: 0, leftMuted: false,
  rightMuted: false, microphoneFailed: false, leftDelay: 0, rightDelay: 0, seed: 42 };
export interface AcousticCapture { left: Float32Array; right: Float32Array; microphone: Float32Array; valid: boolean }
export interface CalibrationResult { ok: boolean; amplitude: number; message: string }
export interface AcousticBackend {
  calibrate(): Promise<CalibrationResult>;
  transmit(leftSamples: Float32Array, rightSamples: Float32Array, config: AcousticConfig): Promise<AcousticCapture>;
}
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => { state = (1664525 * state + 1013904223) >>> 0; return state / 4294967296; };
}
export function encode(amplitude: number, config: AcousticConfig, phase = 0): Float32Array {
  return Float32Array.from({ length: config.sampleCount }, (_, i) => amplitude * Math.sin(2 * Math.PI * config.frequency * i / config.sampleRate + phase));
}
// Fractional periodic delay models a carrier channel's propagation without losing the capture window.
function delayed(samples: Float32Array, index: number) {
  const n = samples.length; const floor = Math.floor(index); const frac = index - floor;
  return samples[((floor % n) + n) % n] * (1 - frac) + samples[(((floor + 1) % n) + n) % n] * frac;
}
export class SimulatedAcousticBackend implements AcousticBackend {
  async calibrate() {
    const capture = await this.transmit(encode(1, idealConfig), encode(0, idealConfig), idealConfig);
    const measurement = estimateAmplitude(capture.microphone, idealConfig);
    return { ok: measurement.valid && Math.abs(measurement.amplitude - 1) < 0.01, amplitude: measurement.amplitude, message: 'Virtual channels calibrated · unit gain · zero delay' };
  }
  async transmit(leftSamples: Float32Array, rightSamples: Float32Array, config: AcousticConfig): Promise<AcousticCapture> {
    const random = seededRandom(config.seed); const n = leftSamples.length;
    const left = new Float32Array(n); const right = new Float32Array(n); const microphone = new Float32Array(n);
    const jitter = (random() * 2 - 1) * config.jitter;
    for (let i = 0; i < n; i++) {
      const phase = config.phase + jitter + config.drift * i / n;
      const shift = phase / 360 * config.sampleRate / config.frequency;
      left[i] = config.leftMuted ? 0 : delayed(leftSamples, i - config.leftDelay * config.sampleRate) * config.leftGain;
      right[i] = config.rightMuted ? 0 : delayed(rightSamples, i + shift - config.rightDelay * config.sampleRate) * config.rightGain;
      microphone[i] = config.microphoneFailed ? NaN : left[i] + right[i] + (random() * 2 - 1) * config.noise;
    }
    return { left, right, microphone, valid: !config.microphoneFailed };
  }
}
export interface Measurement { amplitude: number; residual: number; confidence: number; valid: boolean }
// Least-squares sinusoidal fit. Only captured samples and carrier metadata enter this function.
export function estimateAmplitude(samples: Float32Array, config: Pick<AcousticConfig, 'frequency' | 'sampleRate'>): Measurement {
  let ss = 0, cc = 0, sc = 0, ys = 0, yc = 0;
  if (samples.length < 4 || config.frequency <= 0 || config.frequency >= config.sampleRate / 2 || !samples.every(Number.isFinite)) return { amplitude: NaN, residual: NaN, confidence: 0, valid: false };
  for (let i = 0; i < samples.length; i++) {
    const theta = 2 * Math.PI * config.frequency * i / config.sampleRate; const s = Math.sin(theta); const c = Math.cos(theta);
    ss += s*s; cc += c*c; sc += s*c; ys += samples[i]*s; yc += samples[i]*c;
  }
  const det = ss*cc-sc*sc;
  if (Math.abs(det) < 1e-10) return { amplitude: NaN, residual: NaN, confidence: 0, valid: false };
  const a = (ys*cc-yc*sc)/det; const b = (yc*ss-ys*sc)/det;
  let error = 0;
  for (let i=0;i<samples.length;i++) { const theta=2*Math.PI*config.frequency*i/config.sampleRate; error += (samples[i]-a*Math.sin(theta)-b*Math.cos(theta))**2; }
  const residual = Math.sqrt(error/samples.length); const amplitude = Math.hypot(a,b);
  return { amplitude, residual, confidence: Math.max(0, 1-residual/(amplitude+0.25)), valid: true };
}
export function decode(measurement: Measurement, threshold: number): Bit | null {
  return measurement.valid ? (measurement.amplitude > threshold ? 1 : 0) : null;
}
export const thresholdFor = (type: GateType) => type === 'AND' ? 1.5 : 0.5;
export interface GateCapture extends AcousticCapture { calibrationScale?: number; measurement: Measurement; threshold: number; output: Bit | null; config: AcousticConfig }
export async function acousticGate(type: GateType, inputs: Bit[], config: AcousticConfig, backend: AcousticBackend): Promise<GateCapture> {
  const left = encode(inputs[0], config);
  const right = encode(type === 'NOT' ? 1 : inputs[1], config, type === 'XOR' || type === 'NOT' ? Math.PI : 0);
  const capture = await backend.transmit(left, right, config);
  const measurement = estimateAmplitude(capture.microphone, config);
  measurement.valid = measurement.valid && capture.valid;
  const threshold = thresholdFor(type);
  return { ...capture, measurement, threshold, output: decode(measurement, threshold), config: {...config} };
}
export function spectrum(samples: Float32Array, config: AcousticConfig) {
  return Array.from({length:49}, (_,bin) => {
    const frequency = bin * config.frequency / 8;
    let re=0,im=0;
    for(let i=0;i<samples.length;i++){ const theta=2*Math.PI*frequency*i/config.sampleRate; re+=samples[i]*Math.cos(theta); im-=samples[i]*Math.sin(theta); }
    return { frequency, amplitude: 2*Math.hypot(re,im)/samples.length };
  });
}
