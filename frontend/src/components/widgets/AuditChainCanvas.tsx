// Interactive SHA-256 hash-chain pixel topology visualizer for the PingOne Gate Audit Trail.
// Renders every entry as a deterministic pixel-bit block linked by animated hash bridges;
// ripples crimson fracture pixels from the first invalid entry on tamper detection, sweeps an
// emerald laser pulse on restore, and supports full keyboard navigation.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { GateDecision, TrailEntry, TrailVerificationResult } from '../../types/cockpit';

const GREEN_DECISIONS: ReadonlySet<GateDecision> = new Set(['allowed-read', 'step-up-approved']);
const AMBER_DECISIONS: ReadonlySet<GateDecision> = new Set(['ask-card', 'step-up-held']);

const getReducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

function nodeColor(decision: GateDecision, broken: boolean): string {
  if (broken) return '#fb7185';
  if (GREEN_DECISIONS.has(decision)) return '#4ade80';
  if (AMBER_DECISIONS.has(decision)) return '#fbbf24';
  return '#fb7185';
}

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

export interface AuditChainCanvasProps {
  readonly trail: readonly TrailEntry[];
  readonly verification: TrailVerificationResult;
  readonly checking?: boolean;
  readonly selectedSeq: number | null;
  readonly onSelectSeq: (seq: number) => void;
}

