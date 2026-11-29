// Colours for escape counts, drawn from the app's signal colours on its dark background.

type Rgb = [number, number, number];

/** Not yet rendered. */
export const UNRENDERED = 0xffff;

const INSIDE: Rgb = [4, 7, 12];
const PENDING: Rgb = [13, 20, 32];
const DIFFERENT: Rgb = [255, 116, 137];   // --red

// Position along the gradient → colour: night, dim cyan, --cyan, --purple, --amber, warm white.
const STOPS: [number, Rgb][] = [
  [0, [9, 16, 28]],
  [0.22, [24, 74, 102]],
  [0.45, [99, 213, 238]],
  [0.65, [172, 142, 244]],
  [0.85, [232, 181, 106]],
  [1, [255, 244, 220]],
];

function gradient(t: number): Rgb {
  const upper = Math.max(1, STOPS.findIndex(([position]) => position >= t));
  const [from, low] = STOPS[upper - 1], [to, high] = STOPS[upper];
  const mix = (t - from) / (to - from);
  return [0, 1, 2].map(channel => Math.round(low[channel] + (high[channel] - low[channel]) * mix)) as Rgb;
}

// Canvas pixels as little-endian RGBA words.
const pack = ([r, g, b]: Rgb) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;

/** Colour per escape count 0 … limit. Counts that reach the limit are inside the set. */
export function buildPalette(limit: number): Uint32Array {
  const palette = new Uint32Array(limit + 1);
  // The square root spends more of the gradient on the quick escapes that fill most of the view.
  for (let count = 0; count < limit; count++) palette[count] = pack(gradient(Math.sqrt(count / limit)));
  palette[limit] = pack(INSIDE);
  return palette;
}

/**
 * Fills `pixels` (RGBA words) from escape counts. With `compareWith`, pixels whose count
 * differs from it are painted in the divergence colour instead.
 */
export function paintCounts(pixels: Uint32Array, counts: Uint16Array, palette: Uint32Array, compareWith?: Uint16Array) {
  const pending = pack(PENDING), different = pack(DIFFERENT);
  for (let i = 0; i < counts.length; i++) {
    const count = counts[i];
    pixels[i] = count === UNRENDERED ? pending
      : compareWith && compareWith[i] !== count ? different
      : palette[count];
  }
}
