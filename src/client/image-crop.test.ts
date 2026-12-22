import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCropBoxDrag,
  cropBoxCanvasCenter,
  isDoubleTapOnResizeHandle,
  isResizeControlKey,
} from "./lib/image-crop";

test("isDoubleTapOnResizeHandle detects two quick taps on resize handles of the same image", () => {
  const img = { id: 1 };
  const other = { id: 2 };
  assert.equal(isResizeControlKey("mr"), true);
  assert.equal(isResizeControlKey("tl"), true);
  assert.equal(isResizeControlKey("mtr"), false);

  assert.equal(
    isDoubleTapOnResizeHandle(
      { target: img, corner: "mr", time: 1000 },
      { target: img, corner: "mr", time: 1250 },
    ),
    true,
  );
  // Too slow (> 400ms)
  assert.equal(
    isDoubleTapOnResizeHandle(
      { target: img, corner: "mr", time: 1000 },
      { target: img, corner: "mr", time: 1500 },
    ),
    false,
  );
  // Different object
  assert.equal(
    isDoubleTapOnResizeHandle(
      { target: img, corner: "mr", time: 1000 },
      { target: other, corner: "mr", time: 1100 },
    ),
    false,
  );
  // Rotation handle is not a resize edge
  assert.equal(
    isDoubleTapOnResizeHandle(
      { target: img, corner: "mtr", time: 1000 },
      { target: img, corner: "mtr", time: 1100 },
    ),
    false,
  );
});

test("computeCropBoxDrag moves edges and corners within natural bounds and minSize", () => {
  const base = { cropX: 0, cropY: 0, width: 400, height: 300 };

  // Drag right edge inward to 250
  assert.deepEqual(
    computeCropBoxDrag({
      corner: "mr",
      naturalWidth: 400,
      naturalHeight: 300,
      crop: base,
      imagePoint: { x: 250, y: 150 },
    }),
    { cropX: 0, cropY: 0, width: 250, height: 300 },
  );

  // Drag top-left corner inward to (60, 40)
  assert.deepEqual(
    computeCropBoxDrag({
      corner: "tl",
      naturalWidth: 400,
      naturalHeight: 300,
      crop: base,
      imagePoint: { x: 60, y: 40 },
    }),
    { cropX: 60, cropY: 40, width: 340, height: 260 },
  );

  // Cannot drag past bounds or below minSize (16px)
  assert.deepEqual(
    computeCropBoxDrag({
      corner: "mr",
      naturalWidth: 400,
      naturalHeight: 300,
      crop: { cropX: 100, cropY: 0, width: 200, height: 300 },
      imagePoint: { x: 50, y: 150 },
    }),
    { cropX: 100, cropY: 0, width: 16, height: 300 },
  );

  // Re-expanding an already cropped edge stops cleanly at naturalWidth
  assert.deepEqual(
    computeCropBoxDrag({
      corner: "mr",
      naturalWidth: 400,
      naturalHeight: 300,
      crop: { cropX: 50, cropY: 0, width: 200, height: 300 },
      imagePoint: { x: 520, y: 150 },
    }),
    { cropX: 50, cropY: 0, width: 350, height: 300 },
  );
});

test("computeCropBoxDrag respects flipX and flipY so visual edges match cursor", () => {
  const base = { cropX: 0, cropY: 0, width: 400, height: 300 };
  // On a horizontally flipped image, visual right (mr) moves cropX (left edge in source pixels)
  assert.deepEqual(
    computeCropBoxDrag({
      corner: "mr",
      naturalWidth: 400,
      naturalHeight: 300,
      crop: base,
      imagePoint: { x: 80, y: 150 },
      flipX: true,
    }),
    { cropX: 80, cropY: 0, width: 320, height: 300 },
  );
});

test("cropBoxCanvasCenter keeps underlying photo stationary under scale, rotation, and flip", () => {
  const prev = { cropX: 0, cropY: 0, width: 400, height: 300 };
  const next = { cropX: 100, cropY: 0, width: 300, height: 300 };
  // Local center moves by +50 in X.
  // With 0.5x scale at canvas center (500, 400): new canvas center is (525, 400).
  assert.deepEqual(cropBoxCanvasCenter(prev, next, [0.5, 0, 0, 0.5, 500, 400]), { x: 525, y: 400 });

  // With 90° clockwise rotation [0, 1, -1, 0, 500, 400]: local +50 X shifts canvas +50 Y -> (500, 450).
  assert.deepEqual(cropBoxCanvasCenter(prev, next, [0, 1, -1, 0, 500, 400]), { x: 500, y: 450 });

  // With horizontal flip [-1, 0, 0, 1, 500, 400]: local +50 X shifts canvas -50 X -> (450, 400).
  assert.deepEqual(cropBoxCanvasCenter(prev, next, [-1, 0, 0, 1, 500, 400]), { x: 450, y: 400 });
});
