/**
 * Aspect-ratio-locked resize controls for FabricImage (and multi-selections
 * containing a FabricImage).
 *
 * Fabric v6's default side handles (ml/mr/mt/mb) scale only one axis — squeezing
 * or stretching the image — and holding Shift on a corner handle toggles off
 * uniform scaling. These handlers keep every edge and corner drag strictly
 * proportional, never squeezing, stretching, or skewing an image.
 */

import * as fabric from "fabric";

export interface ScalePair {
  scaleX: number;
  scaleY: number;
}

export interface ProportionalAxisInput {
  axis: "x" | "y";
  localPoint: { x: number; y: number };
  dim: { x: number; y: number };
  currentScale: ScalePair;
  originalScale: ScalePair;
  centered: boolean;
  minScaleLimit?: number;
}

/**
 * Compute uniform (aspect-ratio-preserving) scaleX/scaleY when dragging an edge
 * handle along `axis` ("x" for ml/mr, "y" for mt/mb).
 *
 * Clamps the common scale factor against `minScaleLimit` across BOTH axes so
 * hitting the minimum scale on the smaller axis cannot distort the ratio.
 */
export function proportionalScaleForAxis({
  axis,
  localPoint,
  dim,
  currentScale,
  originalScale,
  centered,
  minScaleLimit = 0.01,
}: ProportionalAxisInput): ScalePair | null {
  const denom = axis === "x" ? dim.x : dim.y;
  const origX = Math.abs(originalScale.scaleX);
  const origY = Math.abs(originalScale.scaleY);
  const origPrimary = axis === "x" ? origX : origY;
  const curPrimary = Math.abs(axis === "x" ? currentScale.scaleX : currentScale.scaleY);
  if (!denom || !origX || !origY || !curPrimary) return null;

  const rawDist = Math.abs(axis === "x" ? localPoint.x : localPoint.y);
  let nextPrimary = (rawDist * curPrimary) / denom;
  if (centered) nextPrimary *= 2;
  if (!Number.isFinite(nextPrimary) || nextPrimary <= 0) return null;

  const minFactor = minScaleLimit / Math.min(origX, origY);
  const factor = Math.max(nextPrimary / origPrimary, minFactor);
  return {
    scaleX: origX * factor,
    scaleY: origY * factor,
  };
}

function invertOrigin(origin: fabric.TOriginX | fabric.TOriginY): fabric.TOriginX | fabric.TOriginY {
  if (origin === "left") return "right";
  if (origin === "right") return "left";
  if (origin === "top") return "bottom";
  if (origin === "bottom") return "top";
  return origin;
}

function isCenteredTransform(transform: fabric.Transform): boolean {
  return transform.originX === "center" && transform.originY === "center";
}

