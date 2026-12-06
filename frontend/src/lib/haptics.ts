// Per-stage tactile haptics for the reasoning-effort bar:
// uses native macOS Force Touch trackpad feedback (NSHapticFeedbackManager) in Pong.app
// and falls back to the Web Vibration API on supported touch browsers.

export type MacHapticPattern = 'generic' | 'alignment' | 'levelChange';

export interface EffortHapticCue {
  /** Native macOS AppKit pattern(s); optional second pulse creates a tactile crescendo on Max. */
  readonly mac: readonly MacHapticPattern[];
  readonly secondPulseDelayMs?: number;
  /** Web Vibration API pattern in milliseconds for touch devices. */
  readonly vibrate: number | readonly number[];
}

export const EFFORT_STAGE_HAPTICS: readonly EffortHapticCue[] = [
  { mac: ['generic'], vibrate: 8 }, // 0: Off — soft release click
  { mac: ['levelChange'], vibrate: 12 }, // 1: Low — crisp step tick
  { mac: ['alignment'], vibrate: 18 }, // 2: Medium (Recommended) — magnetic detent snap
  { mac: ['levelChange'], vibrate: 24 }, // 3: High — firm step tick
  { mac: ['levelChange', 'alignment'], secondPulseDelayMs: 42, vibrate: [16, 28, 28] }, // 4: Max — double-pulse crescendo
];

interface HapticHost {
  readonly pongDesktop?: {
    readonly triggerHaptic?: (pattern: MacHapticPattern) => void;
  };
  readonly navigator?: {
    readonly vibrate?: (pattern: number | number[]) => boolean;
  };
}

let pendingSecondPulse: ReturnType<typeof setTimeout> | null = null;

/** Cancels any queued follow-up haptic pulse (for unmount or rapid scrubbing). */
export function cancelPendingHaptic(): void {
  if (pendingSecondPulse !== null) {
    clearTimeout(pendingSecondPulse);
    pendingSecondPulse = null;
  }
}

/** Triggers a single native macOS Force Touch haptic detent (no-op when unavailable). */
export function triggerHaptic(
  pattern: MacHapticPattern = 'alignment',
  host: HapticHost = typeof window !== 'undefined' ? (window as unknown as HapticHost) : {},
): void {
  const nativeTrigger = host.pongDesktop?.triggerHaptic;
  if (typeof nativeTrigger === 'function') {
    try {
      nativeTrigger(pattern);
    } catch {
      // Ignore hardware unavailability
    }
    return;
  }
  const vib = host.navigator?.vibrate;
  if (typeof vib === 'function') {
    try {
      vib.call(host.navigator, pattern === 'levelChange' ? 14 : 10);
    } catch {
      // Ignore browser gesture rejections
    }
  }
}

/** Triggers the distinct tactile feedback cue for an effort bar stage (0..4). */
export function triggerEffortHaptic(
  level: number,
  host: HapticHost = typeof window !== 'undefined' ? (window as unknown as HapticHost) : {},
): EffortHapticCue {
  const idx = Math.max(0, Math.min(EFFORT_STAGE_HAPTICS.length - 1, Math.round(level)));
  const cue = EFFORT_STAGE_HAPTICS[idx]!;
  cancelPendingHaptic();

  const nativeTrigger = host.pongDesktop?.triggerHaptic;
  if (typeof nativeTrigger === 'function') {
    try {
      nativeTrigger(cue.mac[0]!);
      if (cue.mac[1]) {
        const followUp = cue.mac[1];
        pendingSecondPulse = setTimeout(() => {
          pendingSecondPulse = null;
          try {
            nativeTrigger(followUp);
          } catch {
            // Ignore hardware unavailability
          }
        }, cue.secondPulseDelayMs ?? 42);
      }
    } catch {
      // Ignore bridge errors
    }
    return cue;
  }

  const vib = host.navigator?.vibrate;
  if (typeof vib === 'function') {
    try {
      const payload = typeof cue.vibrate === 'number' ? cue.vibrate : [...cue.vibrate];
      vib.call(host.navigator, payload);
    } catch {
      // Ignore browser permission/gesture rejections
    }
  }

  return cue;
}
