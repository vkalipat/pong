// Adaptive PingOne Gate policy check throughput graph & capsule rows.
// Driven by real session state: model speed, reasoning effort depth, enabled tools,
// active agent runs, and pending/resolved Gate step-up flags.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { useCockpit } from '../../lib/cockpitController';
import {
  getEffortProfile,
  getLatestSessionStepUp,
  getModelProfile,
  isStepUpBlockedOrExpired,
  type LiveCheckTrack,
} from '../../lib/runtimeEngine';
import { maxPendingStepUpExpiry, useLiveClock } from '../views/AgentChatView';

const CURVE_SAMPLES = [
  0, 0, 0, 0, 0.02, 0.36, 0.44, 0.42, 0.34, 0.45, 0.5, 0.42, 0.52, 0.48, 0.78, 0.62,
  0.34, 0.28, 0.54, 0.36, 0.24, 0.44, 0.38, 0.48, 0.3, 0.12, 0.14, 0.32, 0.35, 0.38,
  0.34, 0.45, 0.32, 0.28, 0.2, 0.56, 0.36, 0.2, 0.3, 0.42, 0.34, 0.22, 0.38, 0.3,
  0.18, 0.08, 0.04, 0.02, 0.16, 0.22, 0.06, 0.03, 0.16, 0.14, 0.02,
];

const STEM_POSITIONS = [0.34, 0.42, 0.52];

type OutcomeMode = 'clean' | 'held' | 'repaired' | 'accepted-risk' | 'blocked';
type Phase = 'running' | 'held' | 'fixing' | 'rerunning' | 'passed' | 'accepted-risk' | 'blocked';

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
  readonly run1Progress: number;
  readonly run1WidthFrac: number;
  readonly repairStartFrac: number;
  readonly repairEndFrac: number;
  readonly rerunProgress: number;
  readonly rerunStemsShown: number;
  readonly redStemsShown: number;
}

interface TimelineConfig {
  readonly mode: OutcomeMode;
  readonly stemCount: number;
  readonly run1Ms: number;
  readonly fixMs: number;
  readonly rerunMs: number;
  readonly liveRunning: boolean;
}

