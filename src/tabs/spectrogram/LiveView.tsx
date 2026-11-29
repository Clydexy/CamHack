// Source C: what the room sounds like right now. The microphone opens only when the user
// presses Listen and closes when they stop, leave the tab or pick another source.
import { useMemo, useState } from 'react';
import { Card, Range } from '../../shared/ui';
import { axisFor } from './axis';
import { frameProducer, LIVE_FRAME, liveBinHz } from './live';
import { hertzLane, HARDWARE_CARRIER, noteLane, TUNE_CARRIERS, type SourceProps } from './settings';
import { useMicrophone } from './useMicrophone';
import { WaterfallPanel } from './WaterfallPanel';

const LANES = [...TUNE_CARRIERS.map(noteLane), hertzLane(HARDWARE_CARRIER)];
const CARRIERS = LANES.map(lane => lane.frequency);
const DEFAULT_SAMPLE_RATE = 48000;

export function LiveView({ active, scale, rangeDb }: SourceProps) {
  const microphone = useMicrophone(active, LIVE_FRAME);
  // Level shown in the brightest colour. Microphone gain varies widely, so it is adjustable.
  const [ceilDb, setCeilDb] = useState(-20);
  const { feed } = microphone;
  const sampleRate = feed?.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const producer = useMemo(() => feed ? frameProducer(into => feed.read(into), feed.sampleRate) : null, [feed]);
  const listening = microphone.status === 'listening';
  const requesting = microphone.status === 'requesting';

  return <Card title="Live microphone waterfall"
    aside={<span className={`pill ${listening ? 'physical' : ''}`}>{listening ? 'LIVE MICROPHONE' : 'MICROPHONE OFF'}</span>}>
    <div className="tab-stack">
      <div className="tab-row spectrogram-toolbar">
        {listening
          ? <button className="primary-button" onClick={microphone.stop}>Stop listening</button>
          : <button className="primary-button" disabled={requesting} onClick={() => void microphone.listen()}>{requesting ? 'Waiting for permission…' : 'Listen'}</button>}
        <div className="spectrogram-slider">
          <Range label="Brightest level" value={ceilDb} min={-60} max={0} unit=" dBFS" onChange={setCeilDb}/>
        </div>
        <span className="tab-note" role="status">
          {listening ? `Listening at ${(sampleRate / 1000).toFixed(1)} kHz. Nothing is recorded or sent anywhere.`
            : microphone.session ? 'Stopped. The last picture stays for inspection until you listen again.'
              : 'The browser asks for the microphone only when you press Listen.'}
        </span>
      </div>
      {microphone.message && <p className="spectrogram-alert" role="alert">{microphone.message}</p>}
      {/* Keyed by session, not by feed: stopping freezes the picture for inspection, and the next Listen clears it. */}
      <WaterfallPanel active={active} producer={producer} streamKey={microphone.session}
        binHz={liveBinHz(sampleRate)} axis={axisFor(scale, CARRIERS, sampleRate / 2)} floorDb={ceilDb - rangeDb} ceilDb={ceilDb}
        lanes={LANES} levelReference="dBFS"
        notice={listening ? 'Listening…' : requesting ? 'Waiting for microphone permission…' : 'Press Listen to watch the room'}
        ariaLabel="Scrolling spectrogram of the live microphone"/>
      <p className="tab-note">
        Watch a hardware run from the room: a single-carrier run shows up as dashes on the {HARDWARE_CARRIER} Hz lane, one per gate, and a
        multi-pitch run steps through the note lanes. Echo cancellation, noise suppression and automatic gain are switched off so steady
        tones survive. The microphone is never routed to the speakers.
      </p>
    </div>
  </Card>;
}
