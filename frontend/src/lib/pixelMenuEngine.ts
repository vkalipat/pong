// 4px pixel-grid dropdown animation engine inspired by @vanjek:
// 1. Draws a rendered menu DOM surface onto a hidden offscreen canvas.
// 2. Cuts it into 4x4px tiles parked beneath the trigger button.
// 3. On open, tiles fly home snapped to a 4px grid and reveal the menu cell by cell.
// 4. On close, tiles shatter from the far edge back underneath the trigger button.

export const PIXEL_TILE_SIZE = 4;
export const PIXEL_OPEN_MS = 460;
export const PIXEL_CLOSE_MS = 380;
export const PIXEL_OVERLAY_PAD = 48;

export interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PixelTile {
  readonly col: number;
  readonly row: number;
  readonly mx: number; // exact menu origin X in overlay CSS px (grid anchor)
  readonly my: number; // exact menu origin Y in overlay CSS px (grid anchor)
  readonly hx: number; // exact home X in overlay CSS px (mx + col * 4)
  readonly hy: number; // exact home Y in overlay CSS px (my + row * 4)
  readonly sx: number; // hidden start X under anchor button snapped to menu's 4px grid
  readonly sy: number; // hidden start Y under anchor button snapped to menu's 4px grid
  readonly arcX: number; // mid-flight lateral scatter in CSS px
  readonly arcY: number; // mid-flight vertical scatter in CSS px
  readonly openDelay: number;
  readonly openFlight: number;
  readonly closeDelay: number;
  readonly closeFlight: number;
  readonly colorIdx: number;
  readonly ink: boolean; // true if this tile contains text, icons, border, or active UI ink
}

export interface PixelOverlayBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const snapToGrid = (v: number, step = PIXEL_TILE_SIZE): number => Math.round(v / step) * step;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

