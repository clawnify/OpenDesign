/**
 * Non-destructive interactive cropping for FabricImage.
 *
 * Stores the crop directly in Fabric's native `cropX`, `cropY`, `width`, and
 * `height` fields so cropped images serialize cleanly, remain re-croppable
 * later, and work across exports, server renders, collaboration, and the
 * pixelate brush without re-encoding or uploading new files.
 */

import * as fabric from "fabric";
import { controlScaleForZoom } from "./image-controls";

export type ResizeControlKey = "ml" | "mr" | "mt" | "mb" | "tl" | "tr" | "bl" | "br";

export interface CropBox {
  cropX: number;
  cropY: number;
  width: number;
  height: number;
}

export interface CroppableImageLike {
  cropX?: number;
  cropY?: number;
  width?: number;
  height?: number;
  set: (props: Record<string, unknown>) => unknown;
  getCenterPoint: () => fabric.Point;
  setPositionByOrigin: (pos: fabric.Point, originX: fabric.TOriginX, originY: fabric.TOriginY) => unknown;
}

/**
 * Temporarily restore an image's pre-crop geometry while executing `fn` (e.g.
 * `canvas.toJSON()`), then reinstate the live in-progress crop in `finally`.
 * Guarantees autosave and undo snapshots never leak an uncommitted crop.
 */
export function withRestoredCrop<T>(
  image: CroppableImageLike,
  origCrop: CropBox,
  origCenter: fabric.Point,
  naturalSize: { width: number; height: number },
  fn: () => T,
): T {
  const liveCrop: CropBox = {
    cropX: image.cropX || 0,
    cropY: image.cropY || 0,
    width: image.width || naturalSize.width,
    height: image.height || naturalSize.height,
  };
  const liveCenter = image.getCenterPoint();
  image.set({ cropX: origCrop.cropX, cropY: origCrop.cropY, width: origCrop.width, height: origCrop.height });
  image.setPositionByOrigin(origCenter, "center", "center");
  try {
    return fn();
  } finally {
    image.set({ cropX: liveCrop.cropX, cropY: liveCrop.cropY, width: liveCrop.width, height: liveCrop.height });
    image.setPositionByOrigin(liveCenter, "center", "center");
  }
}

export interface TapRecord {
  target: unknown;
  corner: string;
  time: number;
}

export const MIN_CROP_PX = 16;
export const DOUBLE_TAP_MS = 400;

const RESIZE_CONTROL_KEYS = new Set<string>(["ml", "mr", "mt", "mb", "tl", "tr", "bl", "br"]);

export function isResizeControlKey(key: string | undefined | null): key is ResizeControlKey {
  return Boolean(key && RESIZE_CONTROL_KEYS.has(key));
}

/**
 * Detect a double-tap / double-click on a resize handle of the same image.
 */
