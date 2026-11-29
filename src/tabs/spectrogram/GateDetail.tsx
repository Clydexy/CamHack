// What one block of the spectrogram was: its spectrum and the gate (or gates) decoded from it.
import type { ReactNode } from 'react';
import { Card, Stat } from '../../shared/ui';
import type { FrequencyAxis } from './axis';
import type { CaptureBlock, GateReading } from './blocks';
import { SpectrumPlot } from './SpectrumPlot';

interface GateDetailProps {
  block: CaptureBlock | null;
  axis: FrequencyAxis;
  floorDb: number;
  ceilDb: number;
  badge: ReactNode;
}

const bitText = (bit: number | null) => bit === null ? '—' : String(bit);
const diverged = (gate: GateReading) => gate.reference !== null && gate.output !== null && gate.output !== gate.reference;

function verdict(gate: GateReading): { text: string; tone: 'good' | 'bad' | 'warn' } {
  if (gate.output === null) return { text: 'INVALID', tone: 'warn' };
  return diverged(gate) ? { text: 'DIVERGED', tone: 'bad' } : { text: 'MATCH', tone: 'good' };
}

function SingleGate({ gate }: { gate: GateReading }) {
  const result = verdict(gate);
  return <div className="stat-row">
    <Stat label={`Inputs ${gate.wires.join(' · ')}`} value={gate.inputs.length ? gate.inputs.join(' · ') : '—'}/>
    <Stat label="Decoded bit" value={bitText(gate.output)} tone={result.tone}/>
    <Stat label="Digital reference" value={<>{bitText(gate.reference)} <span className={`spectrogram-verdict ${result.tone}`}>{result.text}</span></>}/>
    <Stat label={`Amplitude · threshold ${gate.threshold ?? '—'}`} value={gate.amplitude === null ? '—' : gate.amplitude.toFixed(3)}/>
    <Stat label="Carrier" value={gate.frequency ? `${gate.frequency} Hz` : '—'}/>
  </div>;
}

function GateTable({ gates }: { gates: GateReading[] }) {
  return <div className="spectrogram-gate-table-wrap"><table className="spectrogram-gate-table">
    <thead><tr><th>Gate</th><th>Carrier</th><th>Inputs</th><th>Amplitude</th><th>Threshold</th><th>Bit</th><th>Reference</th></tr></thead>
    <tbody>{gates.map(gate => <tr key={gate.id} className={diverged(gate) ? 'diverged' : ''}>
      <td>{gate.id}</td><td>{gate.frequency} Hz</td><td>{gate.inputs.join(' · ')}</td>
      <td>{gate.amplitude === null ? '—' : gate.amplitude.toFixed(3)}</td><td>{gate.threshold ?? '—'}</td>
      <td>{bitText(gate.output)}</td><td>{bitText(gate.reference)} {verdict(gate).text}</td>
    </tr>)}</tbody>
  </table></div>;
}

export function GateDetail({ block, axis, floorDb, ceilDb, badge }: GateDetailProps) {
  if (!block) {
    return <Card title="Selected capture" aside={badge}>
      <p className="tab-note">Click a block of the spectrogram (or focus it and use ← →) to see that gate’s spectrum, inputs and decoded bit.</p>
    </Card>;
  }
  const single = block.gates.length === 1 ? block.gates[0] : null;
  const duration = block.samples ? block.samples.length / block.sampleRate * 1000 : 0;
  const title = single ? `${single.type} gate ${single.id}` : `Capture ${block.label}: ${block.gates.length} gates on separate carriers`;
  return <Card title={title} aside={badge}>
    <div className="spectrogram-detail">
      <div className="tab-stack">
        {single ? <SingleGate gate={single}/> : <GateTable gates={block.gates}/>}
        <p className="tab-note">
          {block.samples
            ? <>{block.samples.length} samples at {block.sampleRate / 1000} kHz ({duration.toFixed(duration < 10 ? 2 : 0)} ms). </>
            : <>This capture has no usable samples, so no bit could be decoded. </>}
          The dot is the fitted carrier amplitude; the amber bar is the threshold it was compared with. 0 dB is one speaker playing a 1.
        </p>
      </div>
      <SpectrumPlot samples={block.samples} sampleRate={block.sampleRate} gates={block.gates} axis={axis} floorDb={floorDb} ceilDb={ceilDb}/>
    </div>
  </Card>;
}