function hash2d(col: number, row: number, salt: number): number {
  let n = Math.imul(col + 37, 374761393) + Math.imul(row + 17, 668265263) + Math.imul(salt + 1, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function insideRoundedRect(x: number, y: number, w: number, h: number, r: number): boolean {
  const rad = Math.min(r, w / 2, h / 2);
  if (rad <= 0) return true;
  if (x < rad && y < rad) return (x - rad) ** 2 + (y - rad) ** 2 <= rad * rad;
  if (x > w - rad && y < rad) return (x - (w - rad)) ** 2 + (y - rad) ** 2 <= rad * rad;
  if (x < rad && y > h - rad) return (x - rad) ** 2 + (y - (h - rad)) ** 2 <= rad * rad;
  if (x > w - rad && y > h - rad) return (x - (w - rad)) ** 2 + (y - (h - rad)) ** 2 <= rad * rad;
  return true;
}

/** Computes the fixed-viewport overlay bounds covering both menu and trigger button plus scatter margin. */
export function computeOverlayBounds(menu: RectBox, anchor: RectBox, pad = PIXEL_OVERLAY_PAD): PixelOverlayBounds {
  const minX = Math.floor(Math.min(menu.left, anchor.left) - pad);
  const minY = Math.floor(Math.min(menu.top, anchor.top) - pad);
  const maxX = Math.ceil(Math.max(menu.left + menu.width, anchor.left + anchor.width) + pad);
  const maxY = Math.ceil(Math.max(menu.top + menu.height, anchor.top + anchor.height) + pad);
  return {
    left: minX,
    top: minY,
    width: Math.max(PIXEL_TILE_SIZE, maxX - minX),
    height: Math.max(PIXEL_TILE_SIZE, maxY - minY),
  };
}

/** Builds the 4px tile set positioned inside the menu and parked underneath the anchor button. */
export function buildPixelTiles(
  menu: RectBox,
  anchor: RectBox,
  overlay: PixelOverlayBounds,
  options: {
    readonly borderRadius?: number;
    readonly paletteSize?: number;
    readonly inkMask?: readonly boolean[];
  } = {},
): PixelTile[] {
  const step = PIXEL_TILE_SIZE;
  const cols = Math.max(1, Math.ceil(menu.width / step));
  const rows = Math.max(1, Math.ceil(menu.height / step));
  const radius = options.borderRadius ?? 8;
  const paletteSize = Math.max(1, options.paletteSize ?? 5);

  const mx = menu.left - overlay.left;
  const my = menu.top - overlay.top;
  const ax = anchor.left - overlay.left;
  const ay = anchor.top - overlay.top;
  const aw = Math.max(step * 2, anchor.width);
  const ah = Math.max(step * 2, anchor.height);

  const menuCenterY = menu.top + menu.height / 2;
  const anchorCenterY = anchor.top + anchor.height / 2;
  const opensAbove = menuCenterY < anchorCenterY;

  const tiles: PixelTile[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const localCx = col * step + step * 0.5;
      const localCy = row * step + step * 0.5;
      if (!insideRoundedRect(localCx, localCy, menu.width, menu.height, radius)) continue;

      const h1 = hash2d(col, row, 1);
      const h2 = hash2d(col, row, 2);
      const h3 = hash2d(col, row, 3);
      const h4 = hash2d(col, row, 4);

      // Anchor the 4px grid to the exact DOM menu origin (mx, my) so settled cells match the DOM with 0px shift.
      const hx = mx + col * step;
      const hy = my + row * step;

      // Hide every tile inside the anchor button rect, snapped to the menu's 4px grid.
      const rawSx = ax + 2 + h1 * Math.max(step, aw - step - 2);
      const rawSy = ay + 2 + h2 * Math.max(step, ah - step - 2);
      const sx = mx + snapToGrid(rawSx - mx, step);
      const sy = my + snapToGrid(rawSy - my, step);

      // Stagger wave radiates outward from the edge closest to the anchor button, with a center-led V shape.
      const dyNorm = rows <= 1 ? 0 : opensAbove ? (rows - 1 - row) / (rows - 1) : row / (rows - 1);
      const dxNorm = cols <= 1 ? 0 : Math.abs((col + 0.5) / cols - 0.5) * 2;
      const openWave = clamp01(dyNorm * 0.62 + dxNorm * 0.22 + h3 * 0.16);
      const openDelay = openWave * (PIXEL_OPEN_MS * 0.48);
      const openFlight = PIXEL_OPEN_MS * 0.52;

      // On close, the farthest edge shatters first and streams back into the trigger button.
      const closeWave = clamp01((1 - dyNorm) * 0.62 + dxNorm * 0.2 + h3 * 0.18);
      const closeDelay = closeWave * (PIXEL_CLOSE_MS * 0.44);
      const closeFlight = PIXEL_CLOSE_MS * 0.56;

      const arcX = (h1 - 0.5) * 48;
      const arcY = (h4 - 0.5) * 20;

      const flatIdx = row * cols + col;
      const ink = options.inkMask ? Boolean(options.inkMask[flatIdx]) : false;

      tiles.push({
        col,
        row,
        mx,
        my,
        hx,
        hy,
        sx,
        sy,
        arcX,
        arcY,
        openDelay,
        openFlight,
        closeDelay,
        closeFlight,
        colorIdx: Math.floor(h4 * paletteSize) % paletteSize,
        ink,
      });
    }
  }
  return tiles;
}

/** Theme-adaptive high-contrast 6-stop palette for 4px pixel flight over light or dark liquid glass. */
export function resolvePixelAccentPalette(): readonly string[] {
  const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  return isLight
    ? ['#0d9488', '#0284c7', '#0f766e', '#2563eb', '#14b8a6', '#18181b']
    : ['#2dd4bf', '#5eead4', '#38bdf8', '#7dd3fc', '#bae6fd', '#f8fafc'];
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export interface MenuSnapshot {
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly borderRadius: number;
  readonly inkMask: readonly boolean[];
}

/** Draws a live menu element onto a hidden offscreen canvas so 4px tiles carry exact menu visuals. */
export function captureMenuToHiddenCanvas(menuEl: HTMLElement): MenuSnapshot | null {
  const menuRect = menuEl.getBoundingClientRect();
  const width = Math.ceil(menuRect.width);
  const height = Math.ceil(menuRect.height);
  if (width < PIXEL_TILE_SIZE || height < PIXEL_TILE_SIZE) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  const cs = getComputedStyle(menuEl);
  const borderRadius = Number.parseFloat(cs.borderTopLeftRadius) || 8;
  const bg =
    cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
      ? cs.backgroundColor
      : isLight
        ? 'rgba(252, 253, 255, 0.94)'
        : 'rgba(12, 15, 19, 0.94)';
  const border = cs.borderColor || (isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.14)');

  // 1. Base frosted glass surface & crisp 1px border
  drawRoundedRectPath(ctx, 0.5, 0.5, width - 1, height - 1, borderRadius);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Clip inner elements to the rounded panel silhouette
  ctx.save();
  drawRoundedRectPath(ctx, 1, 1, width - 2, height - 2, Math.max(0, borderRadius - 1));
  ctx.clip();

  // 2. Hairline separators
  for (const sep of menuEl.querySelectorAll<HTMLElement>('.iv-pop-sep')) {
    const r = sep.getBoundingClientRect();
    if (r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.1)';
    ctx.fillRect(r.left - menuRect.left, r.top - menuRect.top, r.width, Math.max(1, r.height));
  }

  // 3. Highlighted/selected menu rows
  for (const row of menuEl.querySelectorAll<HTMLElement>('.iv-pop-item[aria-checked="true"], .iv-pop-item.is-selected')) {
    const r = row.getBoundingClientRect();
    if (r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    drawRoundedRectPath(ctx, r.left - menuRect.left, r.top - menuRect.top, r.width, r.height, 4);
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.055)';
    ctx.fill();
  }

  // 4. Scene drawer thumbnails (if present)
  for (const thumb of menuEl.querySelectorAll<HTMLElement>('.scene-thumb')) {
    const r = thumb.getBoundingClientRect();
    if (r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    const tx = r.left - menuRect.left;
    const ty = r.top - menuRect.top;
    const img = thumb.querySelector('img');
    ctx.save();
    drawRoundedRectPath(ctx, tx, ty, r.width, r.height, 4);
    ctx.clip();
    if (img?.complete && img.naturalWidth > 0) {
      const scale = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, tx + (r.width - dw) / 2, ty + (r.height - dh) / 2, dw, dh);
    } else {
      const sky = thumb.dataset.sky || '#0d2b36';
      const horizon = thumb.dataset.horizon || '#2dd4bf';
      const grad = ctx.createLinearGradient(tx, ty, tx, ty + r.height);
      grad.addColorStop(0, sky);
      grad.addColorStop(1, horizon);
      ctx.fillStyle = grad;
      ctx.fillRect(tx, ty, r.width, r.height);
    }
    ctx.restore();
    if (thumb.classList.contains('selected')) {
      drawRoundedRectPath(ctx, tx + 0.5, ty + 0.5, r.width - 1, r.height - 1, 4);
      ctx.strokeStyle = '#5eead4';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    const idxEl = thumb.querySelector<HTMLElement>('.scene-thumb-index');
    if (idxEl?.textContent) {
      const ir = idxEl.getBoundingClientRect();
      const ics = getComputedStyle(idxEl);
      ctx.save();
      ctx.font = `${ics.fontWeight || '500'} ${ics.fontSize || '10px'} ${ics.fontFamily || "'Mona Sans', sans-serif"}`;
      ctx.fillStyle = ics.color || '#fafafa';
      ctx.textBaseline = 'middle';
      ctx.fillText(idxEl.textContent, ir.left - menuRect.left, ir.top - menuRect.top + ir.height / 2);
      ctx.restore();
    }
    const usedEl = thumb.querySelector<HTMLElement>('.scene-thumb-used');
    if (usedEl) {
      const ur = usedEl.getBoundingClientRect();
      ctx.beginPath();
      ctx.arc(ur.left - menuRect.left + ur.width / 2, ur.top - menuRect.top + ur.height / 2, Math.max(2, ur.width / 2), 0, Math.PI * 2);
      ctx.fillStyle = getComputedStyle(usedEl).backgroundColor || '#2dd4bf';
      ctx.fill();
    }
  }

  // 5. Labels, headings, and individual effort slider text spans (zero shift on reveal)
  const textEls = menuEl.querySelectorAll<HTMLElement>(
    '.pop-label, .panel-title-wrap, .mono-val, .gb-title-key, .gb-level, .gb-ends span, .gb-rec span',
  );
  for (const el of textEls) {
    const text = el.textContent?.trim();
    if (!text) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    const tcs = getComputedStyle(el);
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.left - menuRect.left - 1, r.top - menuRect.top - 2, r.width + 4, r.height + 4);
    ctx.clip();
    ctx.font = `${tcs.fontWeight || '400'} ${tcs.fontSize || '12px'} ${tcs.fontFamily || "'Mona Sans', sans-serif"}`;
    if ('letterSpacing' in ctx && tcs.letterSpacing && tcs.letterSpacing !== 'normal') {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = tcs.letterSpacing;
    }
    ctx.fillStyle = tcs.color || (isLight ? '#09090b' : 'rgba(244, 244, 245, 0.86)');
    ctx.textBaseline = 'middle';
    ctx.fillText(text, r.left - menuRect.left, r.top - menuRect.top + r.height / 2 + 0.5);
    ctx.restore();
  }

  // 5b. Reasoning effort slider track, stop dots, and glowing thumb (when hosted inside Effort popover)
  for (const track of menuEl.querySelectorAll<HTMLElement>('.gb-track')) {
    const r = track.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    const tx = r.left - menuRect.left;
    const ty = r.top - menuRect.top;
    ctx.save();
    drawRoundedRectPath(ctx, tx, ty, r.width, r.height, 6);
    ctx.fillStyle = 'rgba(10, 14, 20, 0.90)';
    ctx.fill();
    ctx.clip();
    const fillCanvas = track.querySelector<HTMLCanvasElement>('.gb-fill');
    if (fillCanvas && fillCanvas.width > 0 && fillCanvas.height > 0) {
      ctx.drawImage(fillCanvas, tx, ty, r.width, r.height);
    }
    for (const stop of track.querySelectorAll<HTMLElement>('.gb-stop')) {
      const sr = stop.getBoundingClientRect();
      ctx.fillStyle = stop.classList.contains('is-notch') ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.36)';
      ctx.fillRect(sr.left - menuRect.left, sr.top - menuRect.top, Math.max(2, sr.width), Math.max(2, sr.height));
    }
    const thumb = track.querySelector<HTMLElement>('.gb-thumb');
    if (thumb) {
      const tr = thumb.getBoundingClientRect();
      const tcx = tr.left - menuRect.left + tr.width / 2;
      const tcy = tr.top - menuRect.top + tr.height / 2;
      ctx.beginPath();
      ctx.arc(tcx, tcy, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#2dd4bf';
      ctx.fill();
    }
    ctx.restore();
    drawRoundedRectPath(ctx, tx + 0.5, ty + 0.5, r.width - 1, r.height - 1, 6);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 6. Toggle switches
  for (const sw of menuEl.querySelectorAll<HTMLElement>('.iv-switch')) {
    const r = sw.getBoundingClientRect();
    if (r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    const sx = r.left - menuRect.left;
    const sy = r.top - menuRect.top;
    const isOn = sw.classList.contains('on');
    drawRoundedRectPath(ctx, sx, sy, r.width, r.height, r.height / 2);
    ctx.fillStyle = isOn ? '#0d9488' : (isLight ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)');
    ctx.fill();
    const knobR = Math.max(3, (r.height - 4) / 2);
    const kx = isOn ? sx + r.width - 2 - knobR : sx + 2 + knobR;
    const ky = sy + r.height / 2;
    ctx.beginPath();
    ctx.arc(kx, ky, knobR, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }

  // 7. Checkmarks
  for (const chk of menuEl.querySelectorAll<Element>('.iv-pop-check')) {
    const r = chk.getBoundingClientRect();
    if (r.bottom < menuRect.top || r.top > menuRect.bottom) continue;
    const cx = r.left - menuRect.left;
    const cy = r.top - menuRect.top;
    ctx.save();
    ctx.strokeStyle = isLight ? '#0d9488' : '#5eead4';
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + r.width * 0.18, cy + r.height * 0.52);
    ctx.lineTo(cx + r.width * 0.42, cy + r.height * 0.76);
    ctx.lineTo(cx + r.width * 0.84, cy + r.height * 0.28);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();

  // Compute ink mask so tiles containing text, toggles, or borders carry crisp pixel sparks
  const cols = Math.max(1, Math.ceil(width / PIXEL_TILE_SIZE));
  const rows = Math.max(1, Math.ceil(height / PIXEL_TILE_SIZE));
  const inkMask = new Array<boolean>(cols * rows).fill(false);
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const stride = canvas.width * 4;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const px = Math.min(canvas.width - 1, Math.round((col * PIXEL_TILE_SIZE + 2) * dpr));
        const py = Math.min(canvas.height - 1, Math.round((row * PIXEL_TILE_SIZE + 2) * dpr));
        const i = py * stride + px * 4;
        const lum = 0.299 * imgData[i]! + 0.587 * imgData[i + 1]! + 0.114 * imgData[i + 2]!;
        if (isLight ? lum < 210 : lum > 46) inkMask[row * cols + col] = true;
      }
    }
  } catch {
    // Tainted canvas fallback (should never happen for same-origin assets)
  }

  return { canvas, width, height, dpr, borderRadius, inkMask };
}

export interface DrawPixelFrameArgs {
  readonly ctx: CanvasRenderingContext2D;
  readonly overlayWidth: number;
  readonly overlayHeight: number;
  readonly dpr: number;
  readonly snapshot: MenuSnapshot;
  readonly tiles: readonly PixelTile[];
  readonly palette: readonly string[];
  readonly mode: 'open' | 'close';
  readonly elapsedMs: number;
}

/** Renders one animation frame of 4px tiles moving along a 4px grid. Returns true when complete. */
export function drawPixelMenuFrame({
  ctx,
  overlayWidth,
  overlayHeight,
  dpr,
  snapshot,
  tiles,
  palette,
  mode,
  elapsedMs,
}: DrawPixelFrameArgs): boolean {
  const step = PIXEL_TILE_SIZE;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, overlayWidth, overlayHeight);
  ctx.imageSmoothingEnabled = false;

  const srcStep = step * snapshot.dpr;
  let allDone = true;

  for (let i = 0; i < tiles.length; i += 1) {
    const t = tiles[i]!;
    if (mode === 'open') {
      const p = clamp01((elapsedMs - t.openDelay) / t.openFlight);
      if (p < 1) allDone = false;
      if (p <= 0) continue; // Still hidden under trigger button

      if (p >= 1) {
        // Landed: stamp exact 4x4 cell from the hidden menu canvas, revealing the menu cell by cell.
        ctx.globalAlpha = 1;
        ctx.drawImage(
          snapshot.canvas,
          t.col * srcStep,
          t.row * srcStep,
          srcStep,
          srcStep,
          t.hx,
          t.hy,
          step,
          step,
        );
        continue;
      }

      // In flight along strict 4px grid anchored at (t.mx, t.my) with luminous pixel glint
      const ease = 1 - (1 - p) ** 3;
      const scatter = Math.sin(p * Math.PI);
      const gx = t.mx + snapToGrid(t.sx + (t.hx - t.sx) * ease + t.arcX * scatter - t.mx, step);
      const gy = t.my + snapToGrid(t.sy + (t.hy - t.sy) * ease + t.arcY * scatter - t.my, step);

      if (p < 0.72) {
        ctx.globalAlpha = t.ink ? 1 : 0.78 + 0.2 * p;
        ctx.fillStyle = t.ink && p > 0.25 ? '#ffffff' : (palette[t.colorIdx] ?? '#5eead4');
        ctx.fillRect(gx, gy, step - 0.5, step - 0.5);
      } else {
        // Lock-in blend: real tile + crisp fading pixel spark
        const settle = (p - 0.72) / 0.28;
        ctx.globalAlpha = 0.9 + 0.1 * settle;
        ctx.drawImage(
          snapshot.canvas,
          t.col * srcStep,
          t.row * srcStep,
          srcStep,
          srcStep,
          gx,
          gy,
          step,
          step,
        );
        ctx.globalAlpha = (1 - settle) * (t.ink ? 0.88 : 0.6);
        ctx.fillStyle = palette[t.colorIdx] ?? '#5eead4';
        ctx.fillRect(gx, gy, step - 0.5, step - 0.5);
      }
    } else {
      const p = clamp01((elapsedMs - t.closeDelay) / t.closeFlight);
      if (p < 1) allDone = false;
      if (p >= 1) continue; // Returned under trigger button

      if (p <= 0) {
        // Not peeled away yet: hold crisp menu cell
        ctx.globalAlpha = 1;
        ctx.drawImage(
          snapshot.canvas,
          t.col * srcStep,
          t.row * srcStep,
          srcStep,
          srcStep,
          t.hx,
          t.hy,
          step,
          step,
        );
        continue;
      }

      // Shatter into bright luminous 4px pixels and fly back under the anchor button
      const ease = p * p * (3 - 2 * p);
      const scatter = Math.sin(p * Math.PI);
      const gx = t.mx + snapToGrid(t.hx + (t.sx - t.hx) * ease + t.arcX * 1.25 * scatter - t.mx, step);
      const gy = t.my + snapToGrid(t.hy + (t.sy - t.hy) * ease + t.arcY * 1.25 * scatter - t.my, step);
      const fadeOut = p > 0.84 ? (1 - p) / 0.16 : 1;

      ctx.globalAlpha = (t.ink ? 1 : 0.9) * fadeOut;
      ctx.fillStyle = t.ink && p < 0.35 ? '#ffffff' : (palette[t.colorIdx] ?? '#38bdf8');
      ctx.fillRect(gx, gy, step - 0.5, step - 0.5);
    }
  }

  ctx.globalAlpha = 1;
  return allDone;
}
