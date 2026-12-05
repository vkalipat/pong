// Cryptographic CIBA Plan-Hash Seal & live pixel-dot TTL optical strip for StepUpApprovalCard.
// Renders a deterministic 8x8 pixel-dot matrix from the real planSha256 (morphing live when changes
// are excluded), a smooth pixel-dot expiry bar, a verification laser sweep when danger flags clear,
// and pixel-ember bursts on approval or denial.
import { useEffect, useRef, useState } from 'react';
import { computePlanSha256 } from '../../lib/gateEngine';
import type { PlannedChange, StepUpCard } from '../../types/cockpit';

interface Ember {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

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

function hashMatrixBit(hex: string, idx: number, salt: number): number {
  const ch = hex.charCodeAt(idx % Math.max(1, hex.length)) || 48;
  const mixed = ((ch * 31 + idx * 17 + salt * 53) & 0xff) / 255;
  return mixed;
}

export interface CibaSealStripProps {
  readonly card: StepUpCard;
  readonly activeChanges: readonly PlannedChange[];
  readonly remainingMs: number;
  readonly keptCount: number;
  readonly totalCount: number;
  readonly activeDangerCount: number;
  readonly excludedMask: string;
}

export function CibaSealStrip({
  card,
  activeChanges,
  remainingMs,
  keptCount,
  totalCount,
  activeDangerCount,
  excludedMask,
}: CibaSealStripProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const embersRef = useRef<Ember[]>([]);
  const sweepStartRef = useRef<number | null>(null);
  const [liveHash, setLiveHash] = useState(card.planSha256);
  const prevRef = useRef<{ status: StepUpCard['status']; danger: number; mask: string }>({
    status: card.status,
    danger: activeDangerCount,
    mask: excludedMask,
  });

  // Recompute real SHA-256 digest via Web Crypto whenever the operator scopes the change list
  useEffect(() => {
    if (!excludedMask) {
      setLiveHash(card.planSha256);
      return;
    }
    let alive = true;
    void computePlanSha256(activeChanges, card.environment).then((digest) => {
      if (alive) setLiveHash(digest);
    });
    return () => {
      alive = false;
    };
  }, [card.planSha256, card.environment, activeChanges, excludedMask]);

  const totalWindowMs = Math.max(1000, Date.parse(card.expiresAt) - Date.parse(card.createdAt) || 300_000);
  const ttlFrac = Math.max(0, Math.min(1, remainingMs / totalWindowMs));
  const pending = card.status === 'pending' && remainingMs > 0;
  const approved = card.status === 'approved' || card.status === 'applied';
  const expired = (card.status === 'pending' && remainingMs <= 0) || card.status === 'expired';
  const denied = card.status === 'denied';

  // Trigger laser sweep or ember burst on real state transitions
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { status: card.status, danger: activeDangerCount, mask: excludedMask };
    if (prefersReducedMotion()) return;

    const canvas = canvasRef.current;
    const width = canvas?.getBoundingClientRect().width ?? 420;
    const height = canvas?.getBoundingClientRect().height ?? 56;

    if (prev.mask !== excludedMask) {
      sweepStartRef.current = performance.now();
    }

    if (prev.status !== card.status && (card.status === 'applied' || card.status === 'approved' || card.status === 'denied')) {
      sweepStartRef.current = performance.now();
      const burstColor = card.status === 'denied' ? '#fb7185' : '#2dd4bf';
      const next: Ember[] = [];
      for (let i = 0; i < 42; i += 1) {
        next.push({
          x: 16 + Math.random() * (width - 32),
          y: height * (0.35 + Math.random() * 0.45),
          vx: (Math.random() - 0.5) * 1.1,
          vy: -(0.35 + Math.random() * 1.25),
          life: 0.72 + Math.random() * 0.28,
          color: i % 5 === 0 ? '#ffffff' : burstColor,
        });
      }
      embersRef.current = next;
    }
  }, [card.status, activeDangerCount, excludedMask]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = prefersReducedMotion();
    let raf = 0;

    const primaryColor = denied || expired
      ? '#fb7185'
      : approved
        ? '#4ade80'
        : activeDangerCount > 0
          ? '#fb7185'
          : ttlFrac < 0.22
            ? '#fbbf24'
            : '#2dd4bf';
    const secondaryColor = denied || expired
      ? '#f43f5e'
      : approved
        ? '#2dd4bf'
        : activeDangerCount > 0
          ? '#fbbf24'
          : '#5eead4';

