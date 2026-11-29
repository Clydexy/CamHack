// Opens the microphone for the live waterfall. Nothing here runs until the user asks to listen.

// Browsers "improve" speech by default; all of it would distort or erase steady carriers.
export const MICROPHONE_CONSTRAINTS = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  video: false,
} satisfies MediaStreamConstraints;

export type MicrophoneFailure = 'unsupported' | 'denied' | 'missing' | 'busy' | 'unknown';

const MESSAGES: Record<MicrophoneFailure, string> = {
  unsupported: 'This page cannot reach a microphone. Browsers only offer one on localhost or over HTTPS.',
  denied: 'Microphone access was refused, so there is nothing to show. Allow the microphone for this site in the browser’s address bar, then press Listen again.',
  missing: 'No microphone was found. Connect or enable one in the system sound settings, then press Listen again.',
  busy: 'The microphone could not be opened. Another application may be using it.',
  unknown: 'The microphone could not be opened.',
};

export class MicrophoneError extends Error {
  constructor(readonly kind: MicrophoneFailure, detail?: string) {
    super(detail && kind === 'unknown' ? `${MESSAGES.unknown} (${detail})` : MESSAGES[kind]);
    this.name = 'MicrophoneError';
  }
}

const FAILURES: Record<string, MicrophoneFailure> = {
  NotAllowedError: 'denied', PermissionDeniedError: 'denied', SecurityError: 'denied',
  NotFoundError: 'missing', DevicesNotFoundError: 'missing', OverconstrainedError: 'missing',
  NotReadableError: 'busy', TrackStartError: 'busy', AbortError: 'busy',
};

export function toMicrophoneError(error: unknown): MicrophoneError {
  if (error instanceof MicrophoneError) return error;
  const name = (error as { name?: string } | null)?.name ?? '';
  return new MicrophoneError(FAILURES[name] ?? 'unknown', error instanceof Error ? error.message : String(error));
}

export interface MicrophoneFeed {
  sampleRate: number;
  frameSize: number;
  // Copies the most recent `frameSize` samples into `into`.
  read(into: Float32Array): void;
  // Releases the microphone. Safe to call more than once.
  stop(): void;
  // Calls `listener` if the stream ends by itself (device unplugged, permission withdrawn).
  onEnded(listener: () => void): void;
}

export interface MicrophoneEnvironment {
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
  createContext(): AudioContext;
}

const browserEnvironment = (): MicrophoneEnvironment => ({
  mediaDevices: globalThis.navigator?.mediaDevices,
  createContext: () => new AudioContext(),
});

// Call this from the click that asks to listen: an audio context created during a user
// gesture is allowed to run, one created after the permission prompt may stay suspended.
export async function openMicrophone(frameSize: number, environment = browserEnvironment()): Promise<MicrophoneFeed> {
  if (!environment.mediaDevices?.getUserMedia) throw new MicrophoneError('unsupported');
  // A private context whose graph ends at the analyser: the microphone is never routed to
  // the speakers, so listening cannot make a sound or feed back.
  let context: AudioContext;
  try {
    context = environment.createContext();
  } catch (error) {
    throw toMicrophoneError(error);
  }
  let stream: MediaStream | undefined;
  try {
    stream = await environment.mediaDevices.getUserMedia(MICROPHONE_CONSTRAINTS);
    const tracks = stream.getTracks();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = frameSize;
    source.connect(analyser);
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    let stopped = false;
    return {
      sampleRate: context.sampleRate,
      frameSize,
      read: into => analyser.getFloatTimeDomainData(into as Float32Array<ArrayBuffer>),
      stop() {
        if (stopped) return;
        stopped = true;
        tracks.forEach(track => track.stop());
        source.disconnect();
        void context.close();
      },
      onEnded(listener) {
        for (const track of tracks) track.addEventListener('ended', listener, { once: true });
      },
    };
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    void context.close();
    throw toMicrophoneError(error);
  }
}
