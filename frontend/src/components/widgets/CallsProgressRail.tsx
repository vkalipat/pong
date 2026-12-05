// Inspora `tests-visualised`: header with status icon and pass/hold counts, a white area line graph of
// calls finished per second with red/amber stems at gate holds, an inner repair card, and one row of
// thin capsule ticks per call track.
import { useEffect, useRef, useState } from 'react';
import { useCockpit, type CallTrack, type ThroughputPoint } from '../../lib/cockpitController';

const STEM_COLORS = { blocked: '#ef4444', hold: '#f59e0b' } as const;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Stable 17..22 tick count per track (what fits a 416px inspector), so rows have the uneven lengths of the reference. */
function tickCount(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return 17 + (h % 6);
}

type TickState = 'done' | 'head' | 'blocked' | 'rest';

function isBlockedTrack(track: CallTrack): boolean {
  return track.tone === 'red' && (track.pct >= 100 || /denied|blocked/i.test(track.statusLabel ?? ''));
}

function trackTicks(track: CallTrack): TickState[] {
  const n = tickCount(track.id);
  const clampedPct = Math.max(0, Math.min(100, track.pct));
  const done = Math.min(n, Math.round((clampedPct / 100) * n));
  if (isBlockedTrack(track)) {
    const blockedCount = Math.max(1, done);
    return Array.from({ length: n }, (_, i) => (i < blockedCount ? 'blocked' : 'rest'));
  }
  const stopIdx = Math.min(n - 1, done);
  return Array.from({ length: n }, (_, i) => {
    if (track.tone === 'red') {
      if (i < stopIdx) return 'done';
      if (i === stopIdx) return 'blocked';
      return 'rest';
    }
    if (track.tone === 'amber') {
      if (i < stopIdx) return 'done';
      if (i === stopIdx) return 'head';
      return 'rest';
    }
    return i < done ? 'done' : 'rest';
  });
}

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

