// View settings shared by the three sources.
import { pentatonic } from '../../shared/music';
import { describePitch, type FrequencyScale } from './axis';
import type { Lane } from './overlay';

export interface SourceProps {
  active: boolean;
  scale: FrequencyScale;
  // Decibels between the darkest and the brightest colour.
  rangeDb: number;
}

// Two speakers adding in phase reach twice the amplitude of one, about +6 dB.
export const UNIT_CEILING_DB = 6;
export const UNIT_REFERENCE = 're one speaker';

// The single-carrier hardware run and the notes used by the multi-pitch demos.
export const HARDWARE_CARRIER = 2200;
export const TUNE_CARRIERS = pentatonic('C6', 10);

export const noteLane = (frequency: number): Lane => ({ frequency, label: describePitch(frequency).note });
export const hertzLane = (frequency: number): Lane => ({ frequency, label: `${frequency} Hz` });
