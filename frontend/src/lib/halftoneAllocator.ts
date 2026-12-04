// Allocates the 80 saved halftone backgrounds so every new agent session gets a fresh scene,
// and derives frosted-glass tints that stay legible over each scene.
import { HALFTONE_BACKGROUNDS } from '../data/halftoneBackgrounds';
import type { HalftoneBackground } from '../types/cockpit';

const COUNT = HALFTONE_BACKGROUNDS.length;

/** Session id -> 1-based halftone index. Same shape as `CockpitState.backgroundAssignments`. */
export type HalftoneAssignments = Readonly<Record<string, number>>;

function wrapIndex(index: number): number {
  const n = Number.isFinite(index) ? Math.trunc(index) : 1;
  return ((((n - 1) % COUNT) + COUNT) % COUNT) + 1;
}

/** 1-based lookup; out-of-range or non-integer input wraps into 1..80. */
export function getHalftoneByIndex(index: number): HalftoneBackground {
  return HALFTONE_BACKGROUNDS[wrapIndex(index) - 1]!;
}

/**
 * Returns the first index (scanning from `1 + seedOffset`, wrapping) with the lowest use count.
 * Until all 80 are used this is the first unused index; after that it cycles least-used first.
 */
export function allocateNextHalftoneIndex(usedIndices: readonly number[], seedOffset = 0): number {
  const counts = new Array<number>(COUNT).fill(0);
  for (const used of usedIndices) {
    if (Number.isInteger(used) && used >= 1 && used <= COUNT) counts[used - 1]! += 1;
  }
  const minCount = Math.min(...counts);
  const start = wrapIndex(1 + (Number.isFinite(seedOffset) ? Math.trunc(seedOffset) : 0)) - 1;
  for (let step = 0; step < COUNT; step += 1) {
    const slot = (start + step) % COUNT;
    if (counts[slot] === minCount) return slot + 1;
  }
  return start + 1; // unreachable: some slot always holds the minimum
}

/** Assigns a new background to `sessionId` unless it already has one. Never mutates `map`. */
export function assignBackgroundForSession(
  map: HalftoneAssignments,
  sessionId: string,
  seedOffset = 0,
): { readonly assignments: HalftoneAssignments; readonly index: number } {
  const existing = map[sessionId];
  if (existing !== undefined) return { assignments: map, index: existing };
  const index = allocateNextHalftoneIndex(Object.values(map), seedOffset);
  return { assignments: { ...map, [sessionId]: index }, index };
}

export function getBackgroundForSession(
  map: HalftoneAssignments,
  sessionId: string,
): HalftoneBackground | undefined {
  const index = map[sessionId];
  return index === undefined ? undefined : getHalftoneByIndex(index);
}

export function serializeAssignments(map: HalftoneAssignments): string {
  return JSON.stringify(map);
}

/** Parses persisted assignments, dropping any entry that is not a 1..80 integer. Bad input yields `{}`. */
export function deserializeAssignments(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const result: Record<string, number> = {};
  for (const [sessionId, value] of Object.entries(parsed)) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= COUNT) {
      result[sessionId] = value;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Frosted-glass tint
// ---------------------------------------------------------------------------

type Rgb = readonly [number, number, number];

export interface FrostedGlassTint {
  readonly colorScheme: 'dark' | 'light';
  /** Card fill, e.g. `rgba(12, 30, 34, 0.62)`. */
  readonly surface: string;
  /** Denser fill for modals and the composer. */
  readonly surfaceStrong: string;
  readonly border: string;
  readonly text: string;
  readonly mutedText: string;
  readonly accent: string;
  readonly shadow: string;
  readonly alpha: number;
  /** Worst-case WCAG contrast of `text` on `surface` composited over the sky or the horizon. */
  readonly contrastRatio: number;
}

export const MIN_GLASS_TEXT_CONTRAST = 4.5;
const LIGHT_TEXT: Rgb = [247, 248, 250];
const DARK_TEXT: Rgb = [16, 20, 24];
const INK: Rgb = [8, 11, 16];
const WHITE: Rgb = [255, 255, 255];

function parseHex(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.replace(/./g, (c) => c + c) : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Invalid hex colour: ${hex}`);
  const value = parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const rgba = ([r, g, b]: Rgb, a: number) =>
  `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(2))})`;

/**
 * Dark skies get dark smoked glass with light text; light skies get milky glass with dark text.
 * The fill alpha is raised in steps until text clears WCAG AA over both the sky and horizon colours.
 */
export function computeFrostedGlassTint(bg: HalftoneBackground): FrostedGlassTint {
  const sky = parseHex(bg.skyHex);
  const horizon = parseHex(bg.horizonHex);
  const dark = bg.isDarkSky;
  const base = dark ? mix(sky, INK, 0.7) : mix(horizon, WHITE, 0.78);
  const text = dark ? LIGHT_TEXT : DARK_TEXT;

  const worstContrast = (alpha: number) =>
    Math.min(
      contrastRatio(text, mix(sky, base, alpha)),
      contrastRatio(text, mix(horizon, base, alpha)),
    );

  let alpha = 0.55;
  while (alpha < 0.95 && worstContrast(alpha) < MIN_GLASS_TEXT_CONTRAST) alpha += 0.05;
  alpha = Math.min(alpha, 0.95);

  return {
    colorScheme: dark ? 'dark' : 'light',
    surface: rgba(base, alpha),
    surfaceStrong: rgba(base, Math.min(alpha + 0.15, 0.97)),
    border: dark ? rgba(WHITE, 0.16) : rgba(INK, 0.12),
    text: rgba(text, 1),
    mutedText: rgba(text, 0.72),
    accent: bg.accentHex,
    shadow: `0 12px 40px ${rgba(mix(sky, INK, 0.6), 0.35)}`,
    alpha: Number(alpha.toFixed(2)),
    contrastRatio: Number(worstContrast(alpha).toFixed(2)),
  };
}