function drawGraph(canvas: HTMLCanvasElement, points: readonly ThroughputPoint[], pulse: number, plotRight: number): void {
  const fit = fitCanvas(canvas);
  if (!fit || points.length < 2) return;
  const { ctx, width, height } = fit;
  const base = height - 1.5;
  const top = 12;
  const right = Math.max(40, width * plotRight);
  const xy = points.map((p, i): [number, number] => [
    (i / (points.length - 1)) * (right - 6) + 2,
    base - Math.max(0, Math.min(1, p.value)) * (base - top),
  ]);

  // Smooth path through the samples (midpoint quadratic curves).
  const trace = () => {
    ctx.moveTo(0, base);
    ctx.lineTo(xy[0]![0], xy[0]![1]);
    for (let i = 1; i < xy.length - 1; i += 1) {
      const [x, y] = xy[i]!;
      const [nx, ny] = xy[i + 1]!;
      ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    const last = xy[xy.length - 1]!;
    ctx.lineTo(last[0], last[1]);
  };

  // Area: soft white gradient plus the reference's halftone dot fill, clipped under the line.
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.lineTo(xy[xy.length - 1]![0], base);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, top, 0, base);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  for (let y = top; y < base; y += 3) {
    for (let x = (y / 3) % 2 === 0 ? 0 : 1.5; x < right; x += 3) ctx.fillRect(x, y, 1, 1);
  }
  ctx.restore();

  // Baseline and the line itself.
  ctx.fillStyle = 'rgba(228, 228, 231, 0.55)';
  ctx.fillRect(0, base, right, 1);
  ctx.beginPath();
  trace();
  ctx.strokeStyle = '#e4e4e7';
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(255, 255, 255, 0.35)';
  ctx.shadowBlur = 4;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Live head dot.
  const [hx, hy] = xy[xy.length - 1]!;
  ctx.fillStyle = '#fafafa';
  ctx.beginPath();
  ctx.arc(hx, hy, 2.25, 0, Math.PI * 2);
  ctx.fill();

  // Gate stems: razor 1px line from the baseline to a glowing dot near the top.
  points.forEach((p, i) => {
    if (!p.marker) return;
    const color = STEM_COLORS[p.marker];
    const x = Math.round(xy[i]![0]) + 0.5;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x - 0.5, 7, 1, base - 7);
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 6 + pulse * 6;
    ctx.beginPath();
    ctx.arc(x, 7, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
}

function TrackRow({ track }: { track: CallTrack }) {
  const ticks = trackTicks(track);
  const done = track.tone === 'green';
  const status = track.tone === 'green' ? `${track.durationSec.toFixed(1)}s` : (track.statusLabel ?? (track.tone === 'red' ? 'Blocked' : 'Running'));
  return (
    <div className={done ? 'tv-row is-done' : 'tv-row'} tabIndex={0} aria-label={`${track.label}: ${status}, ${Math.round(track.pct)}%`}>
      <span className="tv-row-name">{track.label}</span>
      <span className="tv-ticks" aria-hidden="true">
        {ticks.map((t, i) => (
          <span key={i} className={`tv-tick ${t}`} />
        ))}
      </span>
      <span className={`tv-row-status ${track.tone}`}>{status}</span>
    </div>
  );
}

export function CallsProgressRail() {
  const { vm } = useCockpit();
  const { elapsedSec, throughput, tracks, repairBanner } = vm.telemetry;
  const session = vm.activeSession;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const animate = throughput.some((p) => p.marker) && !reducedMotion;
    const plotRight = repairBanner ? 0.55 : 1;
    let raf = 0;
    const frame = (now: number) => {
      drawGraph(canvas, throughput, animate ? 0.5 + 0.5 * Math.sin(now / 320) : 0, plotRight);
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
  }, [throughput, repairBanner, reducedMotion]);

  const passed = tracks.filter((t) => t.tone === 'green').length;
  const blockedCount = tracks.filter(isBlockedTrack).length;
  const heldCount = tracks.filter((t) => t.tone === 'red' && !isBlockedTrack(t)).length;
  const blocked = Boolean((repairBanner && /hijack|blocked|denied/i.test(repairBanner)) || (blockedCount > 0 && heldCount === 0));
  const allClear = !repairBanner && tracks.length > 0 && tracks.every((t) => t.tone === 'green');
  const peakPct = Math.round(Math.max(0, ...throughput.map((p) => p.value)) * 100);
  const title = repairBanner
    ? blocked
      ? 'Blocked at PingOne Gate'
      : 'Holding at PingOne Gate'
    : blockedCount > 0
      ? 'Denied at PingOne Gate'
      : allClear
        ? 'All tracks verified'
        : 'Running crew tracks';
  const crew = session?.crewName ?? session?.name ?? 'Crew';
  const env = session?.environment;

  const bannerParts = repairBanner?.split(' · ') ?? [];
  const bannerCode = bannerParts.length > 1 ? bannerParts[bannerParts.length - 1] : undefined;
  const bannerTitle = bannerParts.length > 1 ? bannerParts.slice(0, -1).join(' · ') : repairBanner;

  return (
    <section className="tv-card" aria-label="Subagent and tool calls">
      <header className="tv-head">
        <span className={allClear ? 'tv-icon is-clear' : 'tv-icon'} aria-hidden="true">
          {allClear ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <span className="tv-dots">
              <i />
              <i />
              <i />
            </span>
          )}
        </span>
        <div className="tv-titles">
          <span className="tv-title">{title}</span>
          <span className="tv-sub">
            {crew}
            {env ? ` · ${env}` : ''} · <span className="tv-mono">{tracks.length} tracks</span>
          </span>
        </div>
        <div className="tv-stats">
          <span className="tv-elapsed">{elapsedSec.toFixed(1)}s</span>
          <span className="tv-counts">
            <span className="tv-passed">{passed} passed</span>
            {blockedCount > 0 ? (
              <>
                {' '}· <span className="tv-failed is-red">{blockedCount} blocked</span>
              </>
            ) : null}
            {heldCount > 0 ? (
              <>
                {' '}· <span className="tv-failed is-amber">{heldCount} held</span>
              </>
            ) : null}
            {blockedCount === 0 && heldCount === 0 ? (
              <>
                {' '}· <span className="tv-failed">0 held</span>
              </>
            ) : null}
          </span>
        </div>
      </header>

      <div className="tv-caption">
        <span>Activity throughput</span>
        <span className="tv-mono">peak {peakPct}%</span>
      </div>

      <div className="tv-graph" role="img" aria-label="Normalized activity throughput with gate hold markers">
        <canvas ref={canvasRef} />
        {repairBanner ? (
          <>
            <span className="tv-graph-shade" aria-hidden="true" />
            <span className={blocked ? 'tv-repair is-red' : 'tv-repair'} title={repairBanner}>
              <span className="tv-repair-title">
                <span className="tv-repair-dot" aria-hidden="true" />
                {bannerTitle}
              </span>
              <span className="tv-repair-sub">
                {bannerCode ? `${bannerCode} · ` : ''}
                {blocked ? 'denied' : 'step-up'}
              </span>
            </span>
          </>
        ) : null}
      </div>

      <div className="tv-caption tv-foot">
        <span>
          {tracks.length} tracks · {elapsedSec.toFixed(1)}s
        </span>
        <span>Local gate sim</span>
      </div>

      <div className="tv-list">
        {tracks.map((track) => (
          <TrackRow key={track.id} track={track} />
        ))}
      </div>
    </section>
  );
}
