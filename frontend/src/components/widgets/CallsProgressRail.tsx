// Exact recreation of Inspora `tests-visualised` full 4-phase animation:
// Phase 1 (Running): live white throughput curve drawing left-to-right with halftone dot fill,
//   glowing red vertical failure stems + square caps, and 6 uneven capsule rows filling live.
// Phase 2 (Fixing): Run 1 compresses to the left while the dotted repair zone slides open on the right
//   with pencil icon, "reading the failures..." -> "policies/signon.tf +6 -2", and passing rows dim.
// Phase 3 (Rerunning): Rerun lane opens on the far right; each red tick flips emerald leaving a red
//   underline failure-history mark while glowing green vertical stems spike in the rerun lane.
// Phase 4 (Passed): emerald checkmark icon, all 6 rows brighten to green, click icon to replay.
import { useEffect, useRef, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { useCockpit } from '../../lib/cockpitController';

interface TrackSpec {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly startT: number; // 0..1 of Phase 1
  readonly endT: number;
  readonly durationSec: number;
  readonly failIndices: readonly number[];
}

const TRACK_SPECS: readonly TrackSpec[] = [
  { id: 'signon', name: 'signon-policy.tf', count: 16, startT: 0.24, endT: 0.66, durationSec: 2.8, failIndices: [1, 6, 10] },
  { id: 'tenant', name: 'tenant-spec.tf', count: 24, startT: 0.04, endT: 0.56, durationSec: 4.9, failIndices: [] },
  { id: 'ciba', name: 'pingone-ciba.ts', count: 17, startT: 0.14, endT: 0.50, durationSec: 2.5, failIndices: [] },
  { id: 'oidc', name: 'oidc-client.tf', count: 20, startT: 0.06, endT: 0.54, durationSec: 3.5, failIndices: [] },
  { id: 'slack', name: 'slack-router.ts', count: 13, startT: 0.44, endT: 0.84, durationSec: 2.0, failIndices: [] },
  { id: 'audit', name: 'audit-trail.ts', count: 15, startT: 0.50, endT: 0.98, durationSec: 6.1, failIndices: [] },
];

const TOTAL_CALLS = TRACK_SPECS.reduce((sum, t) => sum + t.count, 0);

// Deterministic throughput curve matching the organic jagged peaks in inspora-tests-visualised.mp4
const CURVE_SAMPLES = [
  0, 0, 0, 0, 0.02, 0.36, 0.44, 0.42, 0.34, 0.45, 0.5, 0.42, 0.52, 0.48, 0.78, 0.62,
  0.34, 0.28, 0.54, 0.36, 0.24, 0.44, 0.38, 0.48, 0.3, 0.12, 0.14, 0.32, 0.35, 0.38,
  0.34, 0.45, 0.32, 0.28, 0.2, 0.56, 0.36, 0.2, 0.3, 0.42, 0.34, 0.22, 0.38, 0.3,
  0.18, 0.08, 0.04, 0.02, 0.16, 0.22, 0.06, 0.03, 0.16, 0.14, 0.02,
];

// Normalized X positions in Run 1 where the 3 red stems fire (aligned with signon-policy fail ticks)
const RED_STEM_X = [0.35, 0.41, 0.50];

// Cycle timing in milliseconds
const PHASE1_END = 6200; // Running calls (0..6.2s)
const PHASE2_END = 9000; // Fixing failures (6.2..9.0s)
const PHASE3_END = 10900; // Rerunning 3 calls (9.0..10.9s)
const CYCLE_HOLD = 17500; // Hold "All calls passed" before looping cleanly

type Phase = 'running' | 'fixing' | 'rerunning' | 'passed' | 'blocked';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const easeOutCubic = (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;

function fitCanvas(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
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

interface GraphFrame {
  readonly phase: Phase;
  readonly run1Progress: number; // 0..1 how far curve has drawn in Phase 1
  readonly run1WidthFrac: number; // 1.0 -> 0.56 during fix/rerun
  readonly repairStartFrac: number;
  readonly repairEndFrac: number;
  readonly rerunProgress: number; // 0..1 during Phase 3
  readonly rerunStemsShown: number; // 0..3
  readonly redStemsShown: number; // 0..3
}

function computeGraphFrame(ms: number, blocked: boolean): GraphFrame {
  if (blocked) {
    return {
      phase: 'blocked',
      run1Progress: 1,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: 3,
    };
  }
  if (ms < PHASE1_END) {
    const p = ms / PHASE1_END;
    const redStemsShown = RED_STEM_X.filter((rx) => p >= rx).length;
    return {
      phase: 'running',
      run1Progress: p,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown,
    };
  }
  if (ms < PHASE2_END) {
    const k = easeOutCubic((ms - PHASE1_END) / 650);
    const run1W = 1 - k * 0.46; // compresses smoothly to 54%
    return {
      phase: 'fixing',
      run1Progress: 1,
      run1WidthFrac: run1W,
      repairStartFrac: run1W,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: 3,
    };
  }
  if (ms < PHASE3_END) {
    const p3 = (ms - PHASE2_END) / (PHASE3_END - PHASE2_END);
    const openK = easeOutCubic(Math.min(1, p3 / 0.25));
    const run1W = 0.54 - openK * 0.04; // 50%
    const repairEnd = 1 - openK * 0.14; // 86%
    const rerunStemsShown = p3 >= 0.85 ? 3 : p3 >= 0.55 ? 2 : p3 >= 0.28 ? 1 : 0;
    return {
      phase: 'rerunning',
      run1Progress: 1,
      run1WidthFrac: run1W,
      repairStartFrac: run1W,
      repairEndFrac: repairEnd,
      rerunProgress: p3,
      rerunStemsShown,
      redStemsShown: 3,
    };
  }
  return {
    phase: 'passed',
    run1Progress: 1,
    run1WidthFrac: 0.50,
    repairStartFrac: 0.50,
    repairEndFrac: 0.86,
    rerunProgress: 1,
    rerunStemsShown: 3,
    redStemsShown: 3,
  };
}

function drawCallsGraph(canvas: HTMLCanvasElement, gf: GraphFrame): void {
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, width, height } = fit;
  const base = height - 2;
  const top = 11;
  const run1Right = Math.max(24, width * gf.run1WidthFrac);
  const drawRight = run1Right * gf.run1Progress;

  // Build visible curve points for Run 1
  const maxSample = Math.max(1, Math.floor((CURVE_SAMPLES.length - 1) * gf.run1Progress));
  const xy: [number, number][] = [];
  for (let i = 0; i <= maxSample; i += 1) {
    const t = i / (CURVE_SAMPLES.length - 1);
    const x = t * run1Right;
    const y = base - CURVE_SAMPLES[i]! * (base - top);
    xy.push([x, y]);
  }
  // Interpolate exact leading head point for buttery 60fps progression
  if (gf.run1Progress < 1 && maxSample < CURVE_SAMPLES.length - 1) {
    const exact = gf.run1Progress * (CURVE_SAMPLES.length - 1);
    const frac = exact - maxSample;
    const v = CURVE_SAMPLES[maxSample]! + (CURVE_SAMPLES[maxSample + 1]! - CURVE_SAMPLES[maxSample]!) * frac;
    xy.push([drawRight, base - v * (base - top)]);
  }

  const tracePath = () => {
    if (xy.length === 0) return;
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

  // Halftone dot area fill + vertical glow gradient clipped under Run 1 curve
  if (xy.length > 1) {
    ctx.save();
    ctx.beginPath();
    tracePath();
    ctx.lineTo(xy[xy.length - 1]![0], base);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, top, 0, base);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.01)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    for (let y = top; y < base; y += 3) {
      for (let x = (Math.floor(y / 3) % 2) * 1.5; x < drawRight; x += 3) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
    ctx.restore();

    // Glowing white curve stroke
    ctx.save();
    ctx.beginPath();
    tracePath();
    ctx.strokeStyle = '#fafafa';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
    ctx.shadowBlur = 5;
    ctx.stroke();
    ctx.restore();
  }

  // Baseline running across completed span
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.fillRect(0, base, gf.phase === 'running' ? drawRight : width, 1);

  // Bright live white head dot during Phase 1
  if (gf.phase === 'running' && xy.length > 0) {
    const [hx, hy] = xy[xy.length - 1]!;
    ctx.save();
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 8;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(hx, hy, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Glowing red vertical failure stems with crisp 3px square caps (exactly matching frame-05..13)
  for (let i = 0; i < gf.redStemsShown; i += 1) {
    const x = Math.round(RED_STEM_X[i]! * run1Right) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.92)';
    ctx.lineWidth = 1;
    ctx.shadowColor = 'rgba(239, 68, 68, 0.8)';
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.moveTo(x, 7);
    ctx.lineTo(x, base);
    ctx.stroke();
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(x - 1.75, 5.5, 3.5, 3.5);
    ctx.restore();
  }

  // Phase 3 & 4: Rerun lane on far right with glowing emerald vertical stems + tiny white spike
  if (gf.rerunStemsShown > 0 && gf.repairEndFrac < 0.98) {
    const laneLeft = width * gf.repairEndFrac + 6;
    const laneRight = width - 4;
    const laneCenter = (laneLeft + laneRight) / 2;
    const spacing = Math.min(4.5, Math.max(2.5, (laneRight - laneLeft) / 6));

    // Tiny white rerun throughput spike at bottom of lane
    const spikeH = 14 + gf.rerunStemsShown * 4;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(laneLeft, base);
    ctx.quadraticCurveTo(laneCenter - 6, base, laneCenter, base - spikeH);
    ctx.quadraticCurveTo(laneCenter + 6, base, laneRight, base);
    ctx.strokeStyle = '#fafafa';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
    ctx.shadowBlur = 4;
    ctx.stroke();
    ctx.restore();

    // Glowing emerald vertical stems with bright green top cap
    for (let i = 0; i < gf.rerunStemsShown; i += 1) {
      const offset = (i - (gf.rerunStemsShown - 1) / 2) * spacing;
      const x = Math.round(laneCenter + offset) + 0.5;
      ctx.save();
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 1;
      ctx.shadowColor = 'rgba(34, 197, 94, 0.85)';
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.moveTo(x, 7);
      ctx.lineTo(x, base);
      ctx.stroke();
      ctx.fillStyle = '#4ade80';
      ctx.fillRect(x - 1.75, 5.5, 3.5, 3);
      ctx.restore();
    }
  }
}

export function CallsProgressRail() {
  const { vm } = useCockpit();
  const activeSessionId = vm.state.activeSessionId;
  const repairBanner = vm.telemetry.repairBanner;
  const isBlocked =
    vm.telemetry.tracks.some((t) => t.statusLabel === 'Denied' || t.statusLabel === 'Refused') ||
    vm.state.cards.some((c) => c.kind === 'step-up' && (c.status === 'denied' || c.status === 'expired'));

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [reduced, setReduced] = useState(prefersReducedMotion);
  const [cycleKey, setCycleKey] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(() => (prefersReducedMotion() ? PHASE3_END + 200 : 0));
  const elapsedMsRef = useRef(elapsedMs);
  elapsedMsRef.current = elapsedMs;
  const blockedRef = useRef(isBlocked);
  blockedRef.current = isBlocked;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Restart the cycle cleanly when switching agents or when a Gate trigger fires
  useEffect(() => {
    setCycleKey((k) => k + 1);
  }, [activeSessionId, repairBanner]);

  useEffect(() => {
    if (isBlocked || reduced) {
      const staticMs = isBlocked ? PHASE1_END : PHASE3_END + 200;
      elapsedMsRef.current = staticMs;
      setElapsedMs(staticMs);
      if (canvasRef.current) {
        drawCallsGraph(canvasRef.current, computeGraphFrame(staticMs, isBlocked));
      }
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const ms = (now - start) % CYCLE_HOLD;
      elapsedMsRef.current = ms;
      setElapsedMs(ms);
      if (canvasRef.current) {
        drawCallsGraph(canvasRef.current, computeGraphFrame(ms, false));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduced, cycleKey, isBlocked]);

  // Repaint on container resize without tearing down the observer every frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const paint = () => drawCallsGraph(canvas, computeGraphFrame(elapsedMsRef.current, blockedRef.current));
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [reduced, isBlocked]);

  const gf = computeGraphFrame(elapsedMs, isBlocked);
  const phase = gf.phase;
  const phase1P = gf.run1Progress;

  // Derive exact per-row tick states and live counts matching every frame of the video
  let passedCalls = 0;
  let failedCalls = 0;
  let completedCalls = 0;

  const rows = TRACK_SPECS.map((spec) => {
    const localP =
      phase !== 'running'
        ? 1
        : Math.max(0, Math.min(1, (phase1P - spec.startT) / Math.max(0.01, spec.endT - spec.startT)));
    const filledCount = Math.floor(localP * spec.count);
    const isRunningNow = phase === 'running' && localP > 0 && localP < 1;
    const hasFailedRow = spec.failIndices.length > 0;

    let rowFails = 0;
    const ticks = Array.from({ length: spec.count }, (_, idx) => {
      const failPos = spec.failIndices.indexOf(idx);
      const isOrigFail = failPos !== -1;

      if (phase === 'running') {
        if (idx < filledCount) {
          completedCalls += 1;
          if (isOrigFail) {
            failedCalls += 1;
            rowFails += 1;
            return { state: 'failed' as const, hadFail: false };
          }
          passedCalls += 1;
          return { state: 'done' as const, hadFail: false };
        }
        if (idx === filledCount && isRunningNow) {
          return { state: 'head' as const, hadFail: false };
        }
        return { state: 'rest' as const, hadFail: false };
      }

      if (phase === 'fixing' || phase === 'blocked') {
        completedCalls += 1;
        if (isOrigFail) {
          failedCalls += 1;
          rowFails += 1;
          return { state: 'failed' as const, hadFail: false };
        }
        passedCalls += 1;
        return { state: 'done' as const, hadFail: false };
      }

      // Rerunning or Passed
      completedCalls += 1;
      if (isOrigFail) {
        const fixedNow = phase === 'passed' || failPos < gf.rerunStemsShown;
        if (fixedNow) {
          passedCalls += 1;
          return { state: 'done' as const, hadFail: true };
        }
        failedCalls += 1;
        rowFails += 1;
        return { state: 'failed' as const, hadFail: false };
      }
      passedCalls += 1;
      return { state: 'done' as const, hadFail: false };
    });

    const elapsedRow = localP > 0 ? spec.durationSec * localP : 0;
    const statusText =
      rowFails > 0
        ? `${rowFails} failed`
        : localP > 0
          ? `${elapsedRow.toFixed(1)}s`
          : '';
    const dimmed = (phase === 'fixing' || phase === 'rerunning') && !hasFailedRow;
    const activeRow = isRunningNow || ((phase === 'fixing' || phase === 'rerunning') && hasFailedRow);

    return { spec, ticks, rowFails, statusText, dimmed, activeRow };
  });

  const displayElapsed =
    phase === 'running'
      ? (phase1P * 12.4).toFixed(1)
      : phase === 'fixing' || phase === 'blocked'
        ? '12.4'
        : phase === 'rerunning'
          ? (12.4 + gf.rerunProgress * 0.9).toFixed(1)
          : '13.3';

  const currentCurveIdx = Math.min(CURVE_SAMPLES.length - 1, Math.floor(phase1P * (CURVE_SAMPLES.length - 1)));
  const liveRate = Math.round((CURVE_SAMPLES[currentCurveIdx] ?? 0) * 40);
  const rateLabel =
    phase === 'running'
      ? `${liveRate}/s`
      : phase === 'rerunning'
        ? `${gf.rerunStemsShown * 4}/s`
        : phase === 'blocked'
          ? 'halted'
          : 'peak 40/s';

  const headingTitle =
    phase === 'blocked'
      ? 'Blocked by Gate'
      : phase === 'running'
        ? 'Running calls'
        : phase === 'fixing'
          ? 'Fixing 3 failing calls'
          : phase === 'rerunning'
            ? `Rerunning ${Math.max(1, failedCalls)} ${failedCalls === 1 ? 'call' : 'calls'}`
            : 'All calls passed';

  const repairReading = phase === 'fixing' && elapsedMs < PHASE1_END + 1350;
  const showRepairOverlay = gf.repairEndFrac - gf.repairStartFrac > 0.14;

  return (
    <section className="tv-card" aria-label="Calls">
      <header className="tv-head">
        <button
          type="button"
          className={phase === 'passed' ? 'tv-icon is-clear' : 'tv-icon'}
          title="Replay call run"
          aria-label="Replay call run"
          onClick={() => setCycleKey((k) => k + 1)}
        >
          {phase === 'blocked' ? (
            <span className="tv-blocked-badge" aria-hidden="true">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </span>
          ) : phase === 'passed' ? (
            <span className="tv-check-badge" aria-hidden="true">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </span>
          ) : phase === 'fixing' ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
          ) : (
            <ThinkingOrb state={phase === 'rerunning' ? 'solving' : 'working'} size={20} theme="dark" />
          )}
        </button>

        <div className="tv-titles">
          <h3 className="tv-title">{headingTitle}</h3>
          <span className="tv-counts">
            <span className="tv-passed">{passedCalls} passed</span> ·{' '}
            <span className={failedCalls > 0 ? 'tv-failed is-red' : 'tv-failed'}>
              {failedCalls} failed
            </span>
          </span>
        </div>

        <div className="tv-stats">
          <span className="tv-elapsed">{displayElapsed}s</span>
        </div>
      </header>

      <div className="tv-caption">
        <span>Calls finished per second</span>
        <span className="tv-mono">{rateLabel}</span>
      </div>

      <div className="tv-graph" role="img" aria-label="Live calls throughput graph with failure repair and rerun lanes">
        <canvas ref={canvasRef} />
        {showRepairOverlay && (
          <div
            className="tv-repair-zone"
            style={{
              left: `${gf.repairStartFrac * 100}%`,
              width: `${(gf.repairEndFrac - gf.repairStartFrac) * 100}%`,
            }}
          >
            <div className="tv-repair-head">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
              </svg>
              <span>{phase === 'passed' ? 'Fixed signon.tf' : 'Fixing signon.tf'}</span>
            </div>
            <div className="tv-repair-diff">
              {repairReading ? (
                <span className="tv-repair-muted">reading the failures…</span>
              ) : (
                <>
                  <span className="tv-repair-file">signon.tf</span>
                  <span className="tv-diff-add">+6</span>
                  <span className="tv-diff-del">-2</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="tv-caption tv-foot">
        <span>
          {phase === 'running'
            ? `${completedCalls} calls · ${displayElapsed}s`
            : `Run 1 · ${TOTAL_CALLS} calls · 12.4s`}
        </span>
        {(phase === 'rerunning' || phase === 'passed') && (
          <span>Rerun · {(gf.rerunProgress * 0.9).toFixed(1)}s</span>
        )}
      </div>

      <div className="tv-list">
        {rows.map(({ spec, ticks, rowFails, statusText, dimmed, activeRow }) => (
          <div
            key={spec.id}
            className={`tv-row${dimmed ? ' is-dim' : ''}${activeRow ? ' is-active' : ''}`}
            tabIndex={0}
            aria-label={`${spec.name}: ${statusText || 'queued'}`}
          >
            <span className="tv-row-name">{spec.name}</span>
            <span className="tv-ticks" aria-hidden="true">
              {ticks.map((t, i) => (
                <span key={i} className={`tv-tick ${t.state}${t.hadFail ? ' had-fail' : ''}`} />
              ))}
            </span>
            <span className={`tv-row-status${rowFails > 0 ? ' red' : ''}`}>{statusText}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
