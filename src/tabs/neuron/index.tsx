import { useEffect, useMemo, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { TabProps } from '../registry';
import { Card, ModeBadge, Range, Stat, TabHeader } from '../../shared/ui';
import { HardwareCard } from './HardwareCard';
import { argmax, glyphs, training } from './model';
import { Pad } from './Pad';
import { addNoise, blank, withPixel } from './pixels';
import { referenceScores } from './reference';
import { ScoreChart, ScoreLegend } from './ScoreChart';
import { testset } from './testset';
import { playCapture, stopAudio } from './sound';
import { ThesisCard } from './ThesisCard';
import { useInference, type Disturbance } from './useInference';
import './neuron.css';

const IN_SYNC: Disturbance = { phase: 0, jitter: 0, noise: 0 };

export default function NeuronTab({ active }: TabProps) {
  const [pixels, setPixels] = useState(() => glyphs[3].slice());
  const [disturbance, setDisturbance] = useState(IN_SYNC);
  const [sound, setSound] = useState(false);
  const reading = useInference(pixels, disturbance, sound, active);
  const reference = useMemo(() => referenceScores(pixels), [pixels]);
  const referencePrediction = argmax(reference);

  // Each capture is heard once while sound is on; leaving the tab or switching it off stops it.
  const audible = useRef(false);
  useEffect(() => {
    if (sound && active && reading) { playCapture(reading.inference); audible.current = true; }
  }, [reading, sound, active]);
  useEffect(() => {
    if ((!sound || !active) && audible.current) { stopAudio(); audible.current = false; }
  }, [sound, active]);

  const set = (change: Partial<Disturbance>) => setDisturbance(previous => ({ ...previous, ...change }));
  const inference = reading?.inference;
  const agrees = inference?.prediction === referencePrediction;
  const ranked = inference ? [...inference.scores].sort((a, b) => b - a) : [];
  const worstError = inference ? Math.max(...inference.scores.map((score, k) => Math.abs(score - reference[k]))) : 0;

  return <div className="tab-page">
    <TabHeader eyebrow="ANALOG INFERENCE" title="A neuron made of interference"
      subtitle={<>Two waves in the air add as signed numbers, and a signed weighted sum is all a neuron computes. Here a
        ten-class digit classifier runs on the same simulated speakers and microphone as the logic gates. Push the
        speakers out of sync and watch what the gates cannot do: be a little wrong.</>}>
      <ModeBadge mode="simulated"/>
    </TabHeader>

    <div className="tab-grid wide-side">
      <div className="tab-stack">
        <Card title="Input · 8 × 8 pixels" aside="click or drag to paint">
          <Pad pixels={pixels} onPaint={(index, value) => setPixels(previous => withPixel(previous, index, value))}/>
          <div className="neuron-presets" role="group" aria-label="Glyph presets">
            {glyphs.map((glyph, digit) => <button key={digit} className="ghost-button" onClick={() => setPixels(glyph.slice())}>{digit}</button>)}
          </div>
          <div className="tab-row">
            <button className="ghost-button" onClick={() => setPixels(previous => addNoise(previous))}>Add noise</button>
            <button className="ghost-button" onClick={() => setPixels(blank())}>Clear</button>
          </div>
          <p className="tab-note neuron-gap">The classifier is linear: 64 weights and a bias per digit, fitted to noisy,
            shifted copies of these ten glyphs. It recognises {(training.testAccuracy * 100).toFixed(1)}% of {testset.length}{' '}
            held-out digits, so it is not perfect even in sync.</p>
        </Card>

        <Card title="Synchronisation" aside={<button className="neuron-link" onClick={() => setDisturbance(IN_SYNC)}>resynchronise</button>}>
          <Range label="Phase error" value={disturbance.phase} max={180} unit="°" onChange={phase => set({ phase })}/>
          <Range label="Jitter ±" value={disturbance.jitter} max={180} unit="°" onChange={jitter => set({ jitter })}/>
          <Range label="Microphone noise" value={disturbance.noise} max={1} step={0.01} onChange={noise => set({ noise })}/>
          <p className="tab-note neuron-gap">Phase error puts every tone of the right speaker off by that angle. Jitter adds a
            fresh random angle within ± its value to each capture. Noise is added at the microphone, in units of speaker
            full scale. With jitter or noise the pad is captured again every 0.4 s.</p>
        </Card>

        <Card title="Sound" aside="off by default">
          <button className={`ghost-button ${sound ? 'active' : ''}`} aria-pressed={sound} onClick={() => setSound(on => !on)}>
            {sound ? <Volume2 size={14}/> : <VolumeX size={14}/>}{sound ? 'Playing each capture' : 'Play the chords'}
          </button>
          <p className="tab-note neuron-gap">Plays the two ten-note chords of each capture, 200 ms long: excitation on the left
            speaker, inhibition on the right, three times the level the simulation uses. Each digit has its own note;
            the loud notes on the left are the digits the drawing looks like.</p>
        </Card>
      </div>

      <div className="tab-stack">
        <Card title="Ten class scores from one capture" aside={<ModeBadge mode="simulated"/>}>
          {inference && <>
            <div className="neuron-verdict">
              <div className={`neuron-digit ${agrees ? 'good' : 'bad'}`} aria-label={`Acoustic prediction ${inference.prediction}`}>{inference.prediction}</div>
              <div className="neuron-verdict-text">
                <span className="eyebrow">ACOUSTIC PREDICTION</span>
                <span className={`pill ${agrees ? 'physical' : 'bad'}`}>
                  {agrees ? 'SAME AS DIGITAL REFERENCE' : `DIGITAL REFERENCE SAYS ${referencePrediction}`}</span>
              </div>
              <div className="stat-row">
                <Stat label="lead over runner-up" value={(ranked[0] - ranked[1]).toFixed(2)}/>
                <Stat label="largest score error" value={worstError < 0.005 ? '0.00' : worstError.toFixed(2)} tone={worstError < 0.05 ? 'good' : agrees ? 'warn' : 'bad'}/>
                <Stat label="captures" value={reading.captures}/>
              </div>
            </div>
            <ScoreChart acoustic={inference.scores} reference={reference} drives={inference.drives}
              prediction={inference.prediction} referencePrediction={referencePrediction}/>
            <ScoreLegend/>
          </>}
          <p className="tab-note neuron-caption">
            <b>What is electronic.</b> Before any sound, each speaker's level at each digit's note is mixed from the
            pixels: the left speaker gets the sum of that digit's positive weights times the pixels (excitation), the
            right speaker the sum of the magnitudes of its negative weights times the pixels (inhibition). The digit's
            bias is a constant tone on whichever side matches its sign.{' '}
            <b>What is acoustic.</b> The right speaker plays in antiphase, so at every note the air carries excitation
            minus inhibition: the subtraction is the interference. All ten notes share one 200 ms capture.{' '}
            <b>Reading the sign.</b> A microphone amplitude cannot be negative, so the sign is read from phase: a pilot
            chord from the left speaker alone, captured once in sync, sets each note's reference, and a note that
            arrives in step with its pilot counts as positive, one that arrives opposed as negative. The largest of
            the ten readings is the prediction.
          </p>
        </Card>

        <HardwareCard pixels={pixels} active={active}/>
        <ThesisCard active={active}/>
      </div>
    </div>
  </div>;
}
