export const ARROW_NUDGE_STEP = 1;
export const ARROW_NUDGE_SHIFT_STEP = 10;
export const NUDGE_COMMIT_DELAY_MS = 350;

export interface NudgeDelta {
  dx: number;
  dy: number;
}

export interface NudgeableObjectLike {
  left?: number;
  top?: number;
  lockMovementX?: boolean;
  lockMovementY?: boolean;
  set: (props: Record<string, unknown>) => unknown;
  setCoords: () => unknown;
}

/**
 * Compute the canvas-space displacement for an arrow keydown event, or `null`
 * if the event is not a plain or Shift arrow nudge.
 */
export function arrowNudgeDelta(e: {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}): NudgeDelta | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const step = e.shiftKey ? ARROW_NUDGE_SHIFT_STEP : ARROW_NUDGE_STEP;
  switch (e.key) {
    case "ArrowLeft":
      return { dx: -step, dy: 0 };
    case "ArrowRight":
      return { dx: step, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -step };
    case "ArrowDown":
      return { dx: 0, dy: step };
    default:
      return null;
  }
}

/**
 * Apply an arrow-key nudge to a Fabric object (or ActiveSelection), respecting
 * per-axis movement locks. Returns true if the object moved.
 */
export function applyNudgeToObject(obj: NudgeableObjectLike, delta: NudgeDelta): boolean {
  const dx = obj.lockMovementX ? 0 : delta.dx;
  const dy = obj.lockMovementY ? 0 : delta.dy;
  if (dx === 0 && dy === 0) return false;
  obj.set({
    left: (obj.left ?? 0) + dx,
    top: (obj.top ?? 0) + dy,
  });
  obj.setCoords();
  return true;
}