export function isDoubleTapOnResizeHandle(
  previous: TapRecord | null,
  current: TapRecord,
  thresholdMs = DOUBLE_TAP_MS,
): boolean {
  if (!previous) return false;
  if (previous.target !== current.target) return false;
  if (!isResizeControlKey(previous.corner) || !isResizeControlKey(current.corner)) return false;
  const dt = current.time - previous.time;
  return dt >= 0 && dt <= thresholdMs;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export interface CropDragInput {
  corner: ResizeControlKey;
  naturalWidth: number;
  naturalHeight: number;
  crop: CropBox;
  /** Pointer position in natural image pixels [0..naturalWidth] × [0..naturalHeight]. */
  imagePoint: { x: number; y: number };
  flipX?: boolean;
  flipY?: boolean;
  minSize?: number;
}

/**
 * Compute the updated crop box when dragging any edge or corner handle.
 * Maps visual handles through `flipX` / `flipY` so the handle under the cursor
 * always moves the matching visual edge even on flipped images.
 */
export function computeCropBoxDrag({
  corner,
  naturalWidth,
  naturalHeight,
  crop,
  imagePoint,
  flipX = false,
  flipY = false,
  minSize = MIN_CROP_PX,
}: CropDragInput): CropBox {
  const minW = Math.min(minSize, naturalWidth);
  const minH = Math.min(minSize, naturalHeight);

  let left = clamp(crop.cropX, 0, Math.max(0, naturalWidth - minW));
  let top = clamp(crop.cropY, 0, Math.max(0, naturalHeight - minH));
  let right = clamp(crop.cropX + crop.width, left + minW, naturalWidth);
  let bottom = clamp(crop.cropY + crop.height, top + minH, naturalHeight);

  const rawLeft = corner === "ml" || corner === "tl" || corner === "bl";
  const rawRight = corner === "mr" || corner === "tr" || corner === "br";
  const rawTop = corner === "mt" || corner === "tl" || corner === "tr";
  const rawBottom = corner === "mb" || corner === "bl" || corner === "br";

  const moveLeft = flipX ? rawRight : rawLeft;
  const moveRight = flipX ? rawLeft : rawRight;
  const moveTop = flipY ? rawBottom : rawTop;
  const moveBottom = flipY ? rawTop : rawBottom;

  if (moveLeft) left = clamp(imagePoint.x, 0, right - minW);
  if (moveRight) right = clamp(imagePoint.x, left + minW, naturalWidth);
  if (moveTop) top = clamp(imagePoint.y, 0, bottom - minH);
  if (moveBottom) bottom = clamp(imagePoint.y, top + minH, naturalHeight);

  return {
    cropX: left,
    cropY: top,
    width: Math.max(minW, right - left),
    height: Math.max(minH, bottom - top),
  };
}

/**
 * Compute the new canvas center point for a cropped FabricImage so the
 * underlying full photo stays completely stationary when edges move.
 * `matrix` is `image.calcTransformMatrix()` BEFORE applying `nextCrop`.
 */
export function cropBoxCanvasCenter(
  prevCrop: CropBox,
  nextCrop: CropBox,
  matrix: readonly number[],
): { x: number; y: number } {
  const dlx = (nextCrop.cropX + nextCrop.width / 2) - (prevCrop.cropX + prevCrop.width / 2);
  const dly = (nextCrop.cropY + nextCrop.height / 2) - (prevCrop.cropY + prevCrop.height / 2);
  const [a, b, c, d, e, f] = matrix;
  return {
    x: a * dlx + c * dly + e,
    y: b * dlx + d * dly + f,
  };
}

function renderCropCornerBracket(
  corner: "tl" | "tr" | "bl" | "br",
  getZoom: () => number,
) {
  const sx = corner === "tl" || corner === "bl" ? 1 : -1;
  const sy = corner === "tl" || corner === "tr" ? 1 : -1;
  return (
    ctx: CanvasRenderingContext2D,
    left: number,
    top: number,
    _styleOverride: unknown,
    fabricObject: fabric.FabricObject,
  ) => {
    const inv = controlScaleForZoom(getZoom());
    const arm = 18;
    const thickness = 4.5;
    ctx.save();
    ctx.translate(left, top);
    ctx.rotate(fabric.util.degreesToRadians(fabricObject.getTotalAngle()));
    ctx.scale(inv * sx, inv * sy);

    ctx.beginPath();
    ctx.moveTo(arm, 0);
    ctx.lineTo(0, 0);
    ctx.lineTo(0, arm);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Dark halo + bright white bracket for crisp visibility on any photo
    ctx.lineWidth = thickness + 2.5;
    ctx.strokeStyle = "rgba(16, 15, 14, 0.78)";
    ctx.stroke();

    ctx.lineWidth = thickness;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();
  };
}

function renderCropEdgeBar(horizontal: boolean, getZoom: () => number) {
  return (
    ctx: CanvasRenderingContext2D,
    left: number,
    top: number,
    _styleOverride: unknown,
    fabricObject: fabric.FabricObject,
  ) => {
    const inv = controlScaleForZoom(getZoom());
    const w = horizontal ? 28 : 5;
    const h = horizontal ? 5 : 28;
    ctx.save();
    ctx.translate(left, top);
    ctx.rotate(fabric.util.degreesToRadians(fabricObject.getTotalAngle()));
    ctx.scale(inv, inv);

    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, 2.5);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "rgba(16, 15, 14, 0.78)";
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };
}

const CROP_POSITIONS: Record<ResizeControlKey, { x: number; y: number }> = {
  tl: { x: -0.5, y: -0.5 },
  tr: { x: 0.5, y: -0.5 },
  bl: { x: -0.5, y: 0.5 },
  br: { x: 0.5, y: 0.5 },
  ml: { x: -0.5, y: 0 },
  mr: { x: 0.5, y: 0 },
  mt: { x: 0, y: -0.5 },
  mb: { x: 0, y: 0.5 },
};

/**
 * Create the 8 edge & corner crop controls for a FabricImage in crop mode.
 */