    const draw = (now: number) => {
      const fitted = fitCanvas(canvas);
      if (!fitted) return false;
      const { ctx, width, height } = fitted;

      // Subtle micro-dot matrix backdrop
      ctx.fillStyle = 'rgba(255, 255, 255, 0.065)';
      for (let x = 6; x < width - 4; x += 6) {
        for (let y = 6; y < height - 4; y += 6) {
          ctx.fillRect(x, y, 1.2, 1.2);
        }
      }

      // Left 8x8 cryptographic SHA-256 pixel matrix (symmetric identicon derived from live SHA-256)
      const matX = 12;
      const matY = Math.round((height - 34) / 2);
      const pitch = 4.3;
      const dot = 2.6;
      const phase = reduced ? 0 : now * 0.0028;

      ctx.save();
      for (let r = 0; r < 8; r += 1) {
        for (let c = 0; c < 8; c += 1) {
          const mirrorC = c < 4 ? c : 7 - c;
          const v = hashMatrixBit(liveHash, r * 4 + mirrorC, 0);
          const on = v > 0.36;
          if (!on) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
            ctx.fillRect(matX + c * pitch, matY + r * pitch, 1.8, 1.8);
            continue;
          }
          const wave = reduced ? 0.85 : 0.62 + 0.38 * Math.sin(phase + r * 0.55 + c * 0.35);
          const isHot = v > 0.82;
          ctx.fillStyle = isHot ? '#ffffff' : r % 2 === 0 ? primaryColor : secondaryColor;
          ctx.globalAlpha = pending ? wave : approved ? 0.92 : 0.48;
          ctx.shadowColor = primaryColor;
          ctx.shadowBlur = isHot ? 6 : 3;
          ctx.fillRect(matX + c * pitch, matY + r * pitch, dot, dot);
        }
      }
      ctx.restore();

      // Center pixel-dot TTL decay bar (spans from x=58 to right edge - 14)
      const barX = 58;
      const barW = Math.max(40, width - barX - 14);
      const barY = height - 18;
      const barPitch = 4.5;
      const cols = Math.floor(barW / barPitch);
      const fillFrac = approved ? 1 : denied || expired ? 0 : ttlFrac;
      const filledCols = Math.round(cols * fillFrac);

      for (let i = 0; i < cols; i += 1) {
        const x = barX + i * barPitch;
        const lit = i < filledCols;
        const isHead = pending && i === Math.max(0, filledCols - 1);
        for (let row = 0; row < 2; row += 1) {
          const y = barY + row * 4.5;
          if (!lit) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
            ctx.fillRect(x, y, 2, 2);
          } else {
            ctx.save();
            ctx.fillStyle = isHead ? '#ffffff' : i / Math.max(1, cols) > 0.82 ? secondaryColor : primaryColor;
            ctx.shadowColor = primaryColor;
            ctx.shadowBlur = isHead ? 8 : 4;
            ctx.globalAlpha = isHead ? 1 : row === 0 ? 0.95 : 0.72;
            ctx.fillRect(x, y, 2.5, 2.5);
            ctx.restore();
          }
        }
      }

      // Laser verification sweep on scope change or resolution
      const sweepStart = sweepStartRef.current;
      let sweeping = false;
      if (sweepStart !== null && !reduced) {
        const t = (now - sweepStart) / 680;
        if (t >= 1) {
          sweepStartRef.current = null;
        } else {
          sweeping = true;
          const sx = t * width;
          const grad = ctx.createLinearGradient(sx - 34, 0, sx + 4, 0);
          grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          grad.addColorStop(0.85, `${primaryColor}55`);
          grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx - 34, 0, 38, height);
          ctx.save();
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = primaryColor;
          ctx.shadowBlur = 10;
          ctx.fillRect(sx - 1, 0, 2, height);
          ctx.restore();
        }
      }

      // Embers
      const embers = embersRef.current.filter((e) => e.life > 0.04);
      embersRef.current = embers;
      if (embers.length > 0) {
        ctx.save();
        for (const e of embers) {
          e.x += e.vx;
          e.y += e.vy;
          e.vy -= 0.015;
          e.life *= 0.955;
          ctx.globalAlpha = e.life;
          ctx.fillStyle = e.color;
          ctx.shadowColor = e.color;
          ctx.shadowBlur = 6;
          ctx.fillRect(e.x, e.y, 2.4, 2.4);
        }
        ctx.restore();
      }

      return (!reduced && pending) || sweeping || embers.length > 0;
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
  }, [liveHash, pending, approved, denied, expired, activeDangerCount, ttlFrac, excludedMask]);

  const badgeTone = denied || expired
    ? 'err'
    : approved
      ? 'ok'
      : activeDangerCount > 0
        ? 'err'
        : 'teal';
  const badgeText = approved
    ? 'SEALED'
    : denied
      ? 'DENIED'
      : expired
        ? 'EXPIRED'
        : activeDangerCount > 0
          ? `${activeDangerCount} FLAG`
          : keptCount < totalCount
            ? 'SCOPED'
            : 'READY';

  return (
    <div className="ciba-seal" aria-label={`Cryptographic plan hash ${liveHash.slice(0, 12)}, status ${badgeText}`}>
      <canvas ref={canvasRef} className="ciba-seal-canvas" aria-hidden="true" />
      <span className="hl-reticle tl" aria-hidden="true" />
      <span className="hl-reticle tr" aria-hidden="true" />
      <span className="hl-reticle bl" aria-hidden="true" />
      <span className="hl-reticle br" aria-hidden="true" />
      <div className="ciba-seal-hud">
        <div className="ciba-seal-meta">
          <span className="ciba-seal-hash mono">SHA-256 · {liveHash.slice(0, 12)}</span>
          <span className="ciba-seal-scope mono">
            {keptCount}/{totalCount} {totalCount === 1 ? 'change' : 'changes'}
            {excludedMask ? ' · re-hashed' : ''}
          </span>
        </div>
        <span className={`ciba-seal-badge mono ${badgeTone}`}>{badgeText}</span>
      </div>
    </div>
  );
}
