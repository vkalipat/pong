// Panel 1 (Juice): subagent & tool-call progress. Throughput sparkline with gate hold/blocked stems,
// a repair-banner pill, and 16-cell segmented worker bars.
import { useEffect, useRef, useState } from 'react';
import { useCockpit, type CallTrack, type ThroughputPoint } from '../../lib/cockpitController';

const SEGMENTS = 16;
const BAR_STEP = 5; // Juice: 2.5px bars on a 5px step
const MARKER_COLORS = { blocked: '#f43f5e', hold: '#f59e0b' } as const;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function fitCanvas(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  return { ctx, width: rect.width, height: rect.height };
}

/** Linear interpolation of the throughput series at fraction `t` (0 = oldest, 1 = newest). */
function sampleAt(points: readonly ThroughputPoint[], t: number): number {
  if (points.length === 0) return 0;
  const pos = t * (points.length - 1);
  const i = Math.floor(pos);
  const a = points[i]?.value ?? 0;
  const b = points[Math.min(i + 1, points.length - 1)]?.value ?? a;
  return a + (b - a) * (pos - i);
}

function drawSparkline(canvas: HTMLCanvasElement, points: readonly ThroughputPoint[], pulse: number, hasBanner: boolean): void {
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, width, height } = fit;
  const cols = Math.floor(width / BAR_STEP);
  if (cols < 2) return;
  const usable = Math.max(16, height - (hasBanner ? 24 : 10));
  const barHeight = (v: number) => Math.max(3, 3 + v * (usable - 3));

  // Bars: Juice palette (amber every 5th, yellow every 3rd, idle base), brightening toward the newest sample.
  const tops: [number, number][] = [];
  for (let i = 0; i < cols; i += 1) {
    const t = i / (cols - 1);
    const h = barHeight(sampleAt(points, t));
    const y = height - h - 4;
    ctx.fillStyle = i % 5 === 0 ? '#f59e0b' : i % 3 === 0 ? '#eab308' : '#647481';
    ctx.globalAlpha = 0.35 + t * 0.65;
    ctx.fillRect(i * BAR_STEP + 2, y, 2.5, h);
    tops.push([i * BAR_STEP + 3.25, y]);
  }

  // Polyline over the bar tops.
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  tops.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y - 1.5) : ctx.lineTo(x, y - 1.5)));
  ctx.stroke();

  // Gate stems: crisp vertical line with a glowing tip wherever a point carries a marker.
  const n = points.length;
  points.forEach((p, i) => {
    if (!p.marker) return;
    const t = n > 1 ? i / (n - 1) : 1;
    const x = Math.round(t * (cols - 1)) * BAR_STEP + 3.25; // centre of the nearest bar
    const tipY = height - barHeight(p.value) - 8;
    const color = MARKER_COLORS[p.marker];
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = color;
    ctx.fillRect(x - 0.75, tipY, 1.5, height - tipY - 2);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 8 + pulse * 6;
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(x, tipY, 2.5 + pulse * 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
  ctx.globalAlpha = 1;
}

function TrackRow({ track, index, filled }: { track: CallTrack; index: number; filled: boolean }) {
  const reduced = prefersReducedMotion();
  const count = Math.round((Math.max(0, Math.min(100, track.pct)) / 100) * SEGMENTS);
  const status = track.statusLabel ?? (track.tone === 'green' ? 'Done' : track.tone === 'amber' ? 'Running' : 'Blocked');
  const tip = `${track.durationSec.toFixed(1)}s · ${status} · ${Math.round(track.pct)}%`;
  return (
    <div className="worker-row widget-tip-host" tabIndex={0} aria-label={`${track.label}: ${tip}`}>
      <span className="worker-name">{track.label}</span>
      <div className="seg-bar" aria-hidden="true">
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <div
            key={i}
            className={filled && i < count ? `seg-cell ${track.tone}` : 'seg-cell'}
            style={reduced ? undefined : { transitionDelay: `${index * 90 + i * 28}ms` }}
          />
        ))}
      </div>
      <span className="widget-tip" role="tooltip">
        {tip}
      </span>
    </div>
  );
}

export function CallsProgressRail() {
  const { vm } = useCockpit();
  const { elapsedSec, activeCount, throughput, tracks, repairBanner } = vm.telemetry;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [filled, setFilled] = useState(prefersReducedMotion);

  // First paint shows empty cells, then they fill with Juice's 28ms stagger.
  useEffect(() => {
    if (filled) return;
    const id = window.setTimeout(() => setFilled(true), 250);
    return () => window.clearTimeout(id);
  }, [filled]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const hasMarkers = throughput.some((p) => p.marker);
    const animate = hasMarkers && !prefersReducedMotion();
    let raf = 0;
    const hasBanner = Boolean(repairBanner);
    const frame = (now: number) => {
      drawSparkline(canvas, throughput, animate ? 0.5 + 0.5 * Math.sin(now / 320) : 0, hasBanner);
      if (animate) raf = requestAnimationFrame(frame);
    };
    frame(0);
    const ro = new ResizeObserver(() => {
      if (!animate) frame(0);
    });
    ro.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [throughput, repairBanner]);

  const bannerTone = repairBanner && /hijack|blocked|denied/i.test(repairBanner) ? 'red' : 'amber';

  return (
    <section className="panel" aria-label="Subagent and tool calls">
      <div className="panel-top">
        <div className="panel-title-wrap">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
          </svg>
          <span>Subagent &amp; Tool Calls</span>
        </div>
        <span className="mono-val">{elapsedSec.toFixed(1)}s</span>
      </div>

      <div className="panel-sub-row">
        <span>Throughput / sec</span>
        <span className="mono-val" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
          {activeCount} active
        </span>
      </div>

      <div className="sparkline-box widget-anchor" role="img" aria-label="Live tool-call throughput sparkline">
        <canvas id="sparklineCanvas" ref={canvasRef} />
        {repairBanner ? (
          <span className={`widget-banner-pill ${bannerTone}`} title={repairBanner}>
            <span className="banner-dot" aria-hidden="true" />
            {repairBanner}
          </span>
        ) : null}
      </div>

      <div className="worker-list">
        {tracks.map((track, i) => (
          <TrackRow key={track.id} track={track} index={i} filled={filled} />
        ))}
      </div>
    </section>
  );
}