export function createCropControls(
  naturalWidth: number,
  naturalHeight: number,
  getZoom: () => number,
  onCropChange: () => void,
): Record<string, fabric.Control> {
  const controls: Record<string, fabric.Control> = {};

  for (const key of Object.keys(CROP_POSITIONS) as ResizeControlKey[]) {
    const pos = CROP_POSITIONS[key];
    const isCorner = key === "tl" || key === "tr" || key === "bl" || key === "br";
    const isHorizontalEdge = key === "mt" || key === "mb";

    const actionHandler: fabric.TransformActionHandler = (_eventData, transform, x, y) => {
      const target = transform.target;
      if (!(target instanceof fabric.FabricImage)) return false;

      const matrix = target.calcTransformMatrix();
      const inv = fabric.util.invertTransform(matrix);
      const local = new fabric.Point(x, y).transform(inv);

      const prevCrop: CropBox = {
        cropX: target.cropX || 0,
        cropY: target.cropY || 0,
        width: target.width || naturalWidth,
        height: target.height || naturalHeight,
      };
      const imagePoint = {
        x: prevCrop.cropX + prevCrop.width / 2 + local.x,
        y: prevCrop.cropY + prevCrop.height / 2 + local.y,
      };

      const nextCrop = computeCropBoxDrag({
        corner: key,
        naturalWidth,
        naturalHeight,
        crop: prevCrop,
        imagePoint,
        flipX: Boolean(target.flipX),
        flipY: Boolean(target.flipY),
      });

      if (
        Math.abs(nextCrop.cropX - prevCrop.cropX) < 1e-3 &&
        Math.abs(nextCrop.cropY - prevCrop.cropY) < 1e-3 &&
        Math.abs(nextCrop.width - prevCrop.width) < 1e-3 &&
        Math.abs(nextCrop.height - prevCrop.height) < 1e-3
      ) {
        return false;
      }

      const center = cropBoxCanvasCenter(prevCrop, nextCrop, matrix);
      target.set({
        cropX: nextCrop.cropX,
        cropY: nextCrop.cropY,
        width: nextCrop.width,
        height: nextCrop.height,
        dirty: true,
      });
      target.setPositionByOrigin(new fabric.Point(center.x, center.y), "center", "center");
      target.setCoords();
      onCropChange();
      return true;
    };

    controls[key] = new fabric.Control({
      x: pos.x,
      y: pos.y,
      actionHandler,
      cursorStyleHandler: fabric.controlsUtils.scaleCursorStyleHandler,
      actionName: "crop",
      render: isCorner
        ? renderCropCornerBracket(key, getZoom)
        : renderCropEdgeBar(isHorizontalEdge, getZoom),
    });
  }

  return controls;
}

/**
 * Draw the full uncropped image dimmed outside the active crop box, the crisp
 * cropped portion inside, and subtle rule-of-thirds guides.
 * Called from a temporary `_render` override on the FabricImage during crop mode.
 */
export function renderImageWithCropOverlay(
  ctx: CanvasRenderingContext2D,
  image: fabric.FabricImage,
  origRender: (ctx: CanvasRenderingContext2D) => void,
  naturalWidth: number,
  naturalHeight: number,
  zoom: number,
): void {
  const el = image.getElement() as CanvasImageSource | null;
  const w = image.width || naturalWidth;
  const h = image.height || naturalHeight;
  const cx = image.cropX || 0;
  const cy = image.cropY || 0;
  const fullLeft = -w / 2 - cx;
  const fullTop = -h / 2 - cy;

  // 1. Draw the full uncropped image dimmed behind the crop frame
  if (el) {
    ctx.save();
    ctx.globalAlpha *= 0.38;
    ctx.drawImage(el, 0, 0, naturalWidth, naturalHeight, fullLeft, fullTop, naturalWidth, naturalHeight);
    ctx.restore();

    // Darken the excluded region (outside the crop box, inside full image bounds)
    ctx.save();
    ctx.beginPath();
    ctx.rect(fullLeft, fullTop, naturalWidth, naturalHeight);
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
    ctx.fill("evenodd");
    ctx.restore();
  }

  // 2. Draw the included cropped region at full opacity
  origRender.call(image, ctx);

  // 3. Draw rule-of-thirds grid lines + crisp border inside the active crop box
  const sx = Math.abs(image.scaleX || 1) * Math.max(zoom, 0.05);
  const sy = Math.abs(image.scaleY || 1) * Math.max(zoom, 0.05);
  const lwX = 1 / sx;
  const lwY = 1 / sy;

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = lwX;
  for (const frac of [1 / 3, 2 / 3]) {
    const gx = -w / 2 + w * frac;
    ctx.beginPath();
    ctx.moveTo(gx, -h / 2);
    ctx.lineTo(gx, h / 2);
    ctx.stroke();
  }
  ctx.lineWidth = lwY;
  for (const frac of [1 / 3, 2 / 3]) {
    const gy = -h / 2 + h * frac;
    ctx.beginPath();
    ctx.moveTo(-w / 2, gy);
    ctx.lineTo(w / 2, gy);
    ctx.stroke();
  }
  ctx.restore();
}