function createProportionalEdgeAction(axis: "x" | "y"): fabric.TransformActionHandler {
  const scaleByAxis: fabric.TransformActionHandler = (_eventData, transform, x, y) => {
    const target = transform.target;
    if (target.lockScalingX || target.lockScalingY) return false;
    if ((target.width === 0 && target.strokeWidth === 0) || (target.height === 0 && target.strokeWidth === 0)) {
      return false;
    }

    const localPoint = fabric.controlsUtils.getLocalPoint(
      transform,
      transform.originX,
      transform.originY,
      x,
      y,
    );

    const signKey = axis === "x" ? "signX" : "signY";
    const rawCoord = axis === "x" ? localPoint.x : localPoint.y;
    const sign = Math.sign(rawCoord || transform[signKey] || 1);
    if (!transform[signKey]) transform[signKey] = sign;

    const flipped = transform[signKey] !== sign;
    if (flipped && target.lockScalingFlip) return false;

    const next = proportionalScaleForAxis({
      axis,
      localPoint,
      dim: target._getTransformedDimensions(),
      currentScale: { scaleX: target.scaleX, scaleY: target.scaleY },
      originalScale: { scaleX: transform.original.scaleX, scaleY: transform.original.scaleY },
      centered: isCenteredTransform(transform),
      minScaleLimit: target.minScaleLimit,
    });
    if (!next) return false;

    let nextScaleX = next.scaleX;
    let nextScaleY = next.scaleY;

    if (flipped) {
      if (axis === "x") {
        transform.originX = invertOrigin(transform.originX) as fabric.TOriginX;
        nextScaleX = -nextScaleX;
      } else {
        transform.originY = invertOrigin(transform.originY) as fabric.TOriginY;
        nextScaleY = -nextScaleY;
      }
      transform[signKey] = sign;
    }

    const oldScaleX = target.scaleX;
    const oldScaleY = target.scaleY;
    const oldFlipX = target.flipX;
    const oldFlipY = target.flipY;
    target.set("scaleX", nextScaleX);
    target.set("scaleY", nextScaleY);
    return (
      oldScaleX !== target.scaleX ||
      oldScaleY !== target.scaleY ||
      oldFlipX !== target.flipX ||
      oldFlipY !== target.flipY
    );
  };

  return fabric.controlsUtils.wrapWithFireEvent(
    "scaling",
    fabric.controlsUtils.wrapWithFixedAnchor(scaleByAxis),
  );
}

/**
 * Corner handler that forces Fabric's `scalingEqually` to stay proportional
 * even when the user holds the canvas's `uniScaleKey` (Shift).
 */
const scaleCornerProportionally: fabric.TransformActionHandler = (eventData, transform, x, y) => {
  const canvas = transform.target.canvas;
  if (!canvas) return fabric.controlsUtils.scalingEqually(eventData, transform, x, y);
  const key = canvas.uniScaleKey;
  const forcedUniform = !canvas.uniformScaling;
  const wrapped =
    key && key !== "none"
      ? (Object.create(eventData, { [key]: { value: forcedUniform, configurable: true } }) as fabric.TPointerEvent)
      : eventData;
  return fabric.controlsUtils.scalingEqually(wrapped, transform, x, y);
};

const scaleEdgeXProportionally = createProportionalEdgeAction("x");
const scaleEdgeYProportionally = createProportionalEdgeAction("y");

/**
 * True for a FabricImage or an ActiveSelection containing at least one FabricImage.
 */
export function needsProportionalControls(obj: fabric.FabricObject): boolean {
  if (obj instanceof fabric.FabricImage) return true;
  if (obj instanceof fabric.ActiveSelection) {
    return obj.getObjects().some((child) => needsProportionalControls(child));
  }
  return false;
}

export const BASE_BORDER_WIDTH = 1.5;
export const BASE_CORNER_SIZE = 14;
export const BASE_PADDING = 6;
export const BASE_CORNER_HIT = 18;
export const BASE_PILL_LENGTH_HIT = 32;
export const BASE_PILL_THICK_HIT = 14;
export const BASE_ROTATE_OFFSET = -40;

/**
 * Inverse zoom factor used to keep selection borders, handles, and hit targets
 * at a constant screen pixel size even when the canvas wrapper is CSS-scaled
 * via `transform: scale(zoom)`.
 */
export function controlScaleForZoom(zoom: number): number {
  return 1 / Math.max(zoom, 0.05);
}

/**
 * Update an object's control hit sizes, border width, padding, and rotation
 * handle offset so they stay visually constant on screen across zoom levels.
 * Pass `padding = 0` during crop mode so handles sit flush on the crop edge.
 */
