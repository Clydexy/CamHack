import { useEffect, useState } from 'react';
import type { TabProps } from '../registry';
import { useMultiplierRun, type MultiplierRun } from '../../shared/runStore';
import { TabHeader } from '../../shared/ui';
import { ConstellationSection } from './ConstellationSection';
import { DriftChart } from './DriftChart';
import { DriftLab } from './DriftLab';
import { GateExplorer } from './GateExplorer';
import './phasors.css';

/**
 * The Multiplier tab publishes after every gate. This tab stays mounted while hidden,
 * so it takes a new run only while it is the one showing.
 */
function useFollowedRun(active: boolean): MultiplierRun | null {
  const published = useMultiplierRun();
  const [followed, setFollowed] = useState<MultiplierRun | null>(null);
  useEffect(() => { if (active) setFollowed(published); }, [active, published]);
  return followed;
}

export default function PhasorsTab({ active }: TabProps) {
  const run = useFollowedRun(active);
  return <div className="tab-page phasors-page">
    <TabHeader eyebrow="INTERFERENCE, DRAWN" title="Two arrows add or cancel"
      subtitle={<>Each speaker's tone is an arrow: its length is loudness, its angle is timing. The microphone hears the
        arrows added tip to tail, and a gate only asks whether that sum reaches past a circle. Push the speakers out of
        sync and the right arrow swings round, dragging the answer with it.</>}/>

    <h2 className="phasors-section">One gate</h2>
    <GateExplorer active={active}/>

    <h2 className="phasors-section">A whole multiplication</h2>
    <ConstellationSection run={run}/>

    <h2 className="phasors-section">Drifting out of sync</h2>
    <DriftChart run={run}/>
    <DriftLab active={active}/>
  </div>;
}
