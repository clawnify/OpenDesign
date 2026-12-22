/**
 * Smart centering & object-center alignment guides for Fabric v6 canvases.
 *
 * While dragging an object (or ActiveSelection), snaps its center to:
 *  - the page's horizontal center (vertical guide line spanning full page height)
 *  - the page's vertical center (horizontal guide line spanning full page width)
 *  - any other visible non-background object's center X or center Y (guide line
 *    spanning the aligned objects' bounds)
 *
 * Guide lines draw onto Fabric's `contextTop` so they stay crisp above artwork
 * and never leak into PNG/PDF exports, with zoom-invariant 1px line weight and
 * zoom-invariant magnetic snap threshold.
 */

import * as fabric from "fabric";

export interface RectBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PeerBox {
  centerX: number;
  centerY: number;
  bounds: RectBounds;
}

export interface AlignmentGuide {
  orientation: "vertical" | "horizontal";
  /** X position for vertical guides, Y position for horizontal guides (scene coords). */
  position: number;
  /** Start coordinate along the orthogonal axis (scene coords). */
  start: number;
  /** End coordinate along the orthogonal axis (scene coords). */
  end: number;
}

export interface AlignmentResult {
  snapX: number | null;
  snapY: number | null;
  guides: AlignmentGuide[];
}

/** Magnetic snap radius in screen CSS pixels (scaled by 1/zoom into scene coords). */
export const SNAP_SCREEN_PX = 6;

/** Extra line overhang past aligned peer bounds in screen CSS pixels. */
const PEER_OVERHANG_SCREEN_PX = 12;

export function snapThresholdForZoom(zoom: number): number {
  return SNAP_SCREEN_PX / Math.max(zoom, 0.05);
}

/**
 * Compute snapped center coordinates and visible alignment guide lines for an
 * object being dragged on a page of size `canvasWidth × canvasHeight`.
 */
export function computeCenterAlignment(params: {
  moving: PeerBox;
  peers: readonly PeerBox[];
  canvasWidth: number;
  canvasHeight: number;
  threshold: number;
  overhang?: number;
}): AlignmentResult {
  const { moving, peers, canvasWidth, canvasHeight, threshold } = params;
  const overhang = params.overhang ?? threshold * 2;
  const pageCenterX = canvasWidth / 2;
  const pageCenterY = canvasHeight / 2;

  // --- Horizontal (X) alignment -> vertical guide line ---
  let bestXDist = threshold + 1e-6;
  let snapX: number | null = null;
  let snapXIsCanvas = false;

  const canvasDistX = Math.abs(moving.centerX - pageCenterX);
  if (canvasDistX <= threshold) {
    bestXDist = canvasDistX;
    snapX = pageCenterX;
    snapXIsCanvas = true;
  }

  for (const peer of peers) {
    const dist = Math.abs(moving.centerX - peer.centerX);
    // Prefer canvas center on an exact tie so full-page guides win cleanly.
    if (dist < bestXDist - 1e-4) {
      bestXDist = dist;
      snapX = peer.centerX;
      snapXIsCanvas = Math.abs(peer.centerX - pageCenterX) < 0.5;
    }
  }

  // --- Vertical (Y) alignment -> horizontal guide line ---
  let bestYDist = threshold + 1e-6;
  let snapY: number | null = null;
  let snapYIsCanvas = false;

  const canvasDistY = Math.abs(moving.centerY - pageCenterY);
  if (canvasDistY <= threshold) {
    bestYDist = canvasDistY;
    snapY = pageCenterY;
    snapYIsCanvas = true;
  }

  for (const peer of peers) {
    const dist = Math.abs(moving.centerY - peer.centerY);
    if (dist < bestYDist - 1e-4) {
      bestYDist = dist;
      snapY = peer.centerY;
      snapYIsCanvas = Math.abs(peer.centerY - pageCenterY) < 0.5;
    }
  }

  const guides: AlignmentGuide[] = [];
  const dx = snapX !== null ? snapX - moving.centerX : 0;
  const dy = snapY !== null ? snapY - moving.centerY : 0;
  const snappedLeft = moving.bounds.left + dx;
  const snappedRight = snappedLeft + moving.bounds.width;
  const snappedTop = moving.bounds.top + dy;
  const snappedBottom = snappedTop + moving.bounds.height;

  if (snapX !== null) {
    if (snapXIsCanvas) {
      guides.push({ orientation: "vertical", position: snapX, start: 0, end: canvasHeight });
    } else {
      let start = snappedTop;
      let end = snappedBottom;
      for (const peer of peers) {
        if (Math.abs(peer.centerX - snapX) < 0.5) {
          start = Math.min(start, peer.bounds.top);
          end = Math.max(end, peer.bounds.top + peer.bounds.height);
        }
      }
      guides.push({
        orientation: "vertical",
        position: snapX,
        start: Math.max(0, start - overhang),
        end: Math.min(canvasHeight, end + overhang),
      });
    }
  }

  if (snapY !== null) {
    if (snapYIsCanvas) {
      guides.push({ orientation: "horizontal", position: snapY, start: 0, end: canvasWidth });
    } else {
      let start = snappedLeft;
      let end = snappedRight;
      for (const peer of peers) {
        if (Math.abs(peer.centerY - snapY) < 0.5) {
          start = Math.min(start, peer.bounds.left);
          end = Math.max(end, peer.bounds.left + peer.bounds.width);
        }
      }
      guides.push({
        orientation: "horizontal",
        position: snapY,
        start: Math.max(0, start - overhang),
        end: Math.min(canvasWidth, end + overhang),
      });
    }
  }

  return { snapX, snapY, guides };
}

