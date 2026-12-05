// Multi-agent dithered pixel-oscilloscope strip for the Overview command header.
// Renders every active agent as a live horizontal telemetry lane colored by its own landmark
// palette, with crimson/amber stems where PingOne Gate holds or human decisions wait.
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { AgentSession } from '../../types/cockpit';
import type { ActiveAgentRun } from '../../lib/runtimeEngine';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { sessionDisplayTitle } from '../../lib/agentAvatars';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

export interface FleetPulseCanvasProps {
  readonly sessions: readonly AgentSession[];
  readonly activeRuns: Readonly<Record<string, ActiveAgentRun>>;
  readonly pendingBySession: ReadonlyMap<string, number>;
  readonly onOpenAgent: (sessionId: string) => void;
}

export function FleetPulseCanvas({
  sessions,
  activeRuns,
  pendingBySession,
  onOpenAgent,
}: FleetPulseCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lanesRef = useRef<{ sessionId: string; x0: number; x1: number }[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hoveredRef = useRef<string | null>(null);
  hoveredRef.current = hoveredId;

  const visible = sessions.slice(0, 8);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = prefersReducedMotion();
    let raf = 0;

    const draw = (now: number) => {
      const fitted = fitCanvas(canvas);
      if (!fitted) return false;
      const { ctx, width, height } = fitted;

      // Subtle micro-dot background matrix
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
      for (let x = 6; x < width - 4; x += 6) {
        for (let y = 6; y < height - 4; y += 6) {
          ctx.fillRect(x, y, 1.2, 1.2);
        }
      }

      if (visible.length === 0) {
        lanesRef.current = [];
        return false;
      }

      const gap = 8;
      const padX = 10;
      const segW = Math.max(48, (width - padX * 2 - gap * (visible.length - 1)) / visible.length);
      const t = reduced ? 0 : now * 0.0022;
      const lanes: { sessionId: string; x0: number; x1: number }[] = [];

      visible.forEach((s, idx) => {
        const bg = getHalftoneByIndex(s.backgroundIndex);
        const x0 = padX + idx * (segW + gap);
        const x1 = x0 + segW;
        lanes.push({ sessionId: s.id, x0, x1 });

        const pending = pendingBySession.get(s.id) ?? 0;
        const running = Boolean(activeRuns[s.id]) || s.status === 'running';
        const held = s.status === 'waiting-step-up' || pending > 0;
        const focus = hoveredRef.current === s.id;
        const dimmed = hoveredRef.current !== null && !focus;

        // Subtle lane well tint
        ctx.save();
        ctx.globalAlpha = dimmed ? 0.26 : 1;
        ctx.fillStyle = focus ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.025)';
        ctx.strokeStyle = focus ? bg.horizonHex : 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(x0, 5, segW, height - 10, 6);
        ctx.fill();
        ctx.stroke();

        // Crisp micro lane label inside top-left of each lane well
        const laneTitle = sessionDisplayTitle(s, bg);
        ctx.fillStyle = focus ? '#ffffff' : 'rgba(255, 255, 255, 0.56)';
        ctx.font = '500 9.5px "Mona Sans", system-ui, sans-serif';
        ctx.textAlign = 'left';
        const maxChars = Math.max(6, Math.floor((segW - 26) / 5.8));
        const clipped = laneTitle.length > maxChars ? `${laneTitle.slice(0, maxChars - 1)}…` : laneTitle;
        ctx.fillText(clipped, x0 + 8, 16);

        // Pixel-dot waveform inside each agent lane
        const innerL = x0 + 8;
        const innerR = x1 - 8;
        const pitch = 4.5;
        const cols = Math.max(4, Math.floor((innerR - innerL) / pitch));
        const baseY = height - 9;
        const maxAmp = height - 26;
        const waveColor = held ? '#fbbf24' : running ? '#5eead4' : bg.horizonHex;

        for (let c = 0; c < cols; c += 1) {
          const frac = c / Math.max(1, cols - 1);
          const freq = running ? 5.2 : held ? 2.8 : 1.9;
          const speed = running ? 2.4 : held ? 1.1 : 0.65;
          const envelope = Math.sin(frac * Math.PI);
          const raw =
            0.22 +
            envelope *
              (running ? 0.68 : held ? 0.5 : 0.28) *
              (0.5 + 0.5 * Math.sin(frac * freq * Math.PI - t * speed + idx * 1.3));
          const rowsLit = Math.max(1, Math.round((raw * maxAmp) / 4));
          const cx = innerL + c * pitch;

          for (let r = 0; r < rowsLit; r += 1) {
            const cy = baseY - r * 3.8;
            const isTop = r === rowsLit - 1;
            ctx.fillStyle = isTop && (running || focus) ? '#ffffff' : waveColor;
            ctx.globalAlpha = (dimmed ? 0.22 : 1) * (isTop ? 0.95 : 0.48 + (r / Math.max(1, rowsLit)) * 0.32);
            if (isTop) {
              ctx.shadowColor = waveColor;
              ctx.shadowBlur = focus ? 7 : 4;
            } else {
              ctx.shadowBlur = 0;
            }
            ctx.fillRect(cx, cy, 2.2, 2.2);
          }
        }

        // Gate hold vertical stem marker when pending approvals exist
        if (pending > 0) {
          const sx = Math.round(x1 - 12) + 0.5;
          ctx.shadowColor = '#fb7185';
          ctx.shadowBlur = 6;
          ctx.strokeStyle = 'rgba(251, 113, 133, 0.9)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(sx, 9);
          ctx.lineTo(sx, baseY + 2);
          ctx.stroke();
          ctx.fillStyle = '#fb7185';
          ctx.fillRect(sx - 2, 8, 4, 4);
        }

        ctx.restore();
      });

      lanesRef.current = lanes;
      return !reduced;
    };

    const tick = (now: number) => {
      if (draw(now)) raf = requestAnimationFrame(tick);
      else raf = 0;
    };
    raf = requestAnimationFrame(tick);

    const ro = new ResizeObserver(() => {
      if (!raf) draw(performance.now());
    });
    ro.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [visible, activeRuns, pendingBySession]);

  const hitSession = (e: MouseEvent<HTMLCanvasElement>): string | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const hit = lanesRef.current.find((l) => x >= l.x0 && x <= l.x1);
    return hit?.sessionId ?? null;
  };

  const hoveredSession = hoveredId ? visible.find((s) => s.id === hoveredId) : undefined;
  const hoveredTitle = hoveredSession
    ? sessionDisplayTitle(hoveredSession, getHalftoneByIndex(hoveredSession.backgroundIndex))
    : null;

  return (
    <div className="fleet-pulse-well">
      <div className="fleet-pulse-head">
        <span className="fleet-pulse-label mono">
          {hoveredSession && hoveredTitle
            ? `${hoveredTitle} · ${hoveredSession.environment} · ${hoveredSession.model.replace('claude-', '')} · ${hoveredSession.thinkingEffort}`
            : `Live fleet telemetry · ${visible.length} active lanes`}
        </span>
        <span className="fleet-pulse-hint mono">
          {hoveredSession ? 'Click to open chat' : 'Click any lane to jump'}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="fleet-pulse-canvas"
        role="img"
        aria-label={`Live multi-agent telemetry strip across ${visible.length} agents`}
        onPointerMove={(e) => setHoveredId(hitSession(e))}
        onPointerLeave={() => setHoveredId(null)}
        onClick={(e) => {
          const id = hitSession(e);
          if (id) onOpenAgent(id);
        }}
      />
    </div>
  );
}
