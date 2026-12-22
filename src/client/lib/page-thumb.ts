export const PAGE_THUMB_HEIGHT = 56;
export const PAGE_THUMB_MIN_WIDTH = 32;
export const PAGE_THUMB_MAX_WIDTH = 112;
export const PAGE_TILE_PADDING = 4;
export const PAGE_LABEL_MIN_WIDTH = 56;

export interface PageThumbLayout {
  thumbWidth: number;
  thumbHeight: number;
  tileWidth: number;
  tileHeight: number;
  labelWidth: number;
}

/**
 * Compute thumbnail, tile, and label dimensions for the bottom Pages strip so
 * each page tile reflects the design's aspect ratio at a consistent row height.
 * Extreme banner ratios are clamped so tiles stay legible and fit the bar.
 */
export function pageThumbLayout(canvasWidth: number, canvasHeight: number): PageThumbLayout {
  const safeW = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1080;
  const safeH = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;
  const ratio = safeW / safeH;
  const thumbHeight = PAGE_THUMB_HEIGHT;
  const thumbWidth = Math.max(
    PAGE_THUMB_MIN_WIDTH,
    Math.min(PAGE_THUMB_MAX_WIDTH, Math.round(thumbHeight * ratio)),
  );
  const tileWidth = thumbWidth + PAGE_TILE_PADDING * 2;
  const tileHeight = thumbHeight + PAGE_TILE_PADDING * 2;
  const labelWidth = Math.max(tileWidth, PAGE_LABEL_MIN_WIDTH);
  return { thumbWidth, thumbHeight, tileWidth, tileHeight, labelWidth };
}
