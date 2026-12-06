// Pong SessionContextPanel: pixel-dot context window meter powered by real CLI token usage & compaction.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { usePong } from '../../lib/pongController';

interface ContextSlice {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly color: string;
  readonly detail: string;
}

const PITCH = 4.5;
const DOT = 2.5;
const BG_DOT = 2;
const PAD = 3;
const FX_LIFT = 56;
const SWEEP_MS = 1100;
const TWEEN_MS = 800;

const displayLabel = (s: ContextSlice) => s.label;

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

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function hash(c: number, r: number): number {
  const h = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

function fit(canvas: HTMLCanvasElement) {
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

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

const SLICE_ICONS: Record<string, ReactNode> = {
  input: <path d="M4 5h16v11H9l-5 4z M8 9.5h8 M8 12.5h5" />,
  cached: <path d="M12 3l9 4.5-9 4.5-9-4.5z M3 12l9 4.5 9-4.5 M3 16.5L12 21l9-4.5" />,
  output: <path d="M4 5h16v14H4z M7.5 9.5l3 2.5-3 2.5 M12.5 15h4" />,
  reasoning: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9" />,
};

function SliceIcon({ slice }: { slice: ContextSlice }) {
  return (
    <svg className="sc-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={slice.color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {SLICE_ICONS[slice.id] ?? <rect x="4" y="4" width="16" height="16" rx="4" />}
    </svg>
  );
}

export function SessionContextPanel() {
  const { controller, vm } = usePong();
  const session = vm.activeSession;
  const usage = session?.tokenUsage;
  const contextMax = usage?.contextMax || 1_000_000;
  const softWindow = Math.min(200_000, contextMax);
  const slices = useMemo<readonly ContextSlice[]>(() => {
    const input = usage?.input ?? 0;
    const cached = usage?.cached ?? 0;
    const output = usage?.output ?? 0;
    const reasoning = usage?.reasoning ?? 0;
    return [
      { id: 'input', label: 'Prompt Input', tokens: input, color: '#38bdf8', detail: 'Latest turn prompt tokens' },
      { id: 'cached', label: 'Cached Context', tokens: cached, color: '#2dd4bf', detail: 'Latest turn cached prompt tokens' },
      { id: 'output', label: 'Output (total)', tokens: output, color: '#c084fc', detail: 'Cumulative assistant output tokens' },
      { id: 'reasoning', label: 'Reasoning (total)', tokens: reasoning, color: '#fbbf24', detail: 'Cumulative reasoning tokens' },
    ];
  }, [usage?.input, usage?.cached, usage?.output, usage?.reasoning]);
  // Context window occupancy is latest turn input + cached (output/reasoning are cumulative stats)
  const total = (usage?.input ?? 0) + (usage?.cached ?? 0);
  const window_ = total <= softWindow ? softWindow : contextMax;
  const reclaimable = usage?.cached ?? 0;
  const isRunning = Boolean(session && vm.activeRuns[session.id]);
  const canCompact = Boolean(session && !isRunning && session.provider !== 'agy');

  const barRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef(0);
  const embersRef = useRef<Ember[]>([]);
  const sweepRef = useRef<number | null>(null);
  const tweenRef = useRef<{ from: Map<string, number>; start: number } | null>(null);
  const shownTokensRef = useRef<Map<string, number>>(new Map(slices.map((s) => [s.id, s.tokens])));
  const renderedTokensRef = useRef<Map<string, number>>(new Map(slices.map((s) => [s.id, s.tokens])));
  const hoveredRef = useRef<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [freed, setFreed] = useState<number | null>(null);
  const [shownTotal, setShownTotal] = useState(total);
  hoveredRef.current = hovered;

  const drawnTokens = useCallback(
    (now: number): number[] => {
      const tw = tweenRef.current;
      if (!tw) return slices.map((s) => s.tokens);
      const t = Math.max(0, Math.min(1, (now - tw.start) / TWEEN_MS));
      const e = 1 - (1 - t) ** 3;
      if (t >= 1) tweenRef.current = null;
      return slices.map((s) => {
        const from = tw.from.get(s.id) ?? s.tokens;
        return from + (s.tokens - from) * e;
      });
    },
    [slices],
  );

  const geometry = useCallback(
    (width: number, tokens: readonly number[]) => {
      const usable = width - PAD * 2;
      let x = PAD;
      return tokens.map((t) => {
        const w = (t / window_) * usable;
        const seg = { x, w };
        x += w;
        return seg;
      });
    },
    [window_],
  );

  const draw = useCallback(
    (now: number): boolean => {
      const bar = barRef.current;
      const fx = fxRef.current;
      if (!bar || !fx) return false;
      const b = fit(bar);
      const f = fit(fx);
      if (!b || !f) return false;
      const { ctx, width, height } = b;
      const tokens = drawnTokens(now);
      renderedTokensRef.current = new Map(slices.map((s, i) => [s.id, tokens[i] ?? s.tokens]));
      const drawnTotal = tokens.reduce((a, t) => a + t, 0);
      setShownTotal((prev) => (Math.abs(prev - drawnTotal) < 1 ? prev : drawnTotal));
      const segs = geometry(width, tokens);
      const focus = hoveredRef.current;
      const sweepStart = sweepRef.current;
      const sweepT = sweepStart === null ? null : Math.max(0, (now - sweepStart) / SWEEP_MS);
      if (sweepT !== null && sweepT >= 1) {
        sweepRef.current = null;
        setScanning(false);
      }
      const beamX = sweepT !== null && sweepT < 1 ? sweepT * width : null;
      const top = PAD;
      const h = height - PAD * 2;
      const cols = Math.floor((width - PAD * 2) / PITCH);
      const rows = Math.floor(h / PITCH);
      const offY = top + (h - rows * PITCH) / 2 + (PITCH - DOT) / 2;

      ctx.fillStyle = '#222227';
      for (let c = 0; c < cols; c += 1) {
        for (let r = 0; r < rows; r += 1) ctx.fillRect(PAD + c * PITCH + 1, offY + r * PITCH, BG_DOT, BG_DOT);
      }

      const filledRight = segs.length > 0 ? segs[segs.length - 1]!.x + segs[segs.length - 1]!.w : PAD;
      const reveal = beamX ?? Infinity;
      ctx.save();
      roundRectPath(ctx, PAD, top, Math.max(0, Math.min(filledRight, reveal) - PAD), h, 7);
      ctx.clip();
      ctx.fillStyle = '#0c0c0e';
      ctx.fillRect(PAD, top, filledRight, h);

      slices.forEach((s, i) => {
        const seg = segs[i];
        if (!seg || seg.w < 0.5) return;
        const dim = focus !== null && focus !== s.id;
        const alpha = dim ? 0.22 : 1;
        ctx.fillStyle = s.color;
        ctx.globalAlpha = alpha * (focus === s.id ? 0.2 : 0.12);
        ctx.fillRect(seg.x, top, seg.w, h);

        for (let c = Math.ceil((seg.x - PAD) / PITCH); c * PITCH + PAD + DOT <= seg.x + seg.w; c += 1) {
          for (let r = 0; r < rows; r += 1) {
            const edge = r < 2 || r >= rows - 2;
            const p = hash(c, r);
            if (p > (edge ? 0.82 : 0.17)) continue;
            const white = hash(r + 7, c + 3) > 0.94;
            ctx.fillStyle = white ? '#ffffff' : s.color;
            ctx.globalAlpha = alpha * (white ? 0.95 : edge ? 0.95 : 0.7);
            ctx.fillRect(PAD + c * PITCH + 1, offY + r * PITCH, DOT, DOT);
          }
        }
        ctx.globalAlpha = 1;
      });
      ctx.restore();

      slices.forEach((s, i) => {
        const seg = segs[i];
        if (!seg || seg.w < 0.5 || seg.x > reveal) return;
        const isFocus = focus === s.id;
        const dim = focus !== null && !isFocus;
        const w = Math.min(seg.w, reveal - seg.x);
        const first = i === 0;
        const last = i === segs.length - 1 || seg.x + seg.w >= reveal;
        ctx.save();
        ctx.globalAlpha = dim ? 0.22 : 1;
        ctx.strokeStyle = s.color;
        ctx.shadowColor = s.color;
        ctx.shadowBlur = isFocus ? 14 : 8;
        ctx.lineWidth = isFocus ? 2 : 1.5;
        const inset = ctx.lineWidth / 2;
        const rl = first ? 7 : 1.5;
        const rr = last ? 7 : 1.5;
        const x0 = seg.x + inset;
        const x1 = seg.x + w - inset;
        const y0 = top + inset;
        const y1 = top + h - inset;
        ctx.beginPath();
        ctx.moveTo(x0 + rl, y0);
        ctx.lineTo(x1 - rr, y0);
        ctx.arcTo(x1, y0, x1, y0 + rr, rr);
        ctx.lineTo(x1, y1 - rr);
        ctx.arcTo(x1, y1, x1 - rr, y1, rr);
        ctx.lineTo(x0 + rl, y1);
        ctx.arcTo(x0, y1, x0, y1 - rl, rl);
        ctx.lineTo(x0, y0 + rl);
        ctx.arcTo(x0, y0, x0 + rl, y0, rl);
        ctx.stroke();
        ctx.restore();
        if (!first) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
          ctx.globalAlpha = focus !== null ? 0.3 : 0.8;
          ctx.fillRect(seg.x - 0.5, top + 1, 1, h - 2);
          ctx.globalAlpha = 1;
        }
      });

      if (beamX !== null) {
        const grad = ctx.createLinearGradient(beamX - 26, 0, beamX + 4, 0);
        grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        grad.addColorStop(0.85, 'rgba(255, 255, 255, 0.28)');
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(beamX - 26, top, 30, h);
        ctx.save();
        ctx.shadowColor = '#ffffff';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(beamX - 1, top, 2, h);
        ctx.restore();
      }

      const embers = embersRef.current.filter((p) => p.life > 0.04);
      embersRef.current = embers;
      if (embers.length > 0) {
        const fctx = f.ctx;
        fctx.save();
        for (const p of embers) {
          p.x += p.vx;
          p.y += p.vy;
          p.vy -= 0.02;
          p.vx *= 0.98;
          p.life *= 0.962;
          fctx.globalAlpha = p.life;
          fctx.fillStyle = p.life > 0.75 ? '#ffffff' : p.color;
          fctx.shadowColor = p.color;
          fctx.shadowBlur = 6;
          fctx.fillRect(p.x, p.y, 2.5, 2.5);
        }
        fctx.restore();
      }
      return beamX !== null || embers.length > 0 || tweenRef.current !== null;
    },
    [slices, drawnTokens, geometry],
  );

  const drawRef = useRef(draw);
  drawRef.current = draw;
  const runLoop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const frame = () => {
      rafRef.current = drawRef.current(performance.now()) ? requestAnimationFrame(frame) : 0;
    };
    rafRef.current = requestAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const prevTarget = shownTokensRef.current;
    const changed = slices.some((s) => prevTarget.get(s.id) !== s.tokens);
    shownTokensRef.current = new Map(slices.map((s) => [s.id, s.tokens]));
    if (changed && !prefersReducedMotion()) {
      tweenRef.current = { from: new Map(renderedTokensRef.current), start: performance.now() };
      runLoop();
    } else {
      tweenRef.current = null;
      draw(performance.now());
    }
  }, [slices, draw, runLoop]);

  useEffect(() => {
    if (!rafRef.current) draw(performance.now());
  }, [hovered, draw]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const ro = new ResizeObserver(() => draw(performance.now()));
    ro.observe(bar);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const onCompact = () => {
    if (!session || isRunning) return;
    const bar = barRef.current;
    if (bar && !prefersReducedMotion()) {
      const width = bar.getBoundingClientRect().width;
      const h = bar.getBoundingClientRect().height;
      const segs = geometry(width, slices.map((s) => s.tokens));
      const embers: Ember[] = [];
      slices.forEach((s, i) => {
        const seg = segs[i];
        if (s.id !== 'cached' || !seg) return;
        for (let x = seg.x; x < seg.x + seg.w; x += PITCH) {
          for (let y = PAD; y < h - PAD; y += PITCH) {
            if (Math.random() > 0.3) continue;
            embers.push({
              x,
              y: y + FX_LIFT,
              vx: (Math.random() - 0.5) * 0.6,
              vy: -(0.3 + Math.random() * 1.1),
              life: 0.75 + Math.random() * 0.25,
              color: s.color,
            });
          }
        }
      });
      embersRef.current = embers.slice(0, 260);
    }
    setFreed(reclaimable);
    void controller.compactSession(session.id);
    runLoop();
  };

  const onRescan = () => {
    setFreed(null);
    if (!prefersReducedMotion()) {
      sweepRef.current = performance.now();
      setScanning(true);
    }
    void controller.rescanDiscovery();
    runLoop();
  };

  const onBarMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const segs = geometry(
      rect.width,
      slices.map((s) => renderedTokensRef.current.get(s.id) ?? s.tokens),
    );
    const i = segs.findIndex((s) => x >= s.x && x < s.x + s.w);
    const id = i >= 0 ? (slices[i]?.id ?? null) : null;
    if (id !== hovered) setHovered(id);
  };

  const focusSlice = hovered ? slices.find((s) => s.id === hovered) : undefined;
  const free = Math.max(0, window_ - total);

  return (
    <section className="sc-card" aria-label="Session context budget">
      <header className="sc-head">
        <div className="sc-total">
          <h3 className="sc-heading">Session Context</h3>
          <span className="sc-big" aria-live="polite">
            {formatTokens(shownTotal)}
          </span>
          <span className="sc-of">/ {formatTokens(window_).replace('.0', '')}</span>
        </div>
        <button className={scanning ? 'sc-rescan is-scanning' : 'sc-rescan'} type="button" onClick={onRescan} aria-label="Rescan session context">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
            <polyline points="4 3 4 8 9 8" />
            <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
            <polyline points="20 21 20 16 15 16" />
          </svg>
          Rescan
        </button>
      </header>

      <div className="sc-status" aria-live="polite">
        {scanning ? (
          <>
            <span className="sc-status-strong">Scanning</span>
            <span className="sc-mono">local CLI engines &amp; workspace</span>
          </>
        ) : focusSlice ? (
          <>
            <SliceIcon slice={focusSlice} />
            <span className="sc-status-strong">{displayLabel(focusSlice)}</span>
            <span className="sc-status-size" style={{ color: focusSlice.color }}>
              {formatTokens(focusSlice.tokens)}
            </span>
            <span className="sc-status-detail">{focusSlice.detail}</span>
          </>
        ) : (
          <span>
            {formatTokens(free)} free · {formatTokens(contextMax)} cap
            {typeof session?.costUsd === 'number' ? ` · $${session.costUsd.toFixed(3)}` : ''}
          </span>
        )}
      </div>

      <div className="sc-bar" role="img" aria-label="Color-coded pixel-dot session context token usage bar">
        <canvas
          className="sc-bar-canvas"
          ref={barRef}
          onPointerMove={onBarMove}
          onPointerLeave={() => setHovered(null)}
        />
        <canvas className="sc-fx" ref={fxRef} aria-hidden="true" />
      </div>

      <div className={hovered ? 'sc-legend has-focus' : 'sc-legend'}>
        {slices.map((s) => {
          const name = displayLabel(s);
          return (
            <div
              key={s.id}
              className={s.id === hovered ? 'sc-legend-item is-active' : 'sc-legend-item'}
              tabIndex={0}
              onMouseEnter={() => setHovered(s.id)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(s.id)}
              onBlur={() => setHovered(null)}
              aria-label={`${name}: ${formatTokens(s.tokens)} tokens. ${s.detail}`}
            >
              <SliceIcon slice={s} />
              <span className="sc-legend-name">{name}</span>
              <span className="sc-legend-val">{formatTokens(s.tokens)}</span>
            </div>
          );
        })}
      </div>

      <footer className="sc-actions">
        <span className="sc-actions-msg">
          {freed !== null ? (
            <>
              <span className="sc-check">✓</span>
              Compact requested
            </>
          ) : (
            <>
              <svg className="sc-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#2dd4bf" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3l9 4.5-9 4.5-9-4.5z M3 12l9 4.5 9-4.5 M3 16.5L12 21l9-4.5" />
              </svg>
              {reclaimable > 0 ? `${formatTokens(reclaimable)} cached` : 'Live CLI telemetry'}
            </>
          )}
        </span>
        <button
          className="sc-compact"
          type="button"
          onClick={onCompact}
          disabled={!canCompact}
          title={session?.provider === 'agy' ? 'Antigravity CLI does not expose native context compaction' : 'Compact conversation context'}
        >
          Compact
        </button>
      </footer>
    </section>
  );
}
