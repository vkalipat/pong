// Real-time Tool Activity & Execution panel fed by live CLI tool calls, durations, and approvals.
import { useEffect, useRef, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { usePong } from '../../lib/pongController';

const CAPSULES = 16;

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

function formatDuration(ms: number | undefined): string {
  if (!ms || ms < 100) return '<0.1s';
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ToolActivityPanel() {
  const { vm } = usePong();
  const session = vm.activeSession;
  const activeRun = session ? vm.activeRuns[session.id] : undefined;
  const toolEvents = session?.toolEvents ?? [];
  const pendingForSession = session
    ? vm.state.approvals.filter((a) => a.sessionId === session.id && a.status === 'pending').length
    : 0;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!activeRun) {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.max(0, (Date.now() - activeRun.startedAt) / 1000));
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [activeRun]);

  const points = vm.throughput;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fitted = fitCanvas(canvas);
    if (!fitted) return;
    const { ctx, width, height } = fitted;

    const padX = 10;
    const padY = 10;
    const w = width - padX * 2;
    const h = height - padY * 2;
    const count = Math.max(2, points.length);
    const coords = points.map((p, i) => ({
      x: padX + (i / (count - 1)) * w,
      y: padY + h - Math.max(0.05, Math.min(1, p.value)) * h,
      marker: p.marker,
    }));

    // Subtle baseline grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY + h * 0.5);
    ctx.lineTo(width - padX, padY + h * 0.5);
    ctx.stroke();

    // Fill area
    const grad = ctx.createLinearGradient(0, padY, 0, height);
    grad.addColorStop(0, pendingForSession > 0 ? 'rgba(251, 191, 36, 0.24)' : 'rgba(45, 212, 191, 0.24)');
    grad.addColorStop(1, 'rgba(45, 212, 191, 0.01)');

    ctx.beginPath();
    ctx.moveTo(coords[0]!.x, height - padY);
    for (let i = 0; i < coords.length; i += 1) {
      const curr = coords[i]!;
      const prev = coords[i - 1];
      if (!prev) {
        ctx.lineTo(curr.x, curr.y);
      } else {
        const cx = (prev.x + curr.x) / 2;
        ctx.bezierCurveTo(cx, prev.y, cx, curr.y, curr.x, curr.y);
      }
    }
    ctx.lineTo(coords[coords.length - 1]!.x, height - padY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Crisp curve stroke
    ctx.beginPath();
    for (let i = 0; i < coords.length; i += 1) {
      const curr = coords[i]!;
      const prev = coords[i - 1];
      if (!prev) {
        ctx.moveTo(curr.x, curr.y);
      } else {
        const cx = (prev.x + curr.x) / 2;
        ctx.bezierCurveTo(cx, prev.y, cx, curr.y, curr.x, curr.y);
      }
    }
    ctx.strokeStyle = pendingForSession > 0 ? '#fbbf24' : '#e4f7f5';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Risk / hold vertical ticks
    for (const pt of coords) {
      if (!pt.marker) continue;
      ctx.strokeStyle = pt.marker === 'blocked' ? '#fb7185' : '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(pt.x, padY);
      ctx.lineTo(pt.x, height - padY);
      ctx.stroke();
    }
  }, [points, pendingForSession]);

  // Group recent real tool calls by tool name for clean capsule rows
  const recentTools = toolEvents.slice(-5).reverse();
  const totalDone = toolEvents.filter((t) => t.status === 'done').length;
  const totalErr = toolEvents.filter((t) => t.status === 'error').length;
  const isRunning = Boolean(activeRun);

  const title = pendingForSession > 0
    ? `${pendingForSession} ${pendingForSession === 1 ? 'action' : 'actions'} awaiting approval`
    : isRunning
      ? activeRun!.label
      : toolEvents.length > 0
        ? `${toolEvents.length} tool ${toolEvents.length === 1 ? 'call' : 'calls'} recorded`
        : 'Agent idle';

  return (
    <section className="tv-card" aria-label="Tool activity">
      <header className="tv-head">
        <div className="tv-icon" aria-hidden="true">
          {pendingForSession > 0 ? (
            <span className="tv-held-badge">!</span>
          ) : isRunning ? (
            <ThinkingOrb state="working" speed={1.25} dots={6} size={20} theme="dark" />
          ) : totalErr > 0 ? (
            <span className="tv-blocked-badge">!</span>
          ) : (
            <span className="tv-check-badge">✓</span>
          )}
        </div>
        <div className="tv-titles">
          <h3 className="tv-title">{title}</h3>
          <span className="tv-counts">
            <span className="tv-passed">{totalDone} ok</span>
            {totalErr > 0 && (
              <>
                {' · '}
                <span className="tv-failed is-red">{totalErr} error</span>
              </>
            )}
            {session?.branch ? ` · ${session.branch}` : ''}
          </span>
        </div>
        <div className="tv-stats">
          <span className="tv-elapsed">{isRunning ? `${elapsedSec.toFixed(1)}s` : session?.provider ?? 'local'}</span>
        </div>
      </header>

      <div className="tv-caption">
        <span>Tool activity</span>
        <span className="tv-mono">{pendingForSession > 0 ? 'paused' : isRunning ? 'live' : 'ready'}</span>
      </div>

      <div className="tv-graph">
        <canvas ref={canvasRef} aria-hidden="true" />
      </div>

      <div className="tv-caption tv-foot">
        <span>{recentTools.length > 0 ? 'Recent calls' : 'No tool calls yet'}</span>
        <span>{session?.cwd ? session.cwd.split('/').slice(-2).join('/') : ''}</span>
      </div>

      <div className="tv-list">
        {recentTools.map((ev) => {
          const filled = ev.status === 'running' ? Math.round(CAPSULES * 0.55) : CAPSULES;
          return (
            <div key={ev.id} className={`tv-row${ev.status === 'running' ? ' is-active' : ''}`} title={ev.summary}>
              <span className="tv-row-name">{ev.toolName}</span>
              <span className="tv-ticks" aria-hidden="true">
                {Array.from({ length: CAPSULES }, (_, i) => {
                  let cls = 'tv-tick';
                  if (i < filled) {
                    if (ev.status === 'error') cls += ' failed';
                    else if (ev.status === 'running' && i === filled - 1) cls += ' head';
                    else cls += ' done';
                  }
                  return <span key={i} className={cls} />;
                })}
              </span>
              <span className={`tv-row-status${ev.status === 'error' ? ' red' : ''}`}>
                {ev.status === 'running' ? 'live' : formatDuration(ev.durationMs)}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
