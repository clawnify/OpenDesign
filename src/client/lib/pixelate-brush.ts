/**
 * Pure math and offscreen-canvas compositing for the image pixelate brush.
 *
 * The brush paints in canvas space over a selected FabricImage, mapping each
 * pointer position through the inverse of the image's transform matrix into
 * the image's own pixel coordinates. That automatically honours position,
 * scale, rotation, skew, flips, and crop.
 */

export type BrushMode = "pixelate" | "restore";

export interface Point2D {
  x: number;
  y: number;
}

export interface BrushStroke {
  mode: BrushMode;
  /** Brush diameter in image pixels (already scaled from canvas pixels). */
  size: number;
  points: Point2D[];
}

export interface PixelGrid {
  width: number;
  height: number;
}

/** Longest edge for the offscreen stroke mask canvas. Keeps painting smooth
 *  even on 12 MP photos without allocating a huge intermediate buffer. */
export const MAX_MASK_EDGE = 1024;

export const DEFAULT_BRUSH_SIZE = 48;
export const MIN_BRUSH_SIZE = 10;
export const MAX_BRUSH_SIZE = 200;

export const DEFAULT_PIXEL_SIZE = 16;
export const MIN_PIXEL_SIZE = 4;
export const MAX_PIXEL_SIZE = 48;

/**
 * Invert a 2D affine transform matrix [a, b, c, d, e, f].
 * Returns null for a degenerate (zero-area) transform.
 */
export function invertMatrix(m: readonly number[]): [number, number, number, number, number, number] | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
  return [
    d / det,
    -b / det,
    -c / det,
    a / det,
    (c * f - d * e) / det,
    (b * e - a * f) / det,
  ];
}

/**
 * Map a point in Fabric canvas scene coordinates into image pixel coordinates
 * `[0..width] × [0..height]`, given the image's centre-based transform matrix.
 */
export function canvasPointToImagePoint(
  point: Point2D,
  matrix: readonly number[],
  width: number,
  height: number,
): Point2D | null {
  const inv = invertMatrix(matrix);
  if (!inv) return null;
  const [a, b, c, d, e, f] = inv;
  const lx = a * point.x + c * point.y + e;
  const ly = b * point.x + d * point.y + f;
  return {
    x: lx + width / 2,
    y: ly + height / 2,
  };
}

/**
 * Average scale factor of a 2D affine matrix [a, b, c, d, e, f].
 * Used to keep brush size and mosaic block size visually consistent in canvas
 * pixels regardless of the underlying image's native resolution.
 */
export function matrixAverageScale(matrix: readonly number[]): number {
  const [a, b, c, d] = matrix;
  const sx = Math.hypot(a, b);
  const sy = Math.hypot(c, d);
  const avg = (sx + sy) / 2;
  return Number.isFinite(avg) && avg > 1e-6 ? avg : 1;
}

/**
 * Convert a brush diameter in canvas pixels into image pixels.
 */
export function brushSizeInImagePixels(canvasBrushSize: number, matrix: readonly number[]): number {
  return Math.max(1, canvasBrushSize / matrixAverageScale(matrix));
}

/**
 * Compute the downsampled grid size for the mosaic pass.
 * `pixelSize` is the desired visual block size in canvas pixels; dividing by
 * the image's on-canvas scale keeps a "16px" block looking 16px wide on the
 * design whether the photo is 4000px scaled down or 300px scaled up.
 */
export function pixelGridDimensions(
  imageWidth: number,
  imageHeight: number,
  pixelSize: number,
  matrix: readonly number[],
): PixelGrid {
  const safeW = Math.max(1, Math.round(imageWidth));
  const safeH = Math.max(1, Math.round(imageHeight));
  const blockInImagePx = Math.max(2, pixelSize / matrixAverageScale(matrix));
  return {
    width: Math.max(1, Math.min(safeW, Math.round(safeW / blockInImagePx))),
    height: Math.max(1, Math.min(safeH, Math.round(safeH / blockInImagePx))),
  };
}

