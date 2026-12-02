import { describe, expect, it } from 'vitest';
import { anchoredCrop, centeredCrop, defaultRatio, type Ratio } from './photo-crop';

describe('fixed crop geometry', () => {
  it('uses the displayed orientation and centers the initial frame', () => {
    for (const [w, h, r] of [
      [3001, 4000, '2:3'],
      [4000, 3001, '3:2'],
      [65, 65, '3:2'],
    ] as const) {
      expect(defaultRatio(w, h)).toBe(r);
      const c = centeredCrop(w, h, r);
      expect(c.width * (r === '3:2' ? 2 : 3)).toBe(c.height * (r === '3:2' ? 3 : 2));
      expect(Math.abs(c.x * 2 + c.width - w)).toBeLessThanOrEqual(1);
      expect(Math.abs(c.y * 2 + c.height - h)).toBeLessThanOrEqual(1);
      expect(centeredCrop(w, h, r, c)).toEqual(c);
    }
  });
  it('keeps corners and reversed drags within the source including on odd pixel edges', () => {
    for (const ratio of ['3:2', '2:3'] as Ratio[]) {
      for (const x of [0, 16, 33])
        for (const y of [0, 12, 25]) {
          const c = anchoredCrop({ x: 10, y: 14 }, { x, y }, 33, 25, ratio)!;
          expect(c.width * (ratio === '3:2' ? 2 : 3)).toBe(c.height * (ratio === '3:2' ? 3 : 2));
          expect(c.x).toBeGreaterThanOrEqual(0);
          expect(c.y).toBeGreaterThanOrEqual(0);
          expect(c.x + c.width).toBeLessThanOrEqual(33);
          expect(c.y + c.height).toBeLessThanOrEqual(25);
        }
    }
    expect(centeredCrop(2, 3, '3:2').width).toBe(0);
  });
});
