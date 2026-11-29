import { describe, expect, it } from 'vitest';
import { seededRandom } from '../../engine/acoustic';
import { glyphs, LEVELS } from './model';
import { addNoise, blank, withPixel } from './pixels';

describe('pad edits', () => {
  it('paints one cell without touching the original', () => {
    const empty = blank();
    const painted = withPixel(empty, 9, 1);
    expect(painted[9]).toBe(1);
    expect(empty[9]).toBe(0);
    expect(withPixel(painted, 9, 1)).toBe(painted);
  });

  it('adds noise that keeps pixels on the data grid and most of the glyph', () => {
    const noisy = addNoise(glyphs[8], seededRandom(3));
    expect(noisy).not.toEqual(glyphs[8]);
    for (const value of noisy) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      expect(Math.abs(value * LEVELS - Math.round(value * LEVELS))).toBeLessThan(1e-4);
    }
    const kept = glyphs[8].filter((value, i) => value === 1 && noisy[i] > 0.5).length;
    expect(kept).toBeGreaterThan(0.8 * glyphs[8].filter(value => value === 1).length);
  });
});
