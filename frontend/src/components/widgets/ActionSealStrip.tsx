// Cryptographic SHA-256 action fingerprint & risk optical strip for local Tool Approval cards.
import { useEffect, useRef, useState } from 'react';
import type { ApprovalCard } from '../../types/pong';

const getReducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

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

function hashMatrixBit(hex: string, idx: number): number {
  const ch = hex.charCodeAt(idx % Math.max(1, hex.length)) || 48;
  return ((ch * 31 + idx * 17) & 0xff) / 255;
}

export interface ActionSealStripProps {
  readonly card: ApprovalCard;
}

export function ActionSealStrip({ card }: ActionSealStripProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [reduced, setReduced] = useState(getReducedMotion);

  const pending = card.status === 'pending';
  const approved = card.status === 'approved';
  const denied = card.status === 'denied';
  const riskCount = card.risks.length;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const liveRef = useRef({ hash: card.actionSha256, pending, approved, denied, riskCount, reduced });
  liveRef.current = { hash: card.actionSha256, pending, approved, denied, riskCount, reduced };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;

    const draw = (now: number) => {
      const fitted = fitCanvas(canvas);
      if (!fitted) return false;
      const { ctx, width, height } = fitted;
      const st = liveRef.current;

      const primary = st.denied ? '#fb7185' : st.approved ? '#4ade80' : st.riskCount > 0 ? '#fb7185' : '#2dd4bf';
      const secondary = st.denied ? '#f43f5e' : st.approved ? '#2dd4bf' : st.riskCount > 0 ? '#fbbf24' : '#5eead4';

      ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
      for (let x = 6; x < width - 4; x += 6) {
        for (let y = 6; y < height - 4; y += 6) {
          ctx.fillRect(x, y, 1.2, 1.2);
        }
      }

      const matX = 12;
      const matY = Math.round((height - 34) / 2);
      const pitch = 4.3;
      const phase = st.reduced ? 0 : now * 0.0026;

      ctx.save();
      for (let r = 0; r < 8; r += 1) {
        for (let c = 0; c < 8; c += 1) {
          const mirrorC = c < 4 ? c : 7 - c;
          const v = hashMatrixBit(st.hash, r * 4 + mirrorC);
          if (v <= 0.36) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
            ctx.fillRect(matX + c * pitch, matY + r * pitch, 1.8, 1.8);
            continue;
          }
          const wave = st.reduced ? 0.85 : 0.65 + 0.35 * Math.sin(phase + r * 0.5 + c * 0.3);
          ctx.fillStyle = v > 0.82 ? '#ffffff' : r % 2 === 0 ? primary : secondary;
          ctx.globalAlpha = st.pending ? wave : st.approved ? 0.9 : 0.45;
          ctx.fillRect(matX + c * pitch, matY + r * pitch, 2.5, 2.5);
        }
      }
      ctx.restore();

      // Bottom optical bar
      const barX = 58;
      const barW = Math.max(40, width - barX - 14);
      const barY = height - 16;
      const cols = Math.floor(barW / 4.5);
      const scanIdx = st.pending && !st.reduced ? Math.floor((now / 90) % Math.max(1, cols)) : -1;
      for (let i = 0; i < cols; i += 1) {
        const x = barX + i * 4.5;
        const active = st.approved || st.pending;
        const dist = scanIdx >= 0 ? Math.abs(i - scanIdx) : 99;
        ctx.fillStyle = dist <= 1 ? '#ffffff' : active ? (i / Math.max(1, cols) > 0.82 ? secondary : primary) : 'rgba(255, 255, 255, 0.14)';
        ctx.globalAlpha = dist <= 2 ? 1 : active ? 0.68 : 0.35;
        ctx.fillRect(x, barY, 2.4, 2.4);
      }
      ctx.globalAlpha = 1;
      return !st.reduced && st.pending;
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
  }, [card.actionSha256, card.status, riskCount, reduced]);

  const badgeTone = denied ? 'err' : approved ? 'ok' : riskCount > 0 ? 'err' : 'teal';
  const badgeText = denied
    ? 'DENIED'
    : approved
      ? 'APPROVED'
      : riskCount > 0
        ? `${riskCount} ${riskCount === 1 ? 'RISK' : 'RISKS'}`
        : 'REVIEW';

  return (
    <div className="action-seal" role="img" aria-label={`Action SHA-256 ${card.actionSha256.slice(0, 12)}, ${badgeText}`}>
      <canvas ref={canvasRef} className="action-seal-canvas" aria-hidden="true" />
      <div className="action-seal-hud">
        <div className="action-seal-meta">
          <span className="action-seal-hash mono">SHA-256 · {card.actionSha256.slice(0, 12)}</span>
          <span className="action-seal-scope mono">{card.toolName}</span>
        </div>
        <span className={`action-seal-badge mono ${badgeTone}`}>{badgeText}</span>
      </div>
    </div>
  );
}
