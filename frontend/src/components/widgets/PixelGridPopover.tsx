// Reusable 4px pixel-grid dropdown popover & select built on pixelMenuEngine:
// Draws the menu to a hidden canvas, cuts it into 4px tiles tucked under the trigger button,
// flies them home along a 4px grid to reveal the real menu cell by cell, and shatters back on close.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  buildPixelTiles,
  captureMenuToHiddenCanvas,
  computeOverlayBounds,
  drawPixelMenuFrame,
  resolvePixelAccentPalette,
  type MenuSnapshot,
  type PixelOverlayBounds,
  type PixelTile,
} from '../../lib/pixelMenuEngine';

type AnimPhase = 'idle' | 'opening' | 'open' | 'closing';

interface ActiveAnim {
  readonly gen: number;
  readonly mode: 'open' | 'close';
  readonly bounds: PixelOverlayBounds;
  readonly hostOffsetLeft: number;
  readonly hostOffsetTop: number;
  readonly snapshot: MenuSnapshot;
  readonly tiles: readonly PixelTile[];
  readonly palette: readonly string[];
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function moveFocusRelativeTo(anchor: HTMLElement | null, backwards: boolean): void {
  if (!anchor) return;
  const scope = anchor.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? document.body;
  const all = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.closest('[inert]') && el.offsetParent !== null,
  );
  const idx = all.indexOf(anchor);
  if (idx === -1) {
    anchor.focus();
    return;
  }
  const target = all[(idx + (backwards ? -1 : 1) + all.length) % all.length];
  (target ?? anchor).focus();
}

export interface PixelGridPopoverProps {
  readonly open: boolean;
  readonly anchor: HTMLElement | null;
  /** Change this key when swapping anchor/menu content while staying open (e.g. attach -> model -> tools). */
  readonly menuKey?: string;
  readonly label: string;
  readonly role?: 'menu' | 'dialog' | 'listbox';
  readonly className?: string;
  readonly align?: 'left' | 'right';
  readonly preferredPlacement?: 'auto' | 'above' | 'below';
  /** Optional bounding element (e.g. composer container) used to compute vertical clearance. */
  readonly clearanceSelector?: string;
  readonly matchAnchorWidth?: boolean;
  readonly onClose: (returnFocus: boolean) => void;
  readonly children: ReactNode;
}

interface PlacedPos {
  readonly cycleId: number;
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
  readonly minWidth?: number;
}

function posEqual(a: PlacedPos | null, b: PlacedPos): boolean {
  if (!a) return false;
  return (
    a.cycleId === b.cycleId &&
    a.left === b.left &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.maxHeight === b.maxHeight &&
    a.minWidth === b.minWidth
  );
}

function resolvePortalHost(anchor: HTMLElement | null): HTMLElement {
  return anchor?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? document.body;
}

