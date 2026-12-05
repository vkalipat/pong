import { describe, expect, it } from 'vitest';
import {
  PIXEL_CLOSE_MS,
  PIXEL_OPEN_MS,
  PIXEL_TILE_SIZE,
  buildPixelTiles,
  computeOverlayBounds,
  snapToGrid,
} from './pixelMenuEngine';

describe('pixelMenuEngine', () => {
  const anchor = { left: 200, top: 600, width: 88, height: 28 };
  const menuAbove = { left: 200, top: 340, width: 224, height: 248 };
  const menuBelow = { left: 200, top: 636, width: 224, height: 200 };

  it('snaps coordinates onto the 4px grid', () => {
    expect(snapToGrid(0)).toBe(0);
    expect(snapToGrid(5.9)).toBe(4);
    expect(snapToGrid(6.1)).toBe(8);
    expect(snapToGrid(19)).toBe(20);
  });

  it('parks every 4px tile underneath the anchor button on the 4px grid', () => {
    const overlay = computeOverlayBounds(menuAbove, anchor);
    const tiles = buildPixelTiles(menuAbove, anchor, overlay, { borderRadius: 8 });
    expect(tiles.length).toBeGreaterThan(2000);

    const ax = anchor.left - overlay.left;
    const ay = anchor.top - overlay.top;
    for (const t of tiles) {
      expect(t.sx % PIXEL_TILE_SIZE).toBe(0);
      expect(t.sy % PIXEL_TILE_SIZE).toBe(0);
      expect(t.hx % PIXEL_TILE_SIZE).toBe(0);
      expect(t.hy % PIXEL_TILE_SIZE).toBe(0);
      expect(t.sx).toBeGreaterThanOrEqual(ax - PIXEL_TILE_SIZE);
      expect(t.sx).toBeLessThanOrEqual(ax + anchor.width + PIXEL_TILE_SIZE);
      expect(t.sy).toBeGreaterThanOrEqual(ay - PIXEL_TILE_SIZE);
      expect(t.sy).toBeLessThanOrEqual(ay + anchor.height + PIXEL_TILE_SIZE);
      expect(t.openDelay + t.openFlight).toBeLessThanOrEqual(PIXEL_OPEN_MS + 1);
      expect(t.closeDelay + t.closeFlight).toBeLessThanOrEqual(PIXEL_CLOSE_MS + 1);
    }
  });

  it('launches rows closest to the anchor button first for both upward and downward menus', () => {
    const overlayUp = computeOverlayBounds(menuAbove, anchor);
    const upTiles = buildPixelTiles(menuAbove, anchor, overlayUp);
    const topRowUp = upTiles.filter((t) => t.row === 1);
    const botRowUp = upTiles.filter((t) => t.row === 60);
    const avg = (xs: typeof upTiles, key: 'openDelay' | 'closeDelay') =>
      xs.reduce((s, x) => s + x[key], 0) / xs.length;

    // Menu opens above button -> bottom row is nearest button -> opens earlier, closes later
    expect(avg(botRowUp, 'openDelay')).toBeLessThan(avg(topRowUp, 'openDelay'));
    expect(avg(topRowUp, 'closeDelay')).toBeLessThan(avg(botRowUp, 'closeDelay'));

    const overlayDown = computeOverlayBounds(menuBelow, anchor);
    const downTiles = buildPixelTiles(menuBelow, anchor, overlayDown);
    const topRowDown = downTiles.filter((t) => t.row === 1);
    const botRowDown = downTiles.filter((t) => t.row === 48);

    // Menu opens below button -> top row is nearest button -> opens earlier, closes later
    expect(avg(topRowDown, 'openDelay')).toBeLessThan(avg(botRowDown, 'openDelay'));
    expect(avg(botRowDown, 'closeDelay')).toBeLessThan(avg(topRowDown, 'closeDelay'));
  });
});
