import { useCallback, useEffect, useRef, useState } from 'react';
import { openMicrophone, toMicrophoneError, type MicrophoneFeed } from './microphone';

export type MicrophoneStatus = 'idle' | 'requesting' | 'listening' | 'failed';
interface MicrophoneState { status: MicrophoneStatus; message: string | null; feed: MicrophoneFeed | null }

const IDLE: MicrophoneState = { status: 'idle', message: null, feed: null };

// Owns the microphone stream for a component. `listen` must be called from a user gesture.
// The stream is released when the user stops it, when `active` turns false, when the device
// goes away, or when the component unmounts; it never restarts by itself.
export function useMicrophone(active: boolean, frameSize: number) {
  const [state, setState] = useState<MicrophoneState>(IDLE);
  // Counts the streams opened so far, so a view can tell a new stream from a stopped one.
  const [session, setSession] = useState(0);
  const feed = useRef<MicrophoneFeed | null>(null);
  // Bumped on every listen or stop, so a permission prompt answered late is ignored.
  const attempt = useRef(0);

  const release = useCallback(() => {
    attempt.current++;
    feed.current?.stop();
    feed.current = null;
  }, []);

  const stop = useCallback((message: string | null = null) => {
    release();
    setState(message ? { status: 'failed', message, feed: null } : IDLE);
  }, [release]);

  const listen = useCallback(async () => {
    release();
    const mine = attempt.current;
    setState({ status: 'requesting', message: null, feed: null });
    try {
      const opened = await openMicrophone(frameSize);
      if (attempt.current !== mine) { opened.stop(); return; }
      feed.current = opened;
      opened.onEnded(() => { if (feed.current === opened) stop('The microphone stream ended. Press Listen to start again.'); });
      setSession(count => count + 1);
      setState({ status: 'listening', message: null, feed: opened });
    } catch (error) {
      if (attempt.current === mine) setState({ status: 'failed', message: toMicrophoneError(error).message, feed: null });
    }
  }, [frameSize, release, stop]);

  useEffect(() => {
    if (!active && (feed.current || state.status === 'requesting')) stop();
  }, [active, state.status, stop]);
  useEffect(() => release, [release]);

  return { ...state, session, listen, stop: useCallback(() => stop(), [stop]) };
}
