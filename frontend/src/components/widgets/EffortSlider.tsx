// Inspora `galaxy-brain-effort-slider`: "Effort <level>" header with a help tip, Faster/Smarter labels,
// a dark track with stop dots and a Recommended notch, a pixel-matrix fill from the left edge to a
// glowing brain thumb, and a dotted starburst at High/Max. Palette follows Pong's halftone teal and gold.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { THINKING_EFFORTS } from '../../lib/orgConfig';
import type { ThinkingEffort } from '../../types/cockpit';

const RECOMMENDED: ThinkingEffort = 'medium';
const LEVELS = THINKING_EFFORTS.length;
const RECOMMENDED_INDEX = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === RECOMMENDED));
const STOP_PAD = 15; // px from each track end to the first/last stop centre
const PX = 3.5; // pixel-matrix square
const PITCH = 5.5;
const BURST = 88; // starburst canvas size

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [45, 212, 191];
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const f = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `rgb(${f(ar, br)}, ${f(ag, bg)}, ${f(ab, bb)})`;
}

function hash(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return h - Math.floor(h);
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

/** Lobes of the left hemisphere; the right one mirrors them. Stroked first and filled on top, so the
 *  dark outline traces only the union of the lobes, giving the bumpy two-hemisphere brain silhouette. */
const LOBES: readonly [number, number, number][] = [
  [8.4, 5.6, 2.9],
  [5.4, 8.4, 2.9],
  [4.6, 12.4, 2.9],
  [5.8, 16.3, 2.9],
  [8.6, 18.6, 2.7],
  [9.1, 9.6, 2.3],
  [9.1, 14.4, 2.3],
];
const mirror = ([x, y, r]: readonly [number, number, number]): [number, number, number] => [24 - x, y, r];

const BrainIcon = () => {
  const lobes = [...LOBES, ...LOBES.map(mirror)];
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <g fill="var(--gb-brain-stroke)">
        {lobes.map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r + 1.1} />
        ))}
      </g>
      <g fill="var(--gb-brain-fill)">
        {lobes.map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} />
        ))}
      </g>
      <rect x="11.35" y="3.2" width="1.3" height="17.6" rx="0.65" fill="var(--gb-brain-stroke)" />
      <g fill="none" stroke="var(--gb-brain-stroke)" strokeWidth="1.25" strokeLinecap="round">
        <path d="M7 8.6c1.2 0 2.2.7 2.6 1.8M4.9 12.6c1.4-.3 2.7.3 3.4 1.4M6.6 16.6c.6-1 1.8-1.5 2.9-1.3" />
        <path d="M17 8.6c-1.2 0-2.2.7-2.6 1.8M19.1 12.6c-1.4-.3-2.7.3-3.4 1.4M17.4 16.6c-.6-1-1.8-1.5-2.9-1.3" />
      </g>
      <circle cx="7.2" cy="5.4" r="0.9" fill="#ffffff" opacity="0.55" />
    </svg>
  );
};

