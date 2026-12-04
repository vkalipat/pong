import { describe, expect, it } from 'vitest';
import { HALFTONE_BACKGROUNDS } from '../data/halftoneBackgrounds';
import {
  MIN_GLASS_TEXT_CONTRAST,
  allocateNextHalftoneIndex,
  assignBackgroundForSession,
  computeFrostedGlassTint,
  deserializeAssignments,
  getBackgroundForSession,
  getHalftoneByIndex,
  serializeAssignments,
  type HalftoneAssignments,
} from './halftoneAllocator';

describe('getHalftoneByIndex', () => {
  it('returns the matching 1-based background', () => {
    expect(getHalftoneByIndex(1).index).toBe(1);
    expect(getHalftoneByIndex(80).index).toBe(80);
  });

  it('wraps out-of-range and non-integer input', () => {
    expect(getHalftoneByIndex(81).index).toBe(1);
    expect(getHalftoneByIndex(0).index).toBe(80);
    expect(getHalftoneByIndex(-1).index).toBe(79);
    expect(getHalftoneByIndex(161).index).toBe(1);
    expect(getHalftoneByIndex(2.9).index).toBe(2);
    expect(getHalftoneByIndex(Number.NaN).index).toBe(1);
  });
});

describe('allocateNextHalftoneIndex', () => {
  it('picks the first unused index', () => {
    expect(allocateNextHalftoneIndex([])).toBe(1);
    expect(allocateNextHalftoneIndex([1, 2, 4])).toBe(3);
  });

  it('honours the seed offset and wraps around', () => {
    expect(allocateNextHalftoneIndex([], 10)).toBe(11);
    expect(allocateNextHalftoneIndex([80, 1], 79)).toBe(2);
  });

  it('never repeats an index across 80 consecutive allocations', () => {
    const used: number[] = [];
    for (let i = 0; i < 80; i += 1) used.push(allocateNextHalftoneIndex(used, 37));
    expect(new Set(used).size).toBe(80);
  });

  it('cycles least-used first once all 80 are taken', () => {
    const used = Array.from({ length: 80 }, (_, i) => i + 1);
    expect(allocateNextHalftoneIndex(used)).toBe(1);
    used.push(1, 2);
    expect(allocateNextHalftoneIndex(used)).toBe(3);
    const second: number[] = [...used];
    for (let i = 0; i < 78; i += 1) second.push(allocateNextHalftoneIndex(second));
    expect(new Set(second.slice(80)).size).toBe(80);
  });

  it('ignores invalid used values', () => {
    expect(allocateNextHalftoneIndex([0, -3, 81, 1.5, Number.NaN])).toBe(1);
  });
});

describe('session assignments', () => {
  it('assigns a new unused index per session and is idempotent', () => {
    let map: HalftoneAssignments = {};
    const seen = new Set<number>();
    for (let i = 0; i < 80; i += 1) {
      const result = assignBackgroundForSession(map, `s${i}`);
      seen.add(result.index);
      map = result.assignments;
    }
    expect(seen.size).toBe(80);
    const again = assignBackgroundForSession(map, 's5');
    expect(again.assignments).toBe(map);
    expect(again.index).toBe(map.s5);
    expect(assignBackgroundForSession(map, 's80').index).toBeGreaterThanOrEqual(1);
  });

  it('does not mutate the input map', () => {
    const map = Object.freeze({ a: 1 });
    const { assignments } = assignBackgroundForSession(map, 'b');
    expect(map).toEqual({ a: 1 });
    expect(assignments).toEqual({ a: 1, b: 2 });
  });

  it('looks up a session background', () => {
    expect(getBackgroundForSession({ a: 7 }, 'a')?.index).toBe(7);
    expect(getBackgroundForSession({ a: 7 }, 'missing')).toBeUndefined();
  });

  it('round-trips through serialization and rejects bad data', () => {
    const map = { a: 3, b: 80 };
    expect(deserializeAssignments(serializeAssignments(map))).toEqual(map);
    expect(deserializeAssignments(null)).toEqual({});
    expect(deserializeAssignments('not json')).toEqual({});
    expect(deserializeAssignments('[1,2]')).toEqual({});
    expect(deserializeAssignments('{"a":0,"b":81,"c":"5","d":2.5,"e":4}')).toEqual({ e: 4 });
  });
});

describe('computeFrostedGlassTint', () => {
  it('keeps text legible (WCAG AA) over every one of the 80 scenes', () => {
    expect(HALFTONE_BACKGROUNDS).toHaveLength(80);
    for (const bg of HALFTONE_BACKGROUNDS) {
      const tint = computeFrostedGlassTint(bg);
      expect(tint.contrastRatio, bg.slug).toBeGreaterThanOrEqual(MIN_GLASS_TEXT_CONTRAST);
      expect(tint.alpha).toBeGreaterThanOrEqual(0.55);
      expect(tint.alpha).toBeLessThanOrEqual(0.95);
      expect(tint.surface).toMatch(/^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
      expect(tint.accent).toBe(bg.accentHex);
    }
  });

  it('follows the sky polarity', () => {
    const dark = HALFTONE_BACKGROUNDS.find((bg) => bg.isDarkSky)!;
    const light = HALFTONE_BACKGROUNDS.find((bg) => !bg.isDarkSky);
    expect(computeFrostedGlassTint(dark).colorScheme).toBe('dark');
    expect(computeFrostedGlassTint(dark).text).toBe('rgba(247, 248, 250, 1)');
    if (light) {
      expect(computeFrostedGlassTint(light).colorScheme).toBe('light');
      expect(computeFrostedGlassTint(light).text).toBe('rgba(16, 20, 24, 1)');
    }
  });
});
