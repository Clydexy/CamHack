// Every tab of the workstation. Each one lives in its own folder and is loaded on first visit.
import type { ComponentType } from 'react';

// `active` is false while another tab is showing; a tab stays mounted once visited,
// so it must pause timers, animation frames and audio when inactive.
export interface TabProps { active: boolean }
export interface TabDefinition { id: string; label: string; load: () => Promise<{ default: ComponentType<TabProps> }> }

export const tabs: TabDefinition[] = [
  { id: 'multiplier', label: 'Multiplier', load: () => import('./multiplier') },
  { id: 'melody', label: 'Melody', load: () => import('./melody') },
  { id: 'phasors', label: 'Phasors', load: () => import('./phasors') },
  { id: 'spectrogram', label: 'Spectrogram', load: () => import('./spectrogram') },
  { id: 'automaton', label: 'Automaton', load: () => import('./automaton') },
  { id: 'mandelbrot', label: 'Mandelbrot', load: () => import('./mandelbrot') },
  { id: 'neuron', label: 'Neuron', load: () => import('./neuron') },
  { id: 'robustness', label: 'Robustness', load: () => import('./robustness') },
];
