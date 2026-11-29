// Spectrogram tab: the computation as a picture of sound over time.
import { useState } from 'react';
import { latestRun } from '../../shared/runStore';
import { Card, Range, TabHeader } from '../../shared/ui';
import type { TabProps } from '../registry';
import type { FrequencyScale } from './axis';
import { legendGradient } from './colormap';
import { LiveView } from './LiveView';
import { RunView } from './RunView';
import { ScoreView } from './ScoreView';
import './spectrogram.css';

type Source = 'run' | 'score' | 'live';

const SOURCES: { id: Source; label: string }[] = [
  { id: 'run', label: 'Latest run' },
  { id: 'score', label: 'Gate tune' },
  { id: 'live', label: 'Live microphone' },
];

const SCALES: { id: FrequencyScale; label: string }[] = [
  { id: 'log', label: 'Piano roll' },
  { id: 'linear', label: 'Linear Hz' },
];

// Open on the run if the Multiplier tab has one, otherwise on the tune, which needs no input.
const initialSource = (): Source => latestRun()?.traces.length ? 'run' : 'score';

export default function SpectrogramTab({ active }: TabProps) {
  const [source, setSource] = useState<Source>(initialSource);
  const [scale, setScale] = useState<FrequencyScale>('log');
  const [rangeDb, setRangeDb] = useState(60);
  const view = { active, scale, rangeDb };

  return <div className="tab-page">
    <TabHeader eyebrow="SPECTROGRAM" title="The computation as sheet music"
      subtitle="Time runs left to right, pitch runs bottom to top, and brightness is energy. Every gate is a burst of tone: bright where two speakers agree, dark where they cancel.">
      <div className="spectrogram-segmented" role="group" aria-label="Sound source">
        {SOURCES.map(option => <button key={option.id} aria-pressed={source === option.id}
          className={`ghost-button ${source === option.id ? 'active' : ''}`} onClick={() => setSource(option.id)}>{option.label}</button>)}
      </div>
    </TabHeader>

    <Card className="spectrogram-controls">
      <div className="tab-row spectrogram-toolbar">
        <div className="spectrogram-control">
          <span className="spectrogram-control-label">Frequency axis</span>
          <div className="spectrogram-segmented" role="group" aria-label="Frequency axis">
            {SCALES.map(option => <button key={option.id} aria-pressed={scale === option.id}
              className={`ghost-button ${scale === option.id ? 'active' : ''}`} onClick={() => setScale(option.id)}>{option.label}</button>)}
          </div>
        </div>
        <div className="spectrogram-slider">
          <Range label="Dynamic range" value={rangeDb} min={30} max={90} step={5} unit=" dB" onChange={setRangeDb}/>
        </div>
        <div className="spectrogram-control spectrogram-legend">
          <span className="spectrogram-control-label">Energy</span>
          <div className="spectrogram-legend-bar" style={{ background: legendGradient }}/>
          <div className="spectrogram-legend-ends"><span>quiet · −{rangeDb} dB</span><span>loud</span></div>
        </div>
      </div>
    </Card>

    {source === 'run' && <RunView {...view}/>}
    {source === 'score' && <ScoreView {...view}/>}
    {source === 'live' && <LiveView {...view}/>}
  </div>;
}
