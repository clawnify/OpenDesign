import test from "node:test";
import assert from "node:assert/strict";
import * as fabric from "fabric";
import {
  ARROW_NUDGE_SHIFT_STEP,
  ARROW_NUDGE_STEP,
  applyNudgeToObject,
  arrowNudgeDelta,
} from "./lib/canvas-nudge";

test("arrowNudgeDelta maps arrow keys to 1px and Shift+arrow to 10px", () => {
  assert.deepEqual(arrowNudgeDelta({ key: "ArrowLeft" }), { dx: -ARROW_NUDGE_STEP, dy: 0 });
  assert.deepEqual(arrowNudgeDelta({ key: "ArrowRight" }), { dx: ARROW_NUDGE_STEP, dy: 0 });
  assert.deepEqual(arrowNudgeDelta({ key: "ArrowUp" }), { dx: 0, dy: -ARROW_NUDGE_STEP });
  assert.deepEqual(arrowNudgeDelta({ key: "ArrowDown" }), { dx: 0, dy: ARROW_NUDGE_STEP });

  assert.deepEqual(arrowNudgeDelta({ key: "ArrowLeft", shiftKey: true }), { dx: -ARROW_NUDGE_SHIFT_STEP, dy: 0 });
  assert.deepEqual(arrowNudgeDelta({ key: "ArrowDown", shiftKey: true }), { dx: 0, dy: ARROW_NUDGE_SHIFT_STEP });
});

test("arrowNudgeDelta ignores non-arrow keys and modifier combos", () => {
  assert.equal(arrowNudgeDelta({ key: "Enter" }), null);
  assert.equal(arrowNudgeDelta({ key: "a" }), null);
  assert.equal(arrowNudgeDelta({ key: "ArrowLeft", metaKey: true }), null);
  assert.equal(arrowNudgeDelta({ key: "ArrowRight", ctrlKey: true }), null);
  assert.equal(arrowNudgeDelta({ key: "ArrowUp", altKey: true }), null);
});

test("applyNudgeToObject moves objects and ActiveSelection while respecting movement locks", () => {
  const rect = new fabric.Rect({ left: 100, top: 200, width: 80, height: 60 });
  assert.equal(applyNudgeToObject(rect, { dx: 10, dy: 0 }), true);
  assert.equal(rect.left, 110);
  assert.equal(rect.top, 200);

  rect.set({ lockMovementX: true });
  assert.equal(applyNudgeToObject(rect, { dx: 10, dy: 0 }), false);
  assert.equal(rect.left, 110);
  assert.equal(applyNudgeToObject(rect, { dx: 0, dy: -5 }), true);
  assert.equal(rect.top, 195);

  // Multi-selection moves every contained member together
  const r1 = new fabric.Rect({ left: 100, top: 100, width: 40, height: 40 });
  const r2 = new fabric.Rect({ left: 200, top: 200, width: 40, height: 40 });
  const selection = new fabric.ActiveSelection([r1, r2]);
  assert.equal(applyNudgeToObject(selection, { dx: 10, dy: -5 }), true);
  selection.removeAll();
  assert.equal(r1.left, 110);
  assert.equal(r1.top, 95);
  assert.equal(r2.left, 210);
  assert.equal(r2.top, 195);
});
