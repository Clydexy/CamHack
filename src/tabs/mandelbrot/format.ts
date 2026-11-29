// Number formatting for the tally.
import { toNumber, type FixedFormat } from './fixedPoint';

const UNITS: [number, string][] = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];

/** 1234567 → "1.23 M". */
export function formatCount(value: number): string {
  for (const [size, unit] of UNITS) if (value >= size) return `${(value / size).toPrecision(3)} ${unit}`;
  return String(Math.round(value));
}

const SPANS: [number, string][] = [[365.25 * 86400, 'year'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];

/** Seconds → "3.4 years", "18 days", "2.5 hours". */
export function formatDuration(seconds: number): string {
  const [size, name] = SPANS.find(([span]) => seconds >= span) ?? SPANS[SPANS.length - 1];
  const amount = seconds / size;
  const text = amount >= 100 ? Math.round(amount).toLocaleString('en-GB') : amount >= 10 ? amount.toFixed(0) : amount.toFixed(1);
  return `${text} ${name}${text === '1.0' ? '' : 's'}`;
}

/** A fixed-point point as "−0.7461 + 0.1016i". */
export function formatComplex(format: FixedFormat, x: number, y: number): string {
  const digits = Math.min(6, Math.ceil(format.fraction * 0.302));
  const re = toNumber(format, x), im = toNumber(format, y);
  const sign = (value: number) => (value < 0 ? '−' : '');
  return `${sign(re)}${Math.abs(re).toFixed(digits)} ${im < 0 ? '−' : '+'} ${Math.abs(im).toFixed(digits)}i`;
}

/** Seconds one real capture takes (SEGMENT in tools/probe_interference.py). */
export const CAPTURE_SECONDS = 0.512;
/** Gates per capture when every one of the hardware's 26 carriers holds an independent gate. */
export const MAX_CARRIERS = 26;