/**
 * Dimensions of the offscreen mask canvas, capped at MAX_MASK_EDGE on its
 * longest side while preserving aspect ratio.
 */
export function maskDimensions(imageWidth: number, imageHeight: number): { width: number; height: number; scale: number } {
  const longest = Math.max(imageWidth, imageHeight, 1);
  const scale = Math.min(1, MAX_MASK_EDGE / longest);
  return {
    width: Math.max(1, Math.round(imageWidth * scale)),
    height: Math.max(1, Math.round(imageHeight * scale)),
    scale,
  };
}

/**
 * Returns true if the stroke list contains at least one pixelate stroke
 * (so Apply has something to bake).
 */
export function hasPixelateStrokes(strokes: readonly BrushStroke[]): boolean {
  return strokes.some((s) => s.mode === "pixelate" && s.points.length > 0);
}

/**
 * Render one stroke onto a mask 2D context.
 * Pixelate strokes paint opaque alpha; restore strokes erase alpha.
 */
export function drawStrokeOnMask(
  ctx: CanvasRenderingContext2D,
  stroke: BrushStroke,
  maskScale: number,
): void {
  if (stroke.points.length === 0) return;
  const diameter = Math.max(1, stroke.size * maskScale);
  ctx.save();
  ctx.globalCompositeOperation = stroke.mode === "pixelate" ? "source-over" : "destination-out";
  ctx.strokeStyle = "#000000";
  ctx.fillStyle = "#000000";
  ctx.lineWidth = diameter;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    ctx.beginPath();
    ctx.arc(p.x * maskScale, p.y * maskScale, diameter / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x * maskScale, stroke.points[0].y * maskScale);
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo(stroke.points[i].x * maskScale, stroke.points[i].y * maskScale);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Rebuild the entire mask canvas from a list of strokes (used after undo/clear).
 */
export function replayStrokesOnMask(
  maskCanvas: HTMLCanvasElement,
  strokes: readonly BrushStroke[],
  maskScale: number,
): void {
  const ctx = maskCanvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  for (const stroke of strokes) {
    drawStrokeOnMask(ctx, stroke, maskScale);
  }
}

/**
 * Render the downsampled mosaic buffer for the cropped source image.
 */
export function buildMosaicBuffer(
  source: CanvasImageSource,
  cropX: number,
  cropY: number,
  width: number,
  height: number,
  grid: PixelGrid,
): HTMLCanvasElement {
  const tiny = document.createElement("canvas");
  tiny.width = grid.width;
  tiny.height = grid.height;
  const ctx = tiny.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  ctx.drawImage(source, cropX, cropY, width, height, 0, 0, grid.width, grid.height);
  return tiny;
}

/**
 * Composite the pixelated mosaic (masked by `maskCanvas`) over the original
 * cropped image onto `previewCanvas`.
 */
export function compositePixelatedPreview(
  previewCanvas: HTMLCanvasElement,
  source: CanvasImageSource,
  cropX: number,
  cropY: number,
  width: number,
  height: number,
  mosaicBuffer: HTMLCanvasElement,
  maskCanvas: HTMLCanvasElement,
): void {
  const ctx = previewCanvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, width, height);

  // 1. Fill with crisp nearest-neighbour upscaled mosaic
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(mosaicBuffer, 0, 0, mosaicBuffer.width, mosaicBuffer.height, 0, 0, width, height);

  // 2. Keep only the painted regions
  ctx.globalCompositeOperation = "destination-in";
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(maskCanvas, 0, 0, maskCanvas.width, maskCanvas.height, 0, 0, width, height);

  // 3. Draw the untouched original image everywhere outside the mask
  ctx.globalCompositeOperation = "destination-over";
  ctx.drawImage(source, cropX, cropY, width, height, 0, 0, width, height);
  ctx.restore();
}
