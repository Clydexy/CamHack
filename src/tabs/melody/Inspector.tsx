// Details of one gate: what the speakers played and how the bit was decoded.
import type { Bit } from '../../engine/acoustic';
import type { GateResult } from './engine';
import type { ScheduledGate } from './schedule';

interface InspectorProps {
  entry: ScheduledGate;
  order: number;
  result: GateResult | undefined;   // undefined until the playhead reaches the gate
  expected: Bit;
  pinned: boolean;                  // false while it follows the playhead
}

const AMPLITUDE_SCALE = 2.2;  // right edge of the amplitude bar; two tones in phase reach 2

function SpeakerLine({ side, wire, level, phase }: { side: 'left' | 'right'; wire: string; level: number | undefined; phase?: number }) {
  const playing = level !== undefined && level > 0;
  return <div className={`melody-speaker ${side} ${playing ? 'on' : ''}`}>
    <span>{side === 'left' ? 'LEFT' : 'RIGHT'}</span>
    <b>{wire}</b>
    <em>{level === undefined ? '·' : level}</em>
    <small>{level === undefined ? 'not played yet' : playing ? `tone${phase ? ' · 180°' : ' · 0°'}` : 'silent'}</small>
  </div>;
}

export function Inspector({ entry, order, result, expected, pinned }: InspectorProps) {
  const { gate } = entry;
  const amplitude = result?.amplitude;
  const heard = amplitude !== undefined && Number.isFinite(amplitude);
  const threshold = result?.threshold ?? (gate.type === 'AND' ? 1.5 : 0.5);
  const diverged = result !== undefined && result.output !== expected;
  return <div className="melody-inspector">
    <div className="melody-inspector-head">
      <div>
        <span className="eyebrow">GATE {order + 1} · {pinned ? 'SELECTED' : 'UNDER THE PLAYHEAD'}</span>
        <h2 className="mono">{gate.id}</h2>
      </div>
      <span className="pill">{gate.type}</span>
      <span className="melody-note-tag"><b>{entry.note}</b>{entry.frequency} Hz</span>
    </div>
    <div className="melody-speakers">
      <SpeakerLine side="left" wire={gate.inputs[0]} level={result?.left}/>
      <SpeakerLine side="right" wire={gate.type === 'NOT' ? 'reference tone' : gate.inputs[1]} level={result?.right} phase={result?.rightPhase}/>
    </div>
    <div className="melody-decode">
      <div className="melody-amplitude">
        <i style={{ width: `${heard ? Math.min(100, amplitude / AMPLITUDE_SCALE * 100) : 0}%` }}/>
        <span style={{ left: `${threshold / AMPLITUDE_SCALE * 100}%` }}/>
      </div>
      <dl>
        <div><dt>Measured amplitude</dt><dd>{heard ? amplitude.toFixed(3) : '·'}</dd></div>
        <div><dt>Threshold</dt><dd>{threshold.toFixed(1)}</dd></div>
        <div><dt>Decoded bit</dt><dd className={diverged ? 'red-text' : result ? 'green-text' : ''}>{result ? result.output ?? 'invalid' : '·'}</dd></div>
        <div><dt>Digital reference</dt><dd>{expected}{result && (diverged ? ' · differs' : ' · agrees')}</dd></div>
      </dl>
    </div>
  </div>;
}
