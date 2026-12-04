// Panel 2 (Juice): context & token usage. Pixel-dot grid sized by each ContextSlice, with hover
// inspection (legend or canvas), a compact dissolve, and a rescan sweep.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useCockpit, type ContextSlice } from '../../lib/cockpitController';

const STEP = 6; // Juice: 3.5px dots on a 6px step, 4px inset
const DOT = 3.5;
const INSET = 4;
const SWEEP_MS = 750;
const COUNT_MS = 700;

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

interface Layout {
  readonly cols: number;
  readonly rows: number;
  readonly activeDots: number;
  /** Exclusive dot-index end of each slice, in slice order. */
  readonly bounds: readonly number[];
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function computeLayout(width: number, height: number, slices: readonly ContextSlice[], max: number): Layout {
  const cols = Math.max(0, Math.floor((width - 8) / STEP));
  const rows = Math.max(0, Math.floor((height - 8) / STEP));
  const total = slices.reduce((sum, s) => sum + s.tokens, 0);
  const ratio = max > 0 ? Math.min(1, total / max) : 0;
  // Juice keeps at least 4 columns lit so a nearly empty context still reads.
  const activeDots = Math.min(cols * rows, Math.max(4 * rows, Math.round(cols * rows * ratio)));
  let cum = 0;
  const bounds = slices.map((s) => {
    cum += s.tokens;
    return total > 0 ? Math.round((cum / total) * activeDots) : 0;
  });
  return { cols, rows, activeDots, bounds };
}

function sliceIndexForDot(layout: Layout, k: number): number {
  if (k >= layout.activeDots) return -1;
  return layout.bounds.findIndex((end) => k < end);
}

/** Dots fill column-major (top to bottom, then the next column), so slices read as left-to-right bands. */
function dotPosition(layout: Layout, k: number): [number, number] {
  const c = Math.floor(k / layout.rows);
  const r = k % layout.rows;
  return [INSET + c * STEP, INSET + r * STEP];
}

function dotAlpha(c: number, r: number): number {
  const hash = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return hash - Math.floor(hash) > 0.25 ? 0.9 : 0.35;
}

export function UsageContextChart() {
  const { controller, vm } = useCockpit();
  const { contextSlices: slices, contextMax, compacted } = vm.telemetry;
  const total = useMemo(() => slices.reduce((sum, s) => sum + s.tokens, 0), [slices]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layoutRef = useRef<Layout | null>(null);
  const sparksRef = useRef<Spark[]>([]);
  const sweepStartRef = useRef<number | null>(null);
  const rafRef = useRef(0);
  const [hovered, setHovered] = useState<string | null>(null);
  const [shown, setShown] = useState(total);
  const shownRef = useRef(total);

  // Animated token counter.
  useEffect(() => {
    const from = shownRef.current;
    if (from === total || prefersReducedMotion()) {
      shownRef.current = total;
      setShown(total);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / COUNT_MS);
      const eased = 1 - (1 - t) ** 3;
      const value = from + (total - from) * eased;
      shownRef.current = value;
      setShown(value);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [total]);

  const draw = useCallback(
    (now: number): boolean => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return false;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const layout = computeLayout(rect.width, rect.height, slices, contextMax);
      layoutRef.current = layout;
      const focus = hovered ? slices.findIndex((s) => s.id === hovered) : -1;

      for (let c = 0; c < layout.cols; c += 1) {
        for (let r = 0; r < layout.rows; r += 1) {
          const k = c * layout.rows + r;
          const si = sliceIndexForDot(layout, k);
          const slice = si >= 0 ? slices[si] : undefined;
          if (slice) {
            const base = dotAlpha(c, r);
            ctx.fillStyle = slice.color;
            ctx.globalAlpha = focus === -1 ? base : si === focus ? (base > 0.5 ? 1 : 0.6) : base * 0.22;
          } else {
            ctx.fillStyle = '#2a3038';
            ctx.globalAlpha = 0.45;
          }
          ctx.fillRect(INSET + c * STEP, INSET + r * STEP, DOT, DOT);
        }
      }

      // Rescan: translucent light bar sweeping left to right.
      let sweeping = false;
      const sweepStart = sweepStartRef.current;
      if (sweepStart !== null) {
        const t = (now - sweepStart) / SWEEP_MS;
        if (t >= 1) {
          sweepStartRef.current = null;
        } else {
          sweeping = true;
          const barW = 36;
          const x = -barW + t * (rect.width + barW * 2);
          const grad = ctx.createLinearGradient(x - barW / 2, 0, x + barW / 2, 0);
          grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          grad.addColorStop(0.5, 'rgba(255, 255, 255, 0.16)');
          grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = grad;
          ctx.fillRect(x - barW / 2, 0, barW, rect.height);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
          ctx.fillRect(x, 0, 1, rect.height);
        }
      }

      // Compact: glowing sparks rising out of the reclaimed bands.
      const sparks = sparksRef.current.filter((p) => p.life > 0.04);
      sparksRef.current = sparks;
      if (sparks.length > 0) {
        ctx.save();
        for (const p of sparks) {
          p.x += p.vx;
          p.y += p.vy;
          p.vy -= 0.015;
          p.life *= 0.955;
          ctx.globalAlpha = p.life;
          ctx.fillStyle = p.color;
          ctx.shadowColor = p.color;
          ctx.shadowBlur = 6;
          ctx.fillRect(p.x, p.y, 2.5, 2.5);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      return sweeping || sparks.length > 0;
    },
    [slices, contextMax, hovered],
  );

  const runLoop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const frame = (now: number) => {
      if (draw(now)) rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);
  }, [draw]);

  useEffect(() => {
    draw(performance.now());
    if (sparksRef.current.length > 0 || sweepStartRef.current !== null) runLoop();
  }, [draw, runLoop]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => draw(performance.now()));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const onCompact = () => {
    if (compacted) return;
    const layout = layoutRef.current;
    if (layout && !prefersReducedMotion()) {
      const sparks: Spark[] = [];
      for (let k = 0; k < layout.activeDots; k += 1) {
        const slice = slices[sliceIndexForDot(layout, k)];
        if (!slice?.reclaimable || Math.random() > 0.55) continue;
        const [x, y] = dotPosition(layout, k);
        sparks.push({
          x,
          y,
          vx: (Math.random() - 0.5) * 0.5,
          vy: -(0.35 + Math.random() * 0.9),
          life: 0.7 + Math.random() * 0.3,
          color: slice.color,
        });
      }
      sparksRef.current = sparks.slice(0, 120);
    }
    controller.compactContext();
  };

  const onRescan = () => {
    if (!prefersReducedMotion()) sweepStartRef.current = performance.now();
    controller.rescanContext();
    runLoop();
  };

  const onCanvasMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const layout = layoutRef.current;
    if (!layout || layout.rows === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const c = Math.floor((e.clientX - rect.left - INSET) / STEP);
    const r = Math.min(layout.rows - 1, Math.max(0, Math.floor((e.clientY - rect.top - INSET) / STEP)));
    const si = c < 0 || c >= layout.cols ? -1 : sliceIndexForDot(layout, c * layout.rows + r);
    const id = si >= 0 ? (slices[si]?.id ?? null) : null;
    if (id !== hovered) setHovered(id);
  };

  const focusSlice = hovered ? slices.find((s) => s.id === hovered) : undefined;

  return (
    <section className="panel" aria-label="Context and token usage">
      <div className="panel-top">
        <div className="token-header">
          <span className="token-big" aria-live="polite">
            {formatTokens(shown)}
          </span>
          <span className="token-sub">of {formatTokens(contextMax)} tokens</span>
        </div>
        <div className="widget-btn-row">
          <button
            className="compact-btn widget-icon-btn"
            type="button"
            onClick={onRescan}
            title="Rescan context"
            aria-label="Rescan context"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </button>
          <button className="compact-btn" type="button" onClick={onCompact} disabled={compacted}>
            {compacted ? null : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
            {compacted ? 'Compacted' : 'Compact'}
          </button>
        </div>
      </div>

      <div className="token-grid-wrap widget-anchor" role="img" aria-label="Color-coded pixel-dot context token usage grid">
        <canvas
          id="tokenGridCanvas"
          ref={canvasRef}
          onPointerMove={onCanvasMove}
          onPointerLeave={() => setHovered(null)}
        />
        {focusSlice ? (
          <span className="widget-callout">
            <span className="legend-swatch" style={{ background: focusSlice.color }} />
            {focusSlice.label} · <span className="callout-val">{formatTokens(focusSlice.tokens)}</span> ·{' '}
            <span className="callout-detail">{focusSlice.detail}</span>
          </span>
        ) : null}
      </div>

      <div className={hovered ? 'legend-grid has-focus' : 'legend-grid'}>
        {slices.map((s) => (
          <div
            key={s.id}
            className={s.id === hovered ? 'legend-item is-active' : 'legend-item'}
            tabIndex={0}
            onMouseEnter={() => setHovered(s.id)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(s.id)}
            onBlur={() => setHovered(null)}
            aria-label={`${s.label}: ${formatTokens(s.tokens)} tokens. ${s.detail}`}
          >
            <span className="legend-swatch" style={{ background: s.color }} />
            {s.label}
          </div>
        ))}
      </div>
    </section>
  );
}