function computeGraphFrame(ms: number, cfg: TimelineConfig): GraphFrame {
  const stemCount = Math.min(STEM_POSITIONS.length, cfg.stemCount);

  if (cfg.liveRunning) {
    const p = Math.min(0.92, (ms % Math.max(1200, cfg.run1Ms)) / Math.max(1200, cfg.run1Ms));
    const redStemsShown = stemCount > 0
      ? STEM_POSITIONS.slice(0, stemCount).filter((rx) => p >= rx).length
      : 0;
    return {
      phase: 'running',
      run1Progress: Math.max(0.08, p),
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown,
    };
  }

  if (cfg.mode === 'blocked') {
    return {
      phase: 'blocked',
      run1Progress: 1,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: Math.max(1, stemCount),
    };
  }

  if (ms < cfg.run1Ms) {
    const p = ms / Math.max(1, cfg.run1Ms);
    const redStemsShown = stemCount > 0
      ? STEM_POSITIONS.slice(0, stemCount).filter((rx) => p >= rx).length
      : 0;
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

  if (cfg.mode === 'held') {
    return {
      phase: 'held',
      run1Progress: 1,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: Math.max(1, stemCount),
    };
  }

  if (cfg.mode === 'accepted-risk') {
    return {
      phase: 'accepted-risk',
      run1Progress: 1,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: Math.max(1, stemCount),
    };
  }

  if (cfg.mode === 'clean') {
    return {
      phase: 'passed',
      run1Progress: 1,
      run1WidthFrac: 1,
      repairStartFrac: 1,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: 0,
    };
  }

  // Repaired mode: sweep -> repair lane -> green rerun stems -> passed
  const fixEnd = cfg.run1Ms + cfg.fixMs;
  const rerunEnd = fixEnd + cfg.rerunMs;
  const greenTarget = Math.max(1, stemCount);

  if (ms < fixEnd) {
    const k = easeOutCubic((ms - cfg.run1Ms) / 550);
    const run1W = 1 - k * 0.46;
    return {
      phase: 'fixing',
      run1Progress: 1,
      run1WidthFrac: run1W,
      repairStartFrac: run1W,
      repairEndFrac: 1,
      rerunProgress: 0,
      rerunStemsShown: 0,
      redStemsShown: greenTarget,
    };
  }

  if (ms < rerunEnd) {
    const p3 = (ms - fixEnd) / Math.max(1, cfg.rerunMs);
    const openK = easeOutCubic(Math.min(1, p3 / 0.28));
    const run1W = 0.54 - openK * 0.04;
    const repairEnd = 1 - openK * 0.14;
    const rerunStemsShown = Math.min(greenTarget, Math.ceil(p3 * greenTarget));
    return {
      phase: 'rerunning',
      run1Progress: 1,
      run1WidthFrac: run1W,
      repairStartFrac: run1W,
      repairEndFrac: repairEnd,
      rerunProgress: p3,
      rerunStemsShown,
      redStemsShown: greenTarget,
    };
  }

  return {
    phase: 'passed',
    run1Progress: 1,
    run1WidthFrac: 0.5,
    repairStartFrac: 0.5,
    repairEndFrac: 0.86,
    rerunProgress: 1,
    rerunStemsShown: greenTarget,
    redStemsShown: greenTarget,
  };
}

function drawChecksGraph(canvas: HTMLCanvasElement, gf: GraphFrame): void {
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, width, height } = fit;
  const base = height - 2;
  const top = 11;
  const run1Right = Math.max(24, width * gf.run1WidthFrac);
  const drawRight = run1Right * gf.run1Progress;

  const maxSample = Math.max(1, Math.floor((CURVE_SAMPLES.length - 1) * gf.run1Progress));
  const xy: [number, number][] = [];
  for (let i = 0; i <= maxSample; i += 1) {
    const t = i / (CURVE_SAMPLES.length - 1);
    const x = t * run1Right;
    const y = base - CURVE_SAMPLES[i]! * (base - top);
    xy.push([x, y]);
  }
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

  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.fillRect(0, base, gf.phase === 'running' ? drawRight : width, 1);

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

  for (let i = 0; i < gf.redStemsShown; i += 1) {
    const rx = STEM_POSITIONS[i] ?? 0.45;
    const x = Math.round(rx * run1Right) + 0.5;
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

  if (gf.rerunStemsShown > 0 && gf.repairEndFrac < 0.98) {
    const laneLeft = width * gf.repairEndFrac + 6;
    const laneRight = width - 4;
    const laneCenter = (laneLeft + laneRight) / 2;
    const spacing = Math.min(4.5, Math.max(2.5, (laneRight - laneLeft) / 6));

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

export function GateChecksPanel() {
  const { vm } = useCockpit();
  const activeSession = vm.activeSession;
  const activeSessionId = vm.state.activeSessionId;
  const tracks: readonly LiveCheckTrack[] = vm.telemetry.sessionChecks;
  const activeRun = vm.telemetry.activeRuns[activeSessionId];
  const modelProf = getModelProfile(activeSession?.model ?? vm.state.orgConfig.defaultModel);
  const effortProf = getEffortProfile(activeSession?.thinkingEffort ?? 'medium');

  const now = useLiveClock(maxPendingStepUpExpiry(vm.state.cards));
  const latestStepUp = useMemo(
    () => getLatestSessionStepUp(activeSession, vm.state.cards, now),
    [activeSession, vm.state.cards, now],
  );
  const isBlocked = latestStepUp ? isStepUpBlockedOrExpired(latestStepUp, now) : false;
  const totalFlags = tracks.reduce((sum, t) => sum + t.failIndices.length, 0);
  const totalRepaired = tracks.reduce((sum, t) => sum + t.repairedIndices.length, 0);
  const totalAcceptedRisk = tracks.reduce((sum, t) => sum + t.acceptedRiskIndices.length, 0);

  const mode: OutcomeMode = isBlocked
    ? 'blocked'
    : totalFlags > 0
      ? 'held'
      : totalAcceptedRisk > 0
        ? 'accepted-risk'
        : totalRepaired > 0
          ? 'repaired'
          : 'clean';

  const run1Ms = Math.round(Math.max(1100, Math.min(3800, (40 / modelProf.checkThroughputPeak) * 2400)));
  const fixMs = 1500;
  const rerunMs = 1200;
  const endMs =
    mode === 'repaired'
      ? run1Ms + fixMs + rerunMs + 120
      : run1Ms + 120;

  const cfg: TimelineConfig = useMemo(
    () => ({
      mode,
      stemCount:
        mode === 'repaired'
          ? totalRepaired
          : mode === 'accepted-risk'
            ? totalAcceptedRisk
            : totalFlags,
      run1Ms,
      fixMs,
      rerunMs,
      liveRunning: Boolean(activeRun),
    }),
    [mode, totalRepaired, totalAcceptedRisk, totalFlags, run1Ms, activeRun],
  );

  const configSignature = [
    activeSessionId,
    activeSession?.model ?? '',
    activeSession?.thinkingEffort ?? '',
    activeSession?.allowedTools.join(',') ?? '',
    activeSession?.enabledMcpServers.join(',') ?? '',
    mode,
    totalFlags,
    totalRepaired,
    totalAcceptedRisk,
    activeRun?.startedAt ?? 0,
  ].join('|');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [reduced, setReduced] = useState(prefersReducedMotion);
  const [replayCount, setReplayCount] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(() => (prefersReducedMotion() ? endMs : 0));
  const elapsedMsRef = useRef(elapsedMs);
  elapsedMsRef.current = elapsedMs;
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (reduced || (mode === 'blocked' && !activeRun)) {
      elapsedMsRef.current = endMs;
      setElapsedMs(endMs);
      if (canvasRef.current) {
        drawChecksGraph(canvasRef.current, computeGraphFrame(endMs, cfg));
      }
      return;
    }

    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const ms = now - start;
      elapsedMsRef.current = ms;
      setElapsedMs(ms);
      if (canvasRef.current) {
        drawChecksGraph(canvasRef.current, computeGraphFrame(ms, cfg));
      }
      if (cfg.liveRunning || ms < endMs) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduced, configSignature, replayCount, endMs, cfg, mode, activeRun]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const paint = () => drawChecksGraph(canvas, computeGraphFrame(elapsedMsRef.current, cfgRef.current));
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [reduced, configSignature]);

  const gf = computeGraphFrame(elapsedMs, cfg);
  const phase = gf.phase;
  const phase1P = gf.run1Progress;

  const totalChecks = tracks.reduce((sum, t) => sum + t.count, 0);
  const totalSec = Number(
    Math.max(1.2, tracks.reduce((sum, t) => sum + t.durationSec, 0) * 0.42).toFixed(1),
  );

  let passedChecks = 0;
  let failedChecks = 0;
  let completedChecks = 0;

  const rows = tracks.map((spec) => {
    const localP =
      phase !== 'running'
        ? 1
        : Math.max(0, Math.min(1, (phase1P - spec.startT) / Math.max(0.01, spec.endT - spec.startT)));
    const filledCount = Math.floor(localP * spec.count);
    const isRunningNow = phase === 'running' && localP > 0 && localP < 1;
    const activeFlags =
      spec.failIndices.length > 0
        ? spec.failIndices
        : spec.acceptedRiskIndices.length > 0
          ? spec.acceptedRiskIndices
          : spec.repairedIndices;
    const hasRowIssue = activeFlags.length > 0;

    let rowFails = 0;
    const ticks = Array.from({ length: spec.count }, (_, idx) => {
      const failPos = spec.failIndices.indexOf(idx);
      const repPos = spec.repairedIndices.indexOf(idx);
      const riskPos = spec.acceptedRiskIndices.indexOf(idx);
      const isPendingFail = failPos !== -1;
      const isRepairedFail = repPos !== -1;
      const isAcceptedRisk = riskPos !== -1;

      if (phase === 'running') {
        if (idx < filledCount) {
          completedChecks += 1;
          if (isPendingFail || isRepairedFail || isAcceptedRisk) {
            failedChecks += 1;
            rowFails += 1;
            return { state: 'failed' as const, hadFail: false };
          }
          passedChecks += 1;
          return { state: 'done' as const, hadFail: false };
        }
        if (idx === filledCount && isRunningNow) {
          return { state: 'head' as const, hadFail: false };
        }
        return { state: 'rest' as const, hadFail: false };
      }

      if (phase === 'held' || phase === 'accepted-risk' || phase === 'fixing' || phase === 'blocked') {
        completedChecks += 1;
        if (isPendingFail || isRepairedFail || isAcceptedRisk) {
          failedChecks += 1;
          rowFails += 1;
          return { state: 'failed' as const, hadFail: false };
        }
        passedChecks += 1;
        return { state: 'done' as const, hadFail: false };
      }

      completedChecks += 1;
      if (isPendingFail || isAcceptedRisk) {
        failedChecks += 1;
        rowFails += 1;
        return { state: 'failed' as const, hadFail: false };
      }
      if (isRepairedFail) {
        const fixedNow = phase === 'passed' || repPos < gf.rerunStemsShown;
        if (fixedNow) {
          passedChecks += 1;
          return { state: 'done' as const, hadFail: true };
        }
        failedChecks += 1;
        rowFails += 1;
        return { state: 'failed' as const, hadFail: false };
      }
      passedChecks += 1;
      return { state: 'done' as const, hadFail: false };
    });

    const elapsedRow = localP > 0 ? spec.durationSec * localP : 0;
    const statusText =
      rowFails > 0
        ? `${rowFails} flagged`
        : localP > 0
          ? `${elapsedRow.toFixed(1)}s`
          : '';
    const dimmed = (phase === 'fixing' || phase === 'rerunning') && !hasRowIssue;
    const activeRow = isRunningNow || ((phase === 'fixing' || phase === 'rerunning') && hasRowIssue);

    return { spec, ticks, rowFails, statusText, dimmed, activeRow };
  });

  const displayElapsed =
    phase === 'running'
      ? (phase1P * totalSec).toFixed(1)
      : phase === 'rerunning'
        ? (totalSec + gf.rerunProgress * 0.7).toFixed(1)
        : mode === 'repaired' && phase === 'passed'
          ? (totalSec + 0.7).toFixed(1)
          : totalSec.toFixed(1);

  const currentCurveIdx = Math.min(CURVE_SAMPLES.length - 1, Math.floor(phase1P * (CURVE_SAMPLES.length - 1)));
  const liveRate = Math.round((CURVE_SAMPLES[currentCurveIdx] ?? 0) * modelProf.checkThroughputPeak);
  const rateLabel =
    phase === 'running'
      ? `${liveRate}/s`
      : phase === 'rerunning'
        ? `${Math.max(4, gf.rerunStemsShown * Math.round(modelProf.checkThroughputPeak / 8))}/s`
        : phase === 'blocked'
          ? 'halted'
          : phase === 'held'
            ? 'awaiting gate'
            : phase === 'accepted-risk'
              ? 'risk accepted'
              : `peak ${modelProf.checkThroughputPeak}/s`;

  const headingTitle = activeRun
    ? `Running · ${activeRun.toolName ?? 'Gate'}`
    : phase === 'blocked'
      ? 'Blocked by Gate'
      : phase === 'held'
        ? `${failedChecks} ${failedChecks === 1 ? 'check' : 'checks'} held at Gate`
        : phase === 'accepted-risk'
          ? 'Approved · risk accepted'
          : phase === 'running'
            ? 'Running gate checks'
            : phase === 'fixing'
              ? 'Applying scoped plan'
              : phase === 'rerunning'
                ? `Verifying ${Math.max(1, failedChecks)} ${failedChecks === 1 ? 'check' : 'checks'}`
                : 'All checks passed';

  const repairReading = phase === 'fixing' && elapsedMs < run1Ms + 650;
  const showRepairOverlay = gf.repairEndFrac - gf.repairStartFrac > 0.14;

  return (
    <section className="tv-card" aria-label="PingOne Gate checks">
      <header className="tv-head">
        <button
          type="button"
          className={phase === 'passed' ? 'tv-icon is-clear' : 'tv-icon'}
          title="Replay policy check run"
          aria-label="Replay policy check run"
          onClick={() => setReplayCount((k) => k + 1)}
        >
          {phase === 'blocked' ? (
            <span className="tv-blocked-badge" aria-hidden="true">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </span>
          ) : phase === 'held' || phase === 'accepted-risk' ? (
            <span className="tv-held-badge" aria-hidden="true">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="7" x2="12" y2="13" />
                <circle cx="12" cy="17" r="1" fill="currentColor" />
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
            <ThinkingOrb
              state={activeRun ? activeRun.phase : phase === 'rerunning' ? 'solving' : 'working'}
              speed={modelProf.orbSpeed}
              dots={effortProf.orbDotDensity}
              size={20}
              theme="dark"
            />
          )}
        </button>

        <div className="tv-titles">
          <h3 className="tv-title">{headingTitle}</h3>
          <span className="tv-counts">
            <span className="tv-passed">{passedChecks} passed</span> ·{' '}
            <span className={failedChecks > 0 ? 'tv-failed is-red' : 'tv-failed'}>
              {failedChecks} flagged
            </span>
          </span>
        </div>

        <div className="tv-stats">
          <span className="tv-elapsed">{displayElapsed}s</span>
        </div>
      </header>

      <div className="tv-caption">
        <span>Policy checks per second</span>
        <span className="tv-mono">{rateLabel}</span>
      </div>

      <div className="tv-graph" role="img" aria-label="Live gate policy checks throughput graph">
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
              <span>{phase === 'passed' ? 'Verified signon.tf' : 'Updating signon.tf'}</span>
            </div>
            <div className="tv-repair-diff">
              {repairReading ? (
                <span className="tv-repair-muted">inspecting rules…</span>
              ) : (
                <>
                  <span className="tv-repair-file">signon.tf</span>
                  <span className="tv-diff-add">+4</span>
                  <span className="tv-diff-del">-3</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="tv-caption tv-foot">
        <span>
          {phase === 'running'
            ? `${completedChecks}/${totalChecks} checks · ${displayElapsed}s`
            : `${totalChecks} checks · ${totalSec.toFixed(1)}s`}
        </span>
        {(phase === 'rerunning' || (mode === 'repaired' && phase === 'passed')) && (
          <span>Verified · {(gf.rerunProgress * 0.7).toFixed(1)}s</span>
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