function collectPeers(canvas: fabric.Canvas, moving: fabric.FabricObject): PeerBox[] {
  const excluded = new Set<fabric.FabricObject>([moving]);
  if (moving instanceof fabric.ActiveSelection) {
    for (const child of moving.getObjects()) excluded.add(child);
  }
  const peers: PeerBox[] = [];
  for (const obj of canvas.getObjects()) {
    if (excluded.has(obj)) continue;
    if (!obj.visible || obj.get("_isBgImage")) continue;
    const center = obj.getCenterPoint();
    const bounds = obj.getBoundingRect();
    peers.push({ centerX: center.x, centerY: center.y, bounds });
  }
  return peers;
}

/**
 * Draw active alignment guides onto Fabric's top context (never exported).
 */
export function drawAlignmentGuides(
  canvas: fabric.Canvas,
  guides: readonly AlignmentGuide[],
  zoom: number,
  color: string,
): void {
  const ctx = canvas.getTopContext();
  canvas.clearContext(ctx);
  if (guides.length === 0) return;

  const inv = 1 / Math.max(zoom, 0.05);
  ctx.save();
  ctx.transform(...canvas.viewportTransform);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25 * inv;
  ctx.beginPath();
  for (const g of guides) {
    if (g.orientation === "vertical") {
      ctx.moveTo(g.position, g.start);
      ctx.lineTo(g.position, g.end);
    } else {
      ctx.moveTo(g.start, g.position);
      ctx.lineTo(g.end, g.position);
    }
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Attach live center-snapping and alignment guide rendering to a page canvas.
 * Hold Alt/Option while dragging to temporarily bypass snapping.
 * Returns a cleanup function that detaches all listeners.
 */
export function attachAlignmentGuides(
  canvas: fabric.Canvas,
  options: {
    getSize: () => { width: number; height: number };
    getZoom: () => number;
    color: string;
  },
): () => void {
  let activeGuides: AlignmentGuide[] = [];

  const clear = () => {
    if (activeGuides.length === 0) return;
    activeGuides = [];
    canvas.clearContext(canvas.getTopContext());
  };

  const offMoving = canvas.on("object:moving", (opt) => {
    const target = opt.target;
    if (!target) return;
    // Allow bypassing magnetic snap by holding Alt/Option
    if (opt.e && "altKey" in opt.e && opt.e.altKey) {
      clear();
      return;
    }

    const { width, height } = options.getSize();
    const zoom = options.getZoom();
    // Refresh coords first: during `object:moving`, left/top have updated for
    // the new pointer position before Fabric recalculates cached `aCoords`.
    target.setCoords();
    const center = target.getCenterPoint();
    const bounds = target.getBoundingRect();
    const peers = collectPeers(canvas, target);

    const result = computeCenterAlignment({
      moving: { centerX: center.x, centerY: center.y, bounds },
      peers,
      canvasWidth: width,
      canvasHeight: height,
      threshold: snapThresholdForZoom(zoom),
      overhang: PEER_OVERHANG_SCREEN_PX / Math.max(zoom, 0.05),
    });

    if (result.snapX !== null || result.snapY !== null) {
      target.setPositionByOrigin(
        new fabric.Point(result.snapX ?? center.x, result.snapY ?? center.y),
        "center",
        "center",
      );
      target.setCoords();
    }

    activeGuides = result.guides;
    drawAlignmentGuides(canvas, activeGuides, zoom, options.color);
  });

  const offAfterRender = canvas.on("after:render", () => {
    if (activeGuides.length > 0) {
      drawAlignmentGuides(canvas, activeGuides, options.getZoom(), options.color);
    }
  });

  const offUp = canvas.on("mouse:up", clear);
  const offModified = canvas.on("object:modified", clear);
  const offCleared = canvas.on("selection:cleared", clear);

  return () => {
    clear();
    offMoving();
    offAfterRender();
    offUp();
    offModified();
    offCleared();
  };
}