export function AuditChainCanvas({
  trail,
  verification,
  checking = false,
  selectedSeq,
  onSelectSeq,
}: AuditChainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<{ seq: number; x: number; y: number; r: number }[]>([]);
  const sweepRef = useRef<{ start: number; color: string } | null>(null);
  const prevValidRef = useRef<boolean>(verification.valid);
  const [reduced, setReduced] = useState(getReducedMotion);
  const [hoveredSeq, setHoveredSeq] = useState<number | null>(null);
  const redrawRef = useRef<() => void>(() => {});

  const visible = useMemo(() => trail.slice(-14), [trail]);
  const sliceOffset = trail.length - visible.length;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!checking && prevValidRef.current !== verification.valid && !reduced) {
      sweepRef.current = {
        start: performance.now(),
        color: verification.valid ? '#4ade80' : '#fb7185',
      };
    }
    if (!checking) prevValidRef.current = verification.valid;
  }, [verification.valid, checking, reduced]);

  const liveRef = useRef({
    visible,
    sliceOffset,
    verification,
    checking,
    hoveredSeq,
    selectedSeq,
    reduced,
  });
  liveRef.current = { visible, sliceOffset, verification, checking, hoveredSeq, selectedSeq, reduced };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;

    const draw = (now: number) => {
      const fitted = fitCanvas(canvas);
      if (!fitted) return false;
      const { ctx, width, height } = fitted;
      const st = liveRef.current;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
      for (let x = 8; x < width - 6; x += 6) {
        for (let y = 8; y < height - 6; y += 6) {
          ctx.fillRect(x, y, 1.2, 1.2);
        }
      }

      if (st.visible.length === 0) {
        nodesRef.current = [];
        return false;
      }

      const padX = 28;
      const cy = Math.round(height * 0.56);
      const count = st.visible.length;
      const stepX = count > 1 ? (width - padX * 2) / (count - 1) : 0;
      const firstBrokenTrailIdx = st.checking || st.verification.valid ? Infinity : st.verification.checkedCount;

      const pts = st.visible.map((entry, idx) => ({
        entry,
        x: count > 1 ? padX + idx * stepX : width / 2,
        y: cy,
        broken: st.sliceOffset + idx >= firstBrokenTrailIdx,
      }));
      nodesRef.current = pts.map((p) => ({ seq: p.entry.seq, x: p.x, y: p.y, r: 16 }));

      const pulseT = st.reduced ? 0.5 : (now * 0.00055) % 1;

      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const bridgeBroken = a.broken || b.broken;
        const startX = a.x + 13;
        const endX = b.x - 13;
        const span = endX - startX;
        if (span <= 2) continue;

        const dots = Math.max(3, Math.floor(span / 4.5));
        for (let d = 0; d < dots; d += 1) {
          const frac = dots > 1 ? d / (dots - 1) : 0.5;
          const dx = startX + frac * span;
          if (bridgeBroken) {
            const jitter = st.reduced ? (d % 2 === 0 ? -2 : 2) : Math.sin(now * 0.015 + i * 3 + d) * 3.5;
            if (d === Math.floor(dots / 2)) continue;
            ctx.fillStyle = '#fb7185';
            ctx.globalAlpha = 0.72;
            ctx.fillRect(dx - 1, cy + jitter - 1, 2.2, 2.2);
          } else {
            const packetPos = (pulseT * pts.length - i + pts.length) % pts.length;
            const nearPacket = Math.abs(frac - packetPos) < 0.22;
            ctx.fillStyle = nearPacket ? '#ffffff' : st.checking ? '#fbbf24' : '#2dd4bf';
            ctx.globalAlpha = nearPacket ? 0.96 : 0.36;
            if (nearPacket) {
              ctx.shadowColor = st.checking ? '#fbbf24' : '#5eead4';
              ctx.shadowBlur = 7;
            } else {
              ctx.shadowBlur = 0;
            }
            ctx.fillRect(dx - 1, cy - 1, nearPacket ? 2.6 : 2, nearPacket ? 2.6 : 2);
          }
        }
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
      }

      for (const p of pts) {
        const col = nodeColor(p.entry.decision, p.broken);
        const isFocus = st.hoveredSeq === p.entry.seq || st.selectedSeq === p.entry.seq;
        const size = isFocus ? 22 : 18;
        const half = size / 2;

        ctx.save();
        ctx.fillStyle = '#090d13';
        ctx.strokeStyle = col;
        ctx.lineWidth = isFocus ? 2 : 1.4;
        ctx.shadowColor = col;
        ctx.shadowBlur = isFocus ? 14 : p.broken ? 10 : 6;
        ctx.beginPath();
        ctx.roundRect(p.x - half, p.y - half, size, size, 4);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        const cellPitch = isFocus ? 4.4 : 3.6;
        const offset = -cellPitch;
        for (let r = 0; r < 3; r += 1) {
          for (let c = 0; c < 3; c += 1) {
            const bit = (p.entry.entryHash.charCodeAt((r * 3 + c) % p.entry.entryHash.length) ?? 0) % 2 === 1;
            if (!bit) continue;
            ctx.fillStyle = p.broken ? '#fecdd3' : isFocus ? '#ffffff' : col;
            ctx.globalAlpha = isFocus ? 0.96 : 0.78;
            ctx.fillRect(p.x + offset + c * cellPitch - 1.1, p.y + offset + r * cellPitch - 1.1, 2.2, 2.2);
          }
        }
        ctx.globalAlpha = 1;

        ctx.fillStyle = isFocus ? '#ffffff' : p.broken ? '#fda4af' : 'rgba(255, 255, 255, 0.56)';
        ctx.font = '500 10px "Mona Sans", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`#${p.entry.seq}`, p.x, p.y + half + 13);
      }

      const sweep = sweepRef.current;
      let sweeping = false;
      if (sweep && !st.reduced) {
        const t = (now - sweep.start) / 820;
        if (t >= 1) {
          sweepRef.current = null;
        } else {
          sweeping = true;
          const sx = t * width;
          const grad = ctx.createLinearGradient(sx - 44, 0, sx + 4, 0);
          grad.addColorStop(0, 'rgba(255,255,255,0)');
          grad.addColorStop(0.85, `${sweep.color}55`);
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx - 44, 0, 48, height);
          ctx.save();
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = sweep.color;
          ctx.shadowBlur = 12;
          ctx.fillRect(sx - 1, 0, 2, height);
          ctx.restore();
        }
      }

      const hidden = typeof document !== 'undefined' && document.hidden;
      return !hidden && (!st.reduced || sweeping);
    };

    const tick = (now: number) => {
      if (draw(now)) raf = requestAnimationFrame(tick);
      else raf = 0;
    };
    const ensureLoop = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    redrawRef.current = ensureLoop;
    ensureLoop();

    const ro = new ResizeObserver(ensureLoop);
    ro.observe(canvas);
    const onVis = () => {
      if (!document.hidden) ensureLoop();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [visible, verification.valid, verification.checkedCount, checking, reduced]);

  // Redraw immediately when hover or keyboard selection changes under reduced motion
  useEffect(() => {
    redrawRef.current();
  }, [hoveredSeq, selectedSeq]);

  const hitSeq = (e: MouseEvent<HTMLCanvasElement>): number | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (const n of nodesRef.current) {
      if (Math.hypot(x - n.x, y - n.y) <= n.r) return n.seq;
    }
    return null;
  };

  const onCanvasKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (visible.length === 0) return;
    const currentSeq = selectedSeq ?? hoveredSeq ?? visible[visible.length - 1]!.seq;
    const idx = Math.max(0, visible.findIndex((item) => item.seq === currentSeq));
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSelectSeq(visible[Math.min(visible.length - 1, idx + 1)]!.seq);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSelectSeq(visible[Math.max(0, idx - 1)]!.seq);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSelectSeq(visible[0]!.seq);
    } else if (e.key === 'End') {
      e.preventDefault();
      onSelectSeq(visible[visible.length - 1]!.seq);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectSeq(visible[idx]!.seq);
    }
  };

  const inspectEntry = visible.find((e) => e.seq === (hoveredSeq ?? selectedSeq)) ?? visible[visible.length - 1];
  const ariaStatus = checking
    ? 'checking chain'
    : verification.valid
      ? 'chain intact'
      : `broken at entry ${verification.brokenAtSeq ?? '?'}`;

  return (
    <div className={`audit-chain-well${!checking && !verification.valid ? ' is-broken' : ''}`}>
      <span className="hl-reticle tl" aria-hidden="true" />
      <span className="hl-reticle tr" aria-hidden="true" />
      <span className="hl-reticle bl" aria-hidden="true" />
      <span className="hl-reticle br" aria-hidden="true" />
      <div className="audit-chain-top">
        <span className="audit-chain-label mono">
          {checking
            ? 'Verifying SHA-256 hash chain…'
            : inspectEntry
              ? `#${inspectEntry.seq} · ${inspectEntry.tool} · ${inspectEntry.entryHash.slice(0, 14)}…`
              : 'SHA-256 hash chain'}
        </span>
        <span className="audit-chain-hint mono">
          {trail.length > visible.length ? `latest ${visible.length}/${trail.length}` : `${trail.length} linked`}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="audit-chain-canvas"
        tabIndex={0}
        role="group"
        aria-label={`Interactive SHA-256 audit chain showing ${visible.length} linked entries, ${ariaStatus}. Use Left and Right arrows to inspect blocks.`}
        onKeyDown={onCanvasKeyDown}
        onPointerMove={(e) => setHoveredSeq(hitSeq(e))}
        onPointerLeave={() => setHoveredSeq(null)}
        onClick={(e) => {
          const hit = hitSeq(e);
          if (hit !== null) onSelectSeq(hit);
        }}
      />
    </div>
  );
}
