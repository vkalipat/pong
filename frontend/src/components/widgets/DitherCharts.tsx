// Dithered Obsidian-inspired analytics primitives for Pong's Overview Command Board:
// slot-machine rolling digits, halftone-dotted sparklines, sliding reticle segmented controls,
// stacked dither activity bars, 14-day repository pulse bars, and 5-block diff/risk meters.
import { useEffect, useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { triggerHaptic } from '../../lib/haptics';
import type { AnalyticsSeriesMeta } from '../../types/pong';

const DIGIT_REEL = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (abs >= 999_500) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs >= 10_000 ? Math.round(abs / 1_000) : (abs / 1_000).toFixed(1).replace(/\.0$/, ''))}K`;
  return `${sign}${Math.round(abs)}`;
}

export function formatRelativeAge(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

/**
 * Pure-CSS slot-machine rolling numbers. Renders zeros briefly, then rolls each numeric digit
 * smoothly into place with left-to-right stagger (snaps immediately under reduced motion).
 */
export function DitherDigits({
  value,
  delay = 80,
  className,
}: {
  readonly value: string | number;
  readonly delay?: number;
  readonly className?: string;
}) {
  const text = typeof value === 'number' ? value.toLocaleString('en-US') : value;
  const [landed, setLanded] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLanded(true);
      return;
    }
    const t = window.setTimeout(() => setLanded(true), delay);
    return () => window.clearTimeout(t);
  }, [delay]);

  const chars = Array.from(text);

  return (
    <span className={`dd-digits${className ? ` ${className}` : ''}`} aria-label={text}>
      <span className="sr-only">{text}</span>
      <span className="dd-digits-vis" aria-hidden="true">
        {chars.map((ch, idx) => {
          const isDigit = ch >= '0' && ch <= '9';
          if (!isDigit) {
            return (
              <span key={`s-${idx}-${ch}`} className="dd-static-char">
                {ch}
              </span>
            );
          }
          const digitVal = landed ? Number(ch) : 0;
          return (
            <span key={`d-${idx}`} className="dd-reel-win">
              <span
                className="dd-reel-strip"
                style={
                  {
                    '--digit': digitVal,
                    '--stagger': `${idx * 42}ms`,
                  } as CSSProperties
                }
              >
                {DIGIT_REEL.map((d) => (
                  <span key={d} className="dd-reel-cell">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

/** Sliding reticle-accented segmented control with arrow-key radiogroup navigation. */
export interface SegmentedOption<T extends string> {
  readonly id: T;
  readonly label: ReactNode;
}

export function DitherSegmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly className?: string;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );

  const select = (next: T) => {
    if (next === value) return;
    triggerHaptic('alignment');
    onChange(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const nextIdx = (index + step + options.length) % options.length;
    const next = options[nextIdx];
    if (!next) return;
    select(next.id);
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons[nextIdx]?.focus();
  };

  return (
    <div
      className={`dd-seg${className ? ` ${className}` : ''}`}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ '--n': options.length, '--idx': index } as CSSProperties}
    >
      <span className="dd-seg-thumb" aria-hidden="true">
        <span className="hl-reticle tl" />
        <span className="hl-reticle tr" />
        <span className="hl-reticle bl" />
        <span className="hl-reticle br" />
      </span>
      {options.map((opt) => {
        const checked = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={`dd-seg-btn${checked ? ' is-checked' : ''}`}
            onClick={() => select(opt.id)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Smooth quadratic spline sparkline with a 4px ordered Bayer dot-matrix dither area fill. */
export function DitherSparkline({
  data,
  tone = 'teal',
  width = 148,
  height = 36,
}: {
  readonly data: readonly number[];
  readonly tone?: 'teal' | 'good' | 'amber' | 'bad';
  readonly width?: number;
  readonly height?: number;
}) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const points = data.length >= 2 ? data : [0, ...data, 0];
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;

  const coords = points.map((v, i): [number, number] => {
    const x = (i / (points.length - 1)) * width;
    const norm = span === 0 ? 0.28 : (v - min) / span;
    const y = height - 4 - norm * (height - 10);
    return [x, y];
  });

  let line = `M ${coords[0]![0].toFixed(1)} ${coords[0]![1].toFixed(1)}`;
  for (let i = 1; i < coords.length - 1; i += 1) {
    const mx = (coords[i]![0] + coords[i + 1]![0]) / 2;
    const my = (coords[i]![1] + coords[i + 1]![1]) / 2;
    line += ` Q ${coords[i]![0].toFixed(1)} ${coords[i]![1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = coords[coords.length - 1]!;
  line += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
  const area = `${line} L ${width} ${height} L 0 ${height} Z`;
  const dotTopPct = Math.max(8, Math.min(92, (last[1] / height) * 100));

  return (
    <div className={`dd-spark-wrap tone-${tone}`} aria-hidden="true">
      <svg
        className="dd-spark"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        <defs>
          <pattern id={`dot-${rawId}`} width="4" height="4" patternUnits="userSpaceOnUse">
            <rect x="0" y="0" width="1.5" height="1.5" fill="currentColor" fillOpacity="0.68" />
            <rect x="2" y="2" width="1.5" height="1.5" fill="currentColor" fillOpacity="0.34" />
          </pattern>
          <linearGradient id={`fade-${rawId}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="white" stopOpacity="0.92" />
            <stop offset="100%" stopColor="white" stopOpacity="0.06" />
          </linearGradient>
          <mask id={`mask-${rawId}`}>
            <rect x="0" y="0" width={width} height={height} fill={`url(#fade-${rawId})`} />
          </mask>
        </defs>
        <path d={area} fill={`url(#dot-${rawId})`} mask={`url(#mask-${rawId})`} />
        <path
          className="dd-spark-line"
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className="dd-spark-end" style={{ top: `${dotTopPct.toFixed(1)}%` }} />
    </div>
  );
}

function niceCeil(n: number): number {
  if (n <= 4) return 4;
  const step = n <= 12 ? 4 : n <= 40 ? 10 : n <= 120 ? 20 : 50;
  return Math.ceil(n / step) * step;
}

/** Stacked dither-textured activity bar chart with hover tooltips. */
export function DitherActivityChart({
  labels,
  seriesMeta,
  series,
  unit = 'commits',
}: {
  readonly labels: readonly string[];
  readonly seriesMeta: readonly AnalyticsSeriesMeta[];
  readonly series: Readonly<Record<string, readonly number[]>>;
  readonly unit?: string;
}) {
  const totals = labels.map((_, i) =>
    seriesMeta.reduce((sum, m) => sum + (series[m.key]?.[i] ?? 0), 0),
  );
  const ceil = niceCeil(Math.max(0, ...totals));
  const summary = labels.map((l, i) => `${l} ${totals[i] ?? 0}`).join(', ');

  return (
    <figure className="dd-chart" role="img" aria-label={`Activity per period: ${summary}`}>
      <div className="dd-chart-grid" aria-hidden="true">
        {[1, 0.5, 0].map((f) => (
          <span key={f} className="dd-grid-line" data-value={Math.round(ceil * f)} />
        ))}
      </div>
      <ol
        className="dd-chart-cols"
        aria-hidden="true"
        style={{ '--cols': Math.max(1, labels.length) } as CSSProperties}
      >
        {labels.map((label, i) => {
          const total = totals[i] ?? 0;
          const pct = ceil > 0 ? Math.max(total > 0 ? 5 : 0, (total / ceil) * 100) : 0;
          return (
            <li key={`${label}-${i}`} className="dd-chart-col" style={{ '--col': i } as CSSProperties}>
              <div className="dd-bar-stage">
                <div
                  className="dd-bar-wrap"
                  data-tip={`${label} · ${total} ${unit}`}
                  style={{ height: `${pct}%` }}
                >
                  {total > 0 ? (
                    <div className="dd-bar">
                      {seriesMeta.map((m) => {
                        const v = series[m.key]?.[i] ?? 0;
                        if (!v) return null;
                        return (
                          <span
                            key={m.key}
                            className="dd-bar-seg"
                            style={{ flexGrow: v, '--seg-color': m.color } as CSSProperties}
                            title={`${m.label}: ${v}`}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="dd-bar-empty" />
                  )}
                </div>
              </div>
              <span className="dd-chart-label mono">{label}</span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

/** 14-day halftone mini-bar pulse strip for repository cards. */
export function DitherMiniBars({
  activity,
}: {
  readonly activity: readonly number[];
}) {
  const actualPeak = activity.length > 0 ? Math.max(0, ...activity) : 0;
  const scalePeak = Math.max(1, actualPeak);
  return (
    <div
      className="dd-mini-bars"
      role="img"
      aria-label={`Commits over the last ${activity.length} days, peak ${actualPeak} per day`}
    >
      {activity.map((v, i) => (
        <span
          key={i}
          className={v > 0 ? 'dd-mini-bar is-active' : 'dd-mini-bar'}
          style={{ '--h': v > 0 ? Math.max(0.18, v / scalePeak) : 0.08, '--bar': i } as CSSProperties}
          title={`${v} ${v === 1 ? 'commit' : 'commits'}`}
        />
      ))}
    </div>
  );
}

/** Five pixel blocks visualizing additions vs deletions or risk severity. */
export function DitherDiffBlocks({
  additions,
  deletions,
}: {
  readonly additions: number;
  readonly deletions: number;
}) {
  const total = additions + deletions;
  const greenBlocks = total > 0 ? Math.round((additions / total) * 5) : 0;
  return (
    <span className="dd-diffstat mono">
      <span className="diff-add">+{formatCompactCount(additions)}</span>
      <span className="diff-del">−{formatCompactCount(deletions)}</span>
      <span className="dd-diff-blocks" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <i
            key={i}
            className={total === 0 ? 'is-muted' : i < greenBlocks ? 'is-add' : 'is-del'}
          />
        ))}
      </span>
    </span>
  );
}
