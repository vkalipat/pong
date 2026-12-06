import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelPendingHaptic, EFFORT_STAGE_HAPTICS, triggerEffortHaptic, type MacHapticPattern } from './haptics';

afterEach(() => {
  cancelPendingHaptic();
  vi.useRealTimers();
});

describe('triggerEffortHaptic', () => {
  it('defines a distinct cue for every one of the five effort bar stages', () => {
    expect(EFFORT_STAGE_HAPTICS).toHaveLength(5);
    expect(EFFORT_STAGE_HAPTICS[0]!.mac).toEqual(['generic']);
    expect(EFFORT_STAGE_HAPTICS[1]!.mac).toEqual(['levelChange']);
    expect(EFFORT_STAGE_HAPTICS[2]!.mac).toEqual(['alignment']); // Recommended magnetic notch
    expect(EFFORT_STAGE_HAPTICS[3]!.mac).toEqual(['levelChange']);
    expect(EFFORT_STAGE_HAPTICS[4]!.mac).toEqual(['levelChange', 'alignment']); // Max double-pulse
  });

  it('invokes native macOS haptics via pongDesktop including delayed Max second pulse', () => {
    vi.useFakeTimers();
    const calls: MacHapticPattern[] = [];
    const host = { pongDesktop: { triggerHaptic: (p: MacHapticPattern) => calls.push(p) } };

    triggerEffortHaptic(2, host);
    expect(calls).toEqual(['alignment']);

    triggerEffortHaptic(4, host);
    expect(calls).toEqual(['alignment', 'levelChange']);
    vi.advanceTimersByTime(50);
    expect(calls).toEqual(['alignment', 'levelChange', 'alignment']);
  });

  it('cancels a pending Max second pulse when scrubbing quickly to another stage', () => {
    vi.useFakeTimers();
    const calls: MacHapticPattern[] = [];
    const host = { pongDesktop: { triggerHaptic: (p: MacHapticPattern) => calls.push(p) } };

    triggerEffortHaptic(4, host);
    triggerEffortHaptic(3, host);
    vi.advanceTimersByTime(100);
    expect(calls).toEqual(['levelChange', 'levelChange']);
  });

  it('falls back to navigator.vibrate on web hosts without pongDesktop', () => {
    const vibrate = vi.fn(() => true);
    triggerEffortHaptic(0, { navigator: { vibrate } });
    triggerEffortHaptic(4, { navigator: { vibrate } });
    expect(vibrate).toHaveBeenNthCalledWith(1, 8);
    expect(vibrate).toHaveBeenNthCalledWith(2, [16, 28, 28]);
  });

  it('clamps out-of-range stages safely', () => {
    const calls: MacHapticPattern[] = [];
    const host = { pongDesktop: { triggerHaptic: (p: MacHapticPattern) => calls.push(p) } };
    triggerEffortHaptic(-3, host);
    triggerEffortHaptic(99, host);
    expect(calls).toEqual(['generic', 'levelChange']);
  });
});
