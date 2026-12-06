import { describe, expect, it } from 'vitest';
import { formatCompactCount, formatRelativeAge } from './DitherCharts';

describe('DitherCharts helpers', () => {
  it('formats compact numeric counts cleanly across scales', () => {
    expect(formatCompactCount(0)).toBe('0');
    expect(formatCompactCount(42)).toBe('42');
    expect(formatCompactCount(1_250)).toBe('1.3K');
    expect(formatCompactCount(10_000)).toBe('10K');
    expect(formatCompactCount(999_500)).toBe('1M');
    expect(formatCompactCount(1_500_000)).toBe('1.5M');
    expect(formatCompactCount(-2_400)).toBe('−2.4K');
    expect(formatCompactCount(Number.NaN)).toBe('0');
  });

  it('formats relative ISO ages cleanly', () => {
    const now = Date.now();
    expect(formatRelativeAge(undefined)).toBe('—');
    expect(formatRelativeAge(new Date(now - 10_000).toISOString())).toBe('just now');
    expect(formatRelativeAge(new Date(now - 12 * 60_000).toISOString())).toBe('12m');
    expect(formatRelativeAge(new Date(now - 5 * 3_600_000).toISOString())).toBe('5h');
    expect(formatRelativeAge(new Date(now - 3 * 86_400_000).toISOString())).toBe('3d');
  });
});
