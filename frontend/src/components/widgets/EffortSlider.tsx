// Panel 3 (Juice): thinking effort. Five segments with keyboard and pointer scrub, a glowing thumb,
// and a spark overlay in the Pong halftone palette that bursts on change and shimmers at High/Max.
import { useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { THINKING_EFFORTS } from '../../lib/orgConfig';
import type { ThinkingEffort } from '../../types/cockpit';

const RECOMMENDED: ThinkingEffort = 'medium';
const LEVELS = THINKING_EFFORTS.length;

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  decay: number;
  color: string;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function EffortSlider() {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const effort: ThinkingEffort = session?.thinkingEffort ?? RECOMMENDED;
  const level = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === effort));
  const { horizonHex, accentHex } = vm.activeBackground;

  const segmentsRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef<Spark[]>([]);
  const rafRef = useRef(0);
  const scrubbingRef = useRef(false);
  const shimmerRef = useRef({ level, lastEmit: 0, burst: ['#2dd4bf', '#fbbf24', horizonHex], glow: ['#2dd4bf', horizonHex, accentHex] });
  shimmerRef.current.level = level;
  shimmerRef.current.burst = ['#2dd4bf', '#fbbf24', horizonHex];
  shimmerRef.current.glow = ['#2dd4bf', horizonHex, accentHex];

  /** Track geometry in canvas coordinates: x of a level's centre and the segment row's y. */
  const geometry = useCallback(() => {
    const canvas = canvasRef.current;
    const segs = segmentsRef.current;
    if (!canvas || !segs) return null;
    const c = canvas.getBoundingClientRect();
    const s = segs.getBoundingClientRect();
    return {
      width: c.width,
      height: c.height,
      left: s.left - c.left,
      span: s.width,
      y: s.top - c.top + s.height / 2,
    };
  }, []);

  const frame = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      const g = geometry();
      if (!canvas || !ctx || !g) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(g.width * dpr);
      const h = Math.round(g.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, g.width, g.height);

      // High/Max shimmer: a slow trickle of particles drifting up off the lit part of the track.
      const sh = shimmerRef.current;
      const shimmering = sh.level >= 3;
      const interval = sh.level >= 4 ? 70 : 140;
      if (shimmering && now - sh.lastEmit > interval) {
        sh.lastEmit = now;
        const litSpan = ((sh.level + 1) / LEVELS) * g.span;
        sparksRef.current.push({
          x: g.left + Math.random() * litSpan,
          y: g.y + (Math.random() - 0.5) * 4,
          vx: (Math.random() - 0.5) * 0.25,
          vy: -(0.25 + Math.random() * 0.5),
          life: 0.75,
          decay: 0.955,
          color: sh.glow[Math.floor(Math.random() * sh.glow.length)] ?? '#2dd4bf',
        });
      }

      const sparks = sparksRef.current.filter((p) => p.life > 0.05);
      sparksRef.current = sparks;
      for (const p of sparks) {
        p.x += p.vx;
        p.y += p.vy;
        p.life *= p.decay;
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.life;
        ctx.fillRect(p.x, p.y, 3, 3);
      }
      ctx.globalAlpha = 1;

      if (shimmering || sparks.length > 0) rafRef.current = requestAnimationFrame(frame);
      else rafRef.current = 0;
    },
    [geometry],
  );

  const ensureLoop = useCallback(() => {
    if (prefersReducedMotion() || rafRef.current) return;
    rafRef.current = requestAnimationFrame(frame);
  }, [frame]);

  // Start or stop the shimmer when the level crosses into High/Max (including external changes).
  useEffect(() => {
    if (level >= 3) ensureLoop();
  }, [level, ensureLoop]);

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    },
    [],
  );

  const burst = (next: number) => {
    if (prefersReducedMotion()) return;
    const g = geometry();
    if (!g) return;
    const cx = g.left + ((next + 0.5) / LEVELS) * g.span;
    const colors = shimmerRef.current.burst;
    for (let i = 0; i < 14; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.8 + Math.random() * 2.2;
      sparksRef.current.push({
        x: cx,
        y: g.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.6,
        life: 1,
        decay: 0.9,
        color: colors[i % colors.length] ?? '#2dd4bf',
      });
    }
    ensureLoop();
  };

  const setLevel = (next: number) => {
    const clamped = Math.max(0, Math.min(LEVELS - 1, next));
    const target = THINKING_EFFORTS[clamped];
    if (!session || !target || clamped === level) return;
    controller.updateSessionThinking(session.id, target.id);
    burst(clamped);
  };

  const levelFromPointer = (clientX: number) => {
    const rect = segmentsRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return level;
    return Math.floor(((clientX - rect.left) / rect.width) * LEVELS);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!session || e.button !== 0) return;
    scrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setLevel(levelFromPointer(e.clientX));
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (scrubbingRef.current) setLevel(levelFromPointer(e.clientX));
  };

  const endScrub = () => {
    scrubbingRef.current = false;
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
    const idx = Math.max(0, Math.min(LEVELS - 1, next));
    segmentsRef.current?.querySelectorAll<HTMLButtonElement>('.effort-seg')[idx]?.focus();
  };

  const status = effort === RECOMMENDED ? 'Medium · Recommended' : (THINKING_EFFORTS[level]?.label ?? '');
  const disabled = !session;

  return (
    <section className="panel" aria-label="Thinking effort">
      <div className="panel-top">
        <span className="panel-title-wrap">Thinking Effort</span>
        <span className="effort-label" aria-live="polite">
          {status}
        </span>
      </div>

      <div className="effort-track-wrap">
        <canvas id="sparkOverlay" ref={canvasRef} aria-hidden="true" />
        <div
          className="effort-segments is-five"
          ref={segmentsRef}
          role="radiogroup"
          aria-label="Thinking effort level"
          aria-disabled={disabled || undefined}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endScrub}
          onPointerCancel={endScrub}
        >
          {THINKING_EFFORTS.map((e, i) => (
            <button
              key={e.id}
              className={i <= level ? 'effort-seg active' : 'effort-seg'}
              type="button"
              role="radio"
              aria-checked={i === level}
              aria-label={e.id === RECOMMENDED ? `${e.label} (recommended)` : e.label}
              tabIndex={i === level ? 0 : -1}
              disabled={disabled}
              onClick={() => setLevel(i)}
            />
          ))}
        </div>
        <span
          className={level >= 3 ? 'effort-thumb shimmer' : 'effort-thumb'}
          style={{ left: `${((level + 0.5) / LEVELS) * 100}%` }}
          aria-hidden="true"
        />
        <div className="effort-ticks is-five">
          {THINKING_EFFORTS.map((e, i) => (
            <span
              key={e.id}
              className={i === level ? 'effort-tick active' : 'effort-tick'}
              title={e.id === RECOMMENDED ? 'Recommended' : undefined}
              onClick={() => setLevel(i)}
            >
              {e.label}
            </span>
          ))}
        </div>
      </div>

      <div className="effort-footer">
        <span>Faster</span>
        <span>Smarter</span>
      </div>
    </section>
  );
}