export function PixelGridPopover({
  open,
  anchor,
  menuKey = 'default',
  label,
  role = 'menu',
  className = 'iv-pop',
  align = 'left',
  preferredPlacement = 'auto',
  clearanceSelector,
  matchAnchorWidth = false,
  onClose,
  children,
}: PixelGridPopoverProps) {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<AnimPhase>(open ? 'opening' : 'idle');
  const [pos, setPos] = useState<PlacedPos | null>(null);
  const [overlayBounds, setOverlayBounds] = useState<(PixelOverlayBounds & { hostLeft: number; hostTop: number }) | null>(null);
  const [animSeq, setAnimSeq] = useState(0);

  const menuRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const anchorRef = useRef<HTMLElement | null>(anchor);
  if (anchor) anchorRef.current = anchor;

  const portalHostRef = useRef<HTMLElement>(typeof document !== 'undefined' ? document.body : (null as unknown as HTMLElement));
  if (open && anchor) {
    portalHostRef.current = resolvePortalHost(anchor);
  }

  // Keep latest children rendered during the 380ms close shatter
  const cachedChildrenRef = useRef<ReactNode>(children);
  if (open) cachedChildrenRef.current = children;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const animGenRef = useRef(0);
  const rafRef = useRef(0);
  const activeAnimRef = useRef<ActiveAnim | null>(null);
  const prevStateRef = useRef<{ open: boolean; menuKey: string; anchor: HTMLElement | null }>({
    open: false,
    menuKey: '',
    anchor: null,
  });
  const phaseRef = useRef<AnimPhase>(phase);
  phaseRef.current = phase;
  const posRef = useRef<PlacedPos | null>(pos);
  posRef.current = pos;
  const focusedOpenIdRef = useRef<number>(0);
  const openCycleIdRef = useRef<number>(0);
  const openAnimStartedCycleRef = useRef<number>(0);

  const stopAnim = () => {
    animGenRef.current += 1;
    activeAnimRef.current = null;
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  };

  const launchAnim = (mode: 'open' | 'close', menuEl: HTMLElement, anchorEl: HTMLElement): boolean => {
    const menuRect = menuEl.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    // Guard against offscreen/unmeasured rects (prevents oversized canvas allocation).
    if (
      menuRect.width < 4 ||
      menuRect.height < 4 ||
      menuRect.left < -1000 ||
      menuRect.top < -1000 ||
      anchorRect.width <= 0 ||
      anchorRect.height <= 0
    ) {
      return false;
    }
    const snapshot = captureMenuToHiddenCanvas(menuEl);
    if (!snapshot) return false;

    const bounds = computeOverlayBounds(menuRect, anchorRect);
    if (bounds.width > 4096 || bounds.height > 4096) return false;

    const host = portalHostRef.current;
    const isModalHost = host && host !== document.body;
    const hostRect = isModalHost ? host.getBoundingClientRect() : null;
    const hostOffsetLeft = hostRect ? hostRect.left : 0;
    const hostOffsetTop = hostRect ? hostRect.top : 0;

    const palette = resolvePixelAccentPalette();
    const tiles = buildPixelTiles(menuRect, anchorRect, bounds, {
      borderRadius: snapshot.borderRadius,
      paletteSize: palette.length,
      inkMask: snapshot.inkMask,
    });
    const gen = ++animGenRef.current;
    activeAnimRef.current = { gen, mode, bounds, hostOffsetLeft, hostOffsetTop, snapshot, tiles, palette };
    setOverlayBounds({
      ...bounds,
      hostLeft: bounds.left - hostOffsetLeft,
      hostTop: bounds.top - hostOffsetTop,
    });
    setAnimSeq((s) => s + 1);
    return true;
  };

  // Synchronous layout lifecycle for open/reopen/close (avoids useEffect vs useLayoutEffect placement race).
  useLayoutEffect(() => {
    const prev = prevStateRef.current;
    const openingFresh = open && anchor && (!prev.open || prev.menuKey !== menuKey || prev.anchor !== anchor);
    const closingNow = !open && prev.open;
    prevStateRef.current = { open, menuKey, anchor };

    if (openingFresh) {
      stopAnim();
      openCycleIdRef.current += 1;
      setMounted(true);
      setOverlayBounds(null);
      setPhase(prefersReducedMotion() ? 'open' : 'opening');
      return;
    }

    if (closingNow && mounted) {
      const wasStillOpening = phaseRef.current === 'opening';
      stopAnim();
      const menuEl = menuRef.current;
      const anchorEl = anchorRef.current;
      // Dismiss an interrupted reveal or unplaced menu immediately instead of flashing a full menu.
      if (
        wasStillOpening ||
        !posRef.current ||
        prefersReducedMotion() ||
        !menuEl ||
        !anchorEl ||
        !launchAnim('close', menuEl, anchorEl)
      ) {
        setPhase('idle');
        setOverlayBounds(null);
        setMounted(false);
        return;
      }
      setPhase('closing');
    }
  }, [open, anchor, menuKey, mounted]);

  // Cleanup animation on unmount
  useEffect(() => () => stopAnim(), []);

  // Measure and place menu cleanly inside its containing host (viewport or owning modal dialog)
  useLayoutEffect(() => {
    if (!open || !mounted || !anchor) return;
    const place = () => {
      const menuEl = menuRef.current;
      if (!menuEl) return;
      const host = portalHostRef.current;
      const isModalHost = host && host !== document.body;
      const hostRect = isModalHost ? host.getBoundingClientRect() : null;
      const containerLeft = hostRect ? hostRect.left : 0;
      const containerTop = hostRect ? hostRect.top : 0;
      const containerW = hostRect ? hostRect.width : window.innerWidth;
      const containerH = hostRect ? hostRect.height : window.innerHeight;
      const pad = 12;

      const a = anchor.getBoundingClientRect();
      const box = (clearanceSelector ? anchor.closest(clearanceSelector)?.getBoundingClientRect() : null) ?? a;
      const measuredW = menuEl.offsetWidth || 220;
      const minWidth = matchAnchorWidth ? Math.round(a.width) : undefined;
      const width = Math.min(Math.max(measuredW, minWidth ?? 0), Math.max(48, containerW - pad * 2));
      const popHeight = menuEl.offsetHeight || 200;

      const rawLeft = (align === 'right' ? a.right - width : a.left) - containerLeft;
      const left = Math.round(Math.max(pad, Math.min(rawLeft, containerW - width - pad)));
      const spaceAbove = Math.floor(box.top - containerTop - 16);
      const spaceBelow = Math.floor(containerTop + containerH - box.bottom - 16);

      const placeAbove =
        preferredPlacement === 'above'
          ? spaceAbove >= 80 || spaceAbove >= spaceBelow
          : preferredPlacement === 'below'
            ? spaceBelow < Math.min(popHeight, 140) && spaceAbove > spaceBelow
            : spaceAbove >= Math.min(popHeight, 160) || spaceAbove >= spaceBelow;

      const cycleId = openCycleIdRef.current;
      const next: PlacedPos = placeAbove
        ? {
            cycleId,
            left,
            bottom: Math.round(containerTop + containerH - box.top + 8),
            maxHeight: Math.max(48, Math.min(390, spaceAbove)),
            minWidth,
          }
        : {
            cycleId,
            left,
            top: Math.round(box.bottom - containerTop + 8),
            maxHeight: Math.max(48, Math.min(390, spaceBelow)),
            minWidth,
          };
      setPos((cur) => (posEqual(cur, next) ? cur : next));
    };

    place();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      place();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, mounted, anchor, menuKey, align, preferredPlacement, clearanceSelector, matchAnchorWidth]);

  // Launch the open reveal once per open cycle, strictly after this cycle's placement commits
  useLayoutEffect(() => {
    const cycleId = openCycleIdRef.current;
    if (!open || !mounted || phase !== 'opening' || !pos || pos.cycleId !== cycleId) return;
    if (openAnimStartedCycleRef.current === cycleId) return;
    openAnimStartedCycleRef.current = cycleId;

    const menuEl = menuRef.current;
    const anchorEl = anchorRef.current;
    if (!menuEl || !anchorEl || prefersReducedMotion() || !launchAnim('open', menuEl, anchorEl)) {
      setPhase('open');
      setOverlayBounds(null);
    }
  }, [open, mounted, phase, pos, menuKey]);

  // Mark closing DOM inert so cached buttons cannot receive keyboard focus during the shatter
  useLayoutEffect(() => {
    const el = menuRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (!el) return;
    el.inert = phase === 'closing';
  }, [phase, mounted]);

  // Drive the overlay <canvas> synchronously on mount so frame 0 sizes & paints with zero 300x150 flash
  useLayoutEffect(() => {
    const anim = activeAnimRef.current;
    const canvas = canvasRef.current;
    if (!anim || !canvas || !overlayBounds) return;

    const { gen, mode, bounds, snapshot, tiles, palette } = anim;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(bounds.width * dpr);
    const bh = Math.round(bounds.height * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      activeAnimRef.current = null;
      setOverlayBounds(null);
      if (mode === 'open') setPhase('open');
      else {
        setPhase('idle');
        setMounted(false);
      }
      return;
    }

    drawPixelMenuFrame({
      ctx,
      overlayWidth: bounds.width,
      overlayHeight: bounds.height,
      dpr,
      snapshot,
      tiles,
      palette,
      mode,
      elapsedMs: 16,
    });

    let startTs: number | null = null;
    const tick = (now: number) => {
      if (gen !== animGenRef.current) return;
      if (startTs === null) startTs = now - 16;
      const done = drawPixelMenuFrame({
        ctx,
        overlayWidth: bounds.width,
        overlayHeight: bounds.height,
        dpr,
        snapshot,
        tiles,
        palette,
        mode,
        elapsedMs: Math.max(0, now - startTs),
      });
      if (done) {
        activeAnimRef.current = null;
        setOverlayBounds(null);
        if (mode === 'open') {
          setPhase('open');
        } else {
          setPhase('idle');
          setMounted(false);
        }
      } else {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (gen === animGenRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [animSeq, overlayBounds]);

  // Outside click and Escape handling while open
  useEffect(() => {
    if (!open || !anchor) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || anchor.contains(target)) return;
      onCloseRef.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current(true);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, anchor]);

  // Focus initial item ONCE per open cycle (supports menu, listbox, and dialog like scene gallery)
  useEffect(() => {
    if (!open || !mounted || !pos) return;
    const cycleId = openCycleIdRef.current;
    if (focusedOpenIdRef.current === cycleId) return;
    focusedOpenIdRef.current = cycleId;

    const root = menuRef.current;
    if (!root) return;
    if (role === 'dialog') {
      const selected = root.querySelector<HTMLElement>('.selected:not([disabled])');
      const firstBtn = root.querySelector<HTMLElement>('button:not([disabled])');
      (selected ?? firstBtn ?? root).focus({ preventScroll: true });
      return;
    }
    const selector =
      role === 'listbox'
        ? '[role="option"]:not([disabled]):not([aria-disabled="true"])'
        : '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])';
    const items = root.querySelectorAll<HTMLElement>(selector);
    const active = root.querySelector<HTMLElement>(
      `${selector}[aria-checked="true"], ${selector}[aria-selected="true"]`,
    );
    (active ?? items?.[0] ?? root)?.focus({ preventScroll: true });
  }, [open, mounted, pos, role]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (role !== 'menu' && role !== 'listbox') return;
    if (e.key === 'Tab') {
      e.preventDefault();
      if (role === 'listbox') {
        onCloseRef.current(false);
        moveFocusRelativeTo(anchorRef.current, e.shiftKey);
      } else {
        onCloseRef.current(true);
      }
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const selector =
      role === 'listbox'
        ? '[role="option"]:not([disabled]):not([aria-disabled="true"])'
        : '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])';
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(selector) ?? []);
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  if (!mounted) return null;

  const isRevealing = phase === 'opening' || phase === 'closing';
  const menuStyle = pos
    ? {
        left: pos.left,
        ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
        maxHeight: pos.maxHeight,
        ...(pos.minWidth !== undefined ? { minWidth: pos.minWidth } : {}),
        opacity: isRevealing ? 0 : 1,
        ...(isRevealing ? { pointerEvents: 'none' as const } : {}),
      }
    : { opacity: 0, pointerEvents: 'none' as const, left: -9999, top: -9999 };

  const portalTarget = portalHostRef.current && portalHostRef.current.isConnected ? portalHostRef.current : document.body;

  return createPortal(
    <>
      <div
        ref={menuRef}
        className={className}
        role={role}
        tabIndex={-1}
        aria-label={label}
        aria-hidden={phase === 'closing' ? true : undefined}
        data-pixel-phase={phase}
        style={menuStyle}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          if (!open || phase === 'closing') return;
          const next = e.relatedTarget as Node | null;
          if (next && !menuRef.current?.contains(next) && !anchorRef.current?.contains(next)) {
            onCloseRef.current(false);
          }
        }}
      >
        {open ? children : cachedChildrenRef.current}
      </div>

      {overlayBounds && (
        <canvas
          ref={canvasRef}
          className="px-menu-canvas"
          aria-hidden="true"
          style={{
            left: overlayBounds.hostLeft,
            top: overlayBounds.hostTop,
            width: overlayBounds.width,
            height: overlayBounds.height,
          }}
        />
      )}
    </>,
    portalTarget,
  );
}

// ---------------------------------------------------------------------------
// Reusable PixelSelect replacing native <select> elements in modals
// ---------------------------------------------------------------------------

export interface PixelSelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface PixelSelectProps<T extends string = string> {
  readonly value: T;
  readonly options: readonly PixelSelectOption<T>[];
  readonly label: string;
  readonly className?: string;
  readonly onChange: (value: T) => void;
}

export function PixelSelect<T extends string = string>({
  value,
  options,
  label,
  className = 'field-input',
  onChange,
}: PixelSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.value === value) ?? options[0];
  const currentLabel = current?.label ?? value;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`${className} px-select-trigger`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${currentLabel}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="px-select-value">{currentLabel}</span>
        <svg
          className={`px-select-chevron${open ? ' is-open' : ''}`}
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <PixelGridPopover
        open={open}
        anchor={btnRef.current}
        menuKey={`select-${label}`}
        label={label}
        role="listbox"
        preferredPlacement="below"
        matchAnchorWidth
        onClose={(returnFocus) => {
          setOpen(false);
          if (returnFocus) btnRef.current?.focus();
        }}
      >
        {options.map((opt) => {
          const selected = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              className={`iv-pop-item${selected ? ' is-selected' : ''}`}
              role="option"
              aria-selected={selected}
              onClick={() => {
                if (opt.value !== value) onChange(opt.value);
                setOpen(false);
                btnRef.current?.focus();
              }}
            >
              <span className="pop-label">{opt.label}</span>
              <span className="pop-right">
                {selected && (
                  <svg className="iv-pop-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </span>
            </button>
          );
        })}
      </PixelGridPopover>
    </>
  );
}