export function applyZoomControlMetrics(
  obj: fabric.FabricObject,
  zoom: number,
  options?: { padding?: number },
): void {
  const inv = controlScaleForZoom(zoom);
  obj.set({
    borderScaleFactor: BASE_BORDER_WIDTH * inv,
    cornerSize: BASE_CORNER_SIZE * inv,
    padding: options?.padding !== undefined ? options.padding : BASE_PADDING * inv,
  });

  if (!obj.controls) return;
  for (const key of ["tl", "tr", "bl", "br"] as const) {
    const ctrl = obj.controls[key];
    if (!ctrl) continue;
    ctrl.sizeX = BASE_CORNER_HIT * inv;
    ctrl.sizeY = BASE_CORNER_HIT * inv;
    ctrl.touchSizeX = Math.max(28, BASE_CORNER_HIT * 1.6) * inv;
    ctrl.touchSizeY = Math.max(28, BASE_CORNER_HIT * 1.6) * inv;
  }
  for (const key of ["mt", "mb"] as const) {
    const ctrl = obj.controls[key];
    if (!ctrl) continue;
    ctrl.sizeX = BASE_PILL_LENGTH_HIT * inv;
    ctrl.sizeY = BASE_PILL_THICK_HIT * inv;
    ctrl.touchSizeX = Math.max(38, BASE_PILL_LENGTH_HIT * 1.3) * inv;
    ctrl.touchSizeY = Math.max(26, BASE_PILL_THICK_HIT * 1.8) * inv;
  }
  for (const key of ["ml", "mr"] as const) {
    const ctrl = obj.controls[key];
    if (!ctrl) continue;
    ctrl.sizeX = BASE_PILL_THICK_HIT * inv;
    ctrl.sizeY = BASE_PILL_LENGTH_HIT * inv;
    ctrl.touchSizeX = Math.max(26, BASE_PILL_THICK_HIT * 1.8) * inv;
    ctrl.touchSizeY = Math.max(38, BASE_PILL_LENGTH_HIT * 1.3) * inv;
  }
  if (obj.controls.mtr) {
    obj.controls.mtr.offsetY = BASE_ROTATE_OFFSET * inv;
    obj.controls.mtr.sizeX = BASE_CORNER_HIT * inv;
    obj.controls.mtr.sizeY = BASE_CORNER_HIT * inv;
    obj.controls.mtr.touchSizeX = Math.max(28, BASE_CORNER_HIT * 1.6) * inv;
    obj.controls.mtr.touchSizeY = Math.max(28, BASE_CORNER_HIT * 1.6) * inv;
  }
  obj.setCoords();
}

/**
 * Give an object its own non-shared controls map (cloning off the prototype
 * once) so per-object / per-zoom mutations never leak across object types.
 */
export function ensureOwnControls(obj: fabric.FabricObject): void {
  const proto = Object.getPrototypeOf(obj) as { controls?: Record<string, fabric.Control> } | null;
  if (!obj.controls || obj.controls === proto?.controls) {
    const fresh: Record<string, fabric.Control> = {};
    for (const [k, ctrl] of Object.entries(obj.controls ?? {})) {
      fresh[k] = new fabric.Control({ ...ctrl });
    }
    obj.controls = fresh;
  }
}

/**
 * Install dedicated per-object controls that lock aspect ratio on every edge
 * and corner handle (and disable Shift-skewing on side handles). Never mutates
 * `FabricObject.prototype.controls`, so non-image shapes stay freely resizable.
 */
export function installProportionalImageControls(obj: fabric.FabricObject): void {
  const controls = fabric.controlsUtils.createObjectDefaultControls();
  for (const key of ["tl", "tr", "bl", "br"] as const) {
    if (controls[key]) {
      controls[key].actionHandler = scaleCornerProportionally;
    }
  }
  for (const key of ["ml", "mr"] as const) {
    if (controls[key]) {
      controls[key].actionHandler = scaleEdgeXProportionally;
      controls[key].cursorStyleHandler = fabric.controlsUtils.scaleCursorStyleHandler;
      controls[key].getActionName = () => "scale";
    }
  }
  for (const key of ["mt", "mb"] as const) {
    if (controls[key]) {
      controls[key].actionHandler = scaleEdgeYProportionally;
      controls[key].cursorStyleHandler = fabric.controlsUtils.scaleCursorStyleHandler;
      controls[key].getActionName = () => "scale";
    }
  }
  obj.controls = controls;
}
