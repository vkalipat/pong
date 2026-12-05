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

interface ActiveAnim {
  readonly gen: number;
  readonly mode: 'open' | 'close';
  readonly bounds: PixelOverlayBounds;
  readonly snapshot: MenuSnapshot;
  readonly tiles: readonly PixelTile[];
  readonly palette: readonly string[];
}

type AnimPhase = 'idle' | 'opening' | 'open' | 'closing';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
  readonly minWidth?: number;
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
  const [overlayBounds, setOverlayBounds] = useState<PixelOverlayBounds | null>(null);

  const menuRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const anchorRef = useRef<HTMLElement | null>(anchor);
  if (anchor) anchorRef.current = anchor;

  // Keep latest children rendered during the 310ms close shatter
  const cachedChildrenRef = useRef<ReactNode>(children);
  if (open) cachedChildrenRef.current = children;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const animGenRef = useRef(0);
  const rafRef = useRef(0);
  const prevOpenRef = useRef(false);
  const activeAnimRef = useRef<ActiveAnim | null>(null);
  const [animSeq, setAnimSeq] = useState(0);

  const stopAnim = () => {
    animGenRef.current += 1;
    activeAnimRef.current = null;
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  };

  const launchAnim = (mode: 'open' | 'close', menuEl: HTMLElement, anchorEl: HTMLElement): boolean => {
    const snapshot = captureMenuToHiddenCanvas(menuEl);
    if (!snapshot) return false;
    const menuRect = menuEl.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    const bounds = computeOverlayBounds(menuRect, anchorRect);
    const palette = resolvePixelAccentPalette();
    const tiles = buildPixelTiles(menuRect, anchorRect, bounds, {
      borderRadius: snapshot.borderRadius,
      paletteSize: palette.length,
      inkMask: snapshot.inkMask,
    });
    const gen = ++animGenRef.current;
    activeAnimRef.current = { gen, mode, bounds, snapshot, tiles, palette };
    setOverlayBounds(bounds);
    setAnimSeq((s) => s + 1);
    return true;
  };

  // Start / cancel animations when `open` or `menuKey` changes
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && anchor) {
      stopAnim();
      setMounted(true);
      setPos(null);
      setPhase(prefersReducedMotion() ? 'open' : 'opening');
      return;
    }

    if (!open && wasOpen && mounted) {
      stopAnim();
      const menuEl = menuRef.current;
      const anchorEl = anchorRef.current;
      if (prefersReducedMotion() || !menuEl || !anchorEl || !launchAnim('close', menuEl, anchorEl)) {
        setPhase('idle');
        setOverlayBounds(null);
        setMounted(false);
        return;
      }
      setPhase('closing');
    }
  }, [open, anchor, menuKey]);

  // Cleanup animation on unmount
  useEffect(() => () => stopAnim(), []);

  // Measure and place menu cleanly inside viewport while open
  useLayoutEffect(() => {
    if (!open || !mounted || !anchor) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const box = (clearanceSelector ? anchor.closest(clearanceSelector)?.getBoundingClientRect() : null) ?? a;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const measuredW = menuRef.current?.offsetWidth ?? 220;
      const minWidth = matchAnchorWidth ? Math.round(a.width) : undefined;
      const width = Math.min(Math.max(measuredW, minWidth ?? 0), vw - 24);
      const popHeight = menuRef.current?.offsetHeight ?? 200;
      const rawLeft = align === 'right' ? a.right - width : a.left;
      const left = Math.max(12, Math.min(rawLeft, vw - width - 12));
      const spaceAbove = box.top - 16;
      const spaceBelow = vh - box.bottom - 16;

      const placeAbove =
        preferredPlacement === 'above'
          ? spaceAbove >= 110 || spaceAbove >= spaceBelow
          : preferredPlacement === 'below'
            ? spaceBelow < Math.min(popHeight, 160) && spaceAbove > spaceBelow
            : spaceAbove >= Math.min(popHeight, 180) || spaceAbove >= spaceBelow;

      if (placeAbove) {
        setPos({ left, bottom: vh - box.top + 8, maxHeight: Math.max(120, Math.min(390, spaceAbove)), minWidth });
      } else {
        setPos({ left, top: box.bottom + 8, maxHeight: Math.max(120, Math.min(390, spaceBelow)), minWidth });
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, mounted, anchor, menuKey, align, preferredPlacement, clearanceSelector, matchAnchorWidth]);

  // Prepare hidden-canvas snapshot once the opening menu has its measured position
  useLayoutEffect(() => {
    if (!open || !mounted || phase !== 'opening' || !pos) return;
    const menuEl = menuRef.current;
    const anchorEl = anchorRef.current;
    if (!menuEl || !anchorEl || prefersReducedMotion() || !launchAnim('open', menuEl, anchorEl)) {
      setPhase('open');
      setOverlayBounds(null);
    }
  }, [open, mounted, phase, pos, menuKey]);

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
      if (mode === 'open') setPhase('open');
      else {
        setPhase('idle');
        setMounted(false);
      }
      setOverlayBounds(null);
      return;
    }

    // Paint initial frame synchronously before browser commit (no blank/300x150 frame).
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

  // Focus active item when menu opens
  useEffect(() => {
    if (!open || !mounted || !pos) return;
    if (role !== 'menu' && role !== 'listbox') return;
    const selector = role === 'listbox' ? '[role="option"]' : '[role^="menuitem"]';
    const items = menuRef.current?.querySelectorAll<HTMLElement>(selector);
    const active = menuRef.current?.querySelector<HTMLElement>(
      `${selector}[aria-checked="true"], ${selector}[aria-selected="true"]`,
    );
    (active ?? items?.[0] ?? menuRef.current)?.focus({ preventScroll: true });
  }, [open, mounted, pos, menuKey, role]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (role !== 'menu' && role !== 'listbox') return;
    if (e.key === 'Tab') {
      e.preventDefault();
      onCloseRef.current(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const selector = role === 'listbox' ? '[role="option"]' : '[role^="menuitem"]';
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
        ...(isRevealing ? { opacity: 0 } : { opacity: 1 }),
        ...(phase === 'closing' ? { pointerEvents: 'none' as const } : {}),
      }
    : { opacity: 0, pointerEvents: 'none' as const, left: -9999, top: -9999 };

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
            left: overlayBounds.left,
            top: overlayBounds.top,
            width: overlayBounds.width,
            height: overlayBounds.height,
          }}
        />
      )}
    </>,
    document.body,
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

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`${className} px-select-trigger`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="px-select-value">{current?.label ?? value}</span>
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
                onChange(opt.value);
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