export function EffortSlider() {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const effort: ThinkingEffort = session?.thinkingEffort ?? RECOMMENDED;
  const level = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === effort));
  const { horizonHex, accentHex } = vm.activeBackground;
  const disabled = !session;

  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLCanvasElement>(null);
  const burstRef = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef<Spark[]>([]);
  const rafRef = useRef(0);
  const dragRef = useRef<{ pointerId: number; sessionId: string } | null>(null);
  const [trackW, setTrackW] = useState(0);
  const [reduced, setReduced] = useState(prefersReducedMotion);
  const [morphed, setMorphed] = useState(false);

  // Pong halftone palette: sonar teal, ice blue, warm gold, white-hot tips, tinted by the active background.
  const palette = useRef({ teal: '#2dd4bf', ice: '#38bdf8', gold: '#fbbf24', white: '#f0fdfa', deep: '#062a2a', accent: '#2dd4bf' });
  palette.current.accent = mix('#2dd4bf', accentHex, 0.35);
  palette.current.deep = mix('#05201f', horizonHex, 0.15);
  palette.current.ice = mix('#38bdf8', horizonHex, 0.2);
  const levelRef = useRef(level);
  levelRef.current = level;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTrackW(el.getBoundingClientRect().width));
    ro.observe(el);
    setTrackW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  const stopX = useCallback((i: number, w: number) => STOP_PAD + (i / (LEVELS - 1)) * Math.max(0, w - STOP_PAD * 2), []);

  const render = useCallback(
    (now: number): boolean => {
      const fill = fillRef.current;
      const burst = burstRef.current;
      if (!fill || !burst) return false;
      const f = fitCanvas(fill);
      const b = fitCanvas(burst);
      if (!f || !b) return false;
      const lv = levelRef.current;
      const pal = palette.current;
      const { ctx, width, height } = f;
      const thumb = stopX(lv, width);
      const twinkle = Math.floor(now / 140);

      // Fill from the left edge to the thumb.
      if (lv >= 1) {
        const g = ctx.createLinearGradient(0, 0, thumb + 8, 0);
        if (lv === 1) {
          g.addColorStop(0, 'rgba(45, 212, 191, 0.03)');
          g.addColorStop(1, 'rgba(45, 212, 191, 0.22)');
        } else {
          g.addColorStop(0, pal.deep);
          g.addColorStop(0.55, mix('#0b3b3a', pal.accent, 0.25));
          g.addColorStop(1, mix('#115e59', pal.accent, 0.4));
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, thumb + 8, height);
      }
      if (lv >= 2) {
        const cols = Math.ceil((thumb + 4) / PITCH);
        const rows = Math.floor(height / PITCH);
        const offY = (height - rows * PITCH) / 2 + (PITCH - PX) / 2;
        const dense = lv >= 3;
        const colors = [pal.teal, pal.ice, pal.accent, pal.gold, pal.white];
        for (let c = 0; c < cols; c += 1) {
          const t = c / Math.max(1, cols - 1); // 0 at left edge, 1 at thumb
          for (let r = 0; r < rows; r += 1) {
            const seed = hash(c, r);
            const live = reduced ? seed : hash(c + twinkle * 0.37, r + (seed > 0.5 ? twinkle : 0));
            const density = dense ? 0.25 + t * 0.7 : 0.12 * t;
            if (live > density) continue;
            const ci = Math.floor(hash(r + 11, c + 5) * colors.length);
            ctx.fillStyle = (lv === 4 || t > 0.8) && hash(c + 3, r + 9) > 0.8 ? pal.white : colors[ci] ?? pal.teal;
            ctx.globalAlpha = (dense ? 0.25 + t * 0.7 : 0.35 + t * 0.4) * (0.55 + 0.45 * live);
            ctx.fillRect(c * PITCH + 1, offY + r * PITCH, PX, PX);
          }
        }
        ctx.globalAlpha = 1;
        // Soft bloom behind the thumb.
        const bloom = ctx.createRadialGradient(thumb, height / 2, 0, thumb, height / 2, dense ? 48 : 30);
        bloom.addColorStop(0, dense ? 'rgba(94, 234, 212, 0.45)' : 'rgba(45, 212, 191, 0.3)');
        bloom.addColorStop(1, 'rgba(45, 212, 191, 0)');
        ctx.fillStyle = bloom;
        ctx.fillRect(0, 0, width, height);
      }

      // Starburst around the thumb at High/Max: dotted pixel rays that twinkle outward.
      const bctx = b.ctx;
      const cx = b.width / 2;
      const cy = b.height / 2;
      if (lv >= 3) {
        const rays = lv === 4 ? 16 : 10;
        const reach = lv === 4 ? 40 : 30;
        for (let k = 0; k < rays; k += 1) {
          const a = (k / rays) * Math.PI * 2 + (k % 2) * 0.2;
          for (let d = 15; d < reach; d += 3.5) {
            const on = reduced ? hash(k, d) > 0.3 : hash(k + twinkle, d) > 0.35;
            if (!on) continue;
            bctx.globalAlpha = (1 - (d - 15) / (reach - 15)) * 0.85;
            bctx.fillStyle = hash(d, k) > 0.6 ? pal.white : hash(k, d + 1) > 0.5 ? pal.teal : pal.gold;
            bctx.fillRect(Math.round(cx + Math.cos(a) * d), Math.round(cy + Math.sin(a) * d), 1.5, 1.5);
          }
        }
        bctx.globalAlpha = 1;
      }

      // Change burst particles.
      const sparks = sparksRef.current.filter((p) => p.life > 0.05);
      sparksRef.current = sparks;
      for (const p of sparks) {
        p.x += p.vx;
        p.y += p.vy;
        p.life *= 0.9;
        bctx.globalAlpha = p.life;
        bctx.fillStyle = p.color;
        bctx.fillRect(cx + p.x, cy + p.y, 2, 2);
      }
      bctx.globalAlpha = 1;
      return !reduced && (lv >= 3 || sparks.length > 0);
    },
    [reduced, stopX],
  );

  const ensureLoop = useCallback(() => {
    if (rafRef.current) return;
    const tick = (now: number) => {
      rafRef.current = render(now) ? requestAnimationFrame(tick) : 0;
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [render]);

  useEffect(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    if (reduced) sparksRef.current = [];
    render(performance.now());
    ensureLoop();
    return () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [level, trackW, horizonHex, accentHex, reduced, render, ensureLoop]);

  useEffect(() => {
    dragRef.current = null;
  }, [session?.id]);

  const burst = (next: number) => {
    if (reduced) return;
    const colors = ['#2dd4bf', '#fbbf24', '#f0fdfa', '#38bdf8'];
    const n = 8 + next * 4;
    for (let i = 0; i < n; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.8 + Math.random() * 1.8;
      sparksRef.current.push({
        x: Math.cos(angle) * 10,
        y: Math.sin(angle) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 1,
        color: colors[i % colors.length]!,
      });
    }
    ensureLoop();
  };

  const setLevel = (next: number) => {
    const clamped = Math.max(0, Math.min(LEVELS - 1, next));
    const target = THINKING_EFFORTS[clamped];
    if (!session || !target || clamped === level) return;
    setMorphed(true);
    controller.updateSessionThinking(session.id, target.id);
    burst(clamped);
  };

  const levelFromPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= STOP_PAD * 2) return level;
    const t = (clientX - rect.left - STOP_PAD) / (rect.width - STOP_PAD * 2);
    return Math.round(t * (LEVELS - 1));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || !session || e.button !== 0 || dragRef.current !== null) return;
    dragRef.current = { pointerId: e.pointerId, sessionId: session.id };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    setLevel(levelFromPointer(e.clientX));
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || drag.sessionId !== session?.id) return;
    setLevel(levelFromPointer(e.clientX));
  };

  const endScrub = (e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: level - 1,
      ArrowDown: level - 1,
      ArrowRight: level + 1,
      ArrowUp: level + 1,
      Home: 0,
      End: LEVELS - 1,
    };
    const next = moves[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setLevel(next);
  };

  const label = THINKING_EFFORTS[level]?.label ?? '';
  const thumbX = stopX(level, trackW);
  const recX = stopX(RECOMMENDED_INDEX, trackW);

  return (
    <section className="gb-card" aria-label="Thinking effort" data-level={level}>
      <header className="gb-head">
        <span className="gb-title">
          Effort{' '}
          <span key={morphed ? level : 'init'} className={morphed ? 'gb-level is-morphing' : 'gb-level'} aria-hidden="true">
            {label}
          </span>
        </span>
        <span className="gb-help">
          <button className="gb-help-btn" type="button" aria-label="What does effort do?" aria-describedby="gb-help-tip">
            ?
          </button>
          <span className="gb-tip" id="gb-help-tip" role="tooltip">
            Sets the extended-thinking budget for this agent. Higher effort reasons longer before each step: slower and more tokens, better on hard
            multi-step plans.
          </span>
        </span>
      </header>

      <div className="gb-ends" aria-hidden="true">
        <span>Faster</span>
        <span>Smarter</span>
      </div>

      <div
        ref={trackRef}
        className="gb-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Thinking effort"
        aria-valuemin={0}
        aria-valuemax={LEVELS - 1}
        aria-valuenow={level}
        aria-valuetext={effort === RECOMMENDED ? `${label} (recommended)` : label}
        aria-disabled={disabled || undefined}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onLostPointerCapture={endScrub}
      >
        <canvas className="gb-fill" ref={fillRef} aria-hidden="true" />
        {trackW > 0 && THINKING_EFFORTS.map((e, i) =>
          i === level ? null : (
            <span
              key={e.id}
              className={i === RECOMMENDED_INDEX ? 'gb-stop is-notch' : 'gb-stop'}
              style={{ left: stopX(i, trackW) }}
              aria-hidden="true"
            />
          ),
        )}
        <canvas className="gb-burst" ref={burstRef} style={{ left: thumbX, width: BURST, height: BURST }} aria-hidden="true" />
        {trackW > 0 ? (
          <span className="gb-thumb" style={{ left: thumbX }} aria-hidden="true">
            <BrainIcon />
          </span>
        ) : null}
      </div>

      <div className="gb-rec" aria-hidden="true">
        <span style={{ left: recX }}>Recommended</span>
      </div>
    </section>
  );
}
