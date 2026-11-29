// Perceptual colour map for sound energy: lightness rises steadily from the app's dark
// background through indigo, purple and cyan to a warm white, so brighter always means louder.
// Stops are in OKLCH, where equal steps look roughly equal.

interface Stop { at: number; lightness: number; chroma: number; hue: number }

const STOPS: Stop[] = [
  { at: 0, lightness: 0.115, chroma: 0.02, hue: 262 },
  { at: 0.22, lightness: 0.25, chroma: 0.085, hue: 282 },
  { at: 0.48, lightness: 0.47, chroma: 0.16, hue: 300 },
  { at: 0.7, lightness: 0.68, chroma: 0.13, hue: 245 },
  { at: 0.86, lightness: 0.83, chroma: 0.115, hue: 208 },
  { at: 1, lightness: 0.975, chroma: 0.06, hue: 95 },
];

function oklchToSrgb(lightness: number, chroma: number, hueDegrees: number): [number, number, number] {
  const hue = hueDegrees * Math.PI / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const encoded = linear.map(value => {
    const clipped = Math.max(0, Math.min(1, value));
    return clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055;
  });
  return [encoded[0], encoded[1], encoded[2]];
}

// Colour for a level between 0 (silence) and 1 (loudest), as sRGB components in 0..1.
export function colourAt(level: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, level));
  const upper = Math.max(1, STOPS.findIndex(stop => stop.at >= t));
  const from = STOPS[upper - 1];
  const to = STOPS[upper];
  const mixing = (t - from.at) / (to.at - from.at);
  const blend = (start: number, end: number) => start + (end - start) * mixing;
  return oklchToSrgb(blend(from.lightness, to.lightness), blend(from.chroma, to.chroma), blend(from.hue, to.hue));
}

export const cssColour = (level: number) => `rgb(${colourAt(level).map(value => Math.round(value * 255)).join(' ')})`;

// 256 RGBA entries, ready to copy into ImageData.
export const colourLut: Uint8ClampedArray = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let index = 0; index < 256; index++) {
    const [red, green, blue] = colourAt(index / 255);
    lut.set([Math.round(red * 255), Math.round(green * 255), Math.round(blue * 255), 255], index * 4);
  }
  return lut;
})();

// CSS gradient of the whole map, for the legend.
export const legendGradient = `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => cssColour(i / 12)).join(', ')})`;
