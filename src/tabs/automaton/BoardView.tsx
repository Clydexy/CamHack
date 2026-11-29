// The canvas of generations and, under it, the amplitudes the microphone fit for the newest row.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { cellAt, drawAmplitudes, drawBoard, layoutFor, prepareCanvas } from './draw';
import type { AutomatonSession } from './session';

const MAX_HEIGHT = 620;
const STRIP_HEIGHT = 54;

// Width of an element in CSS pixels; keeps the last value while the tab is hidden.
function useWidth(fallback: number) {
  const element = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const measure = () => { if (node.clientWidth > 0) setWidth(node.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [element, width] as const;
}

// Re-rendered by the tab whenever the session changes, so it redraws after every render.
export function BoardView({ session }: { session: AutomatonSession }) {
  const [frame, width] = useWidth(720);
  const picture = useRef<HTMLCanvasElement>(null);
  const strip = useRef<HTMLCanvasElement>(null);
  const { board } = session;
  const layout = layoutFor(board.shape.cells, board.shape.generations + 1, width, MAX_HEIGHT);
  const completed = board.completed;
  const latest = board.latest;

  useEffect(() => {
    const context = picture.current && prepareCanvas(picture.current, layout.width, layout.height);
    if (context) drawBoard(context, board, layout, completed < board.shape.generations ? completed + 1 : null);
    const bars = strip.current && prepareCanvas(strip.current, layout.width, STRIP_HEIGHT);
    if (bars) drawAmplitudes(bars, board, latest, layout, STRIP_HEIGHT);
  });

  const toggle = (event: MouseEvent<HTMLCanvasElement>) => {
    const hit = picture.current && cellAt(picture.current, layout, event.clientX, event.clientY);
    if (hit && hit.generation === 0) session.toggleStartCell(hit.cell);
  };

  return <div ref={frame} className="automaton-board">
    <canvas ref={picture} className={session.editable ? 'automaton-editable' : ''} onClick={toggle}
      role="img" aria-label={`Rule ${board.shape.rule}: ${completed} of ${board.shape.generations} generations decoded from sound`}/>
    <div className="automaton-strip-label">
      <span>{latest ? `What the microphone fit for generation ${latest}, one bar per cell` : 'Amplitude per cell appears with the first generation'}</span>
      <span>line: threshold · full height: both speakers in phase</span>
    </div>
    <canvas ref={strip} role="img" aria-label="Fitted carrier amplitude for each cell of the newest generation"/>
  </div>;
}
