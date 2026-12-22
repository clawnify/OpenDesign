import test from "node:test";
import assert from "node:assert/strict";
import * as fabric from "fabric";
import {
  computeCropBoxDrag,
  cropBoxCanvasCenter,
  isDoubleTapOnResizeHandle,
  isResizeControlKey,
  withRestoredCrop,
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

test("withRestoredCrop serializes pre-crop state during an active crop and restores live crop after", () => {
  const fakeEl = { width: 400, height: 300, naturalWidth: 400, naturalHeight: 300 } as HTMLImageElement;
  const img = new fabric.FabricImage(fakeEl, { width: 400, height: 300 });
  const origCenter = new fabric.Point(500, 400);
  img.setPositionByOrigin(origCenter, "center", "center");
  const origCrop = { cropX: 0, cropY: 0, width: 400, height: 300 };

  // Simulate an uncommitted in-progress crop
  img.set({ cropX: 50, cropY: 40, width: 220, height: 180 });
  const liveCenter = new fabric.Point(460, 380);
  img.setPositionByOrigin(liveCenter, "center", "center");

  const serialized = withRestoredCrop(img, origCrop, origCenter, { width: 400, height: 300 }, () => ({
    cropX: img.cropX,
    cropY: img.cropY,
    width: img.width,
    height: img.height,
    center: img.getCenterPoint(),
  }));

  assert.equal(serialized.cropX, 0);
  assert.equal(serialized.cropY, 0);
  assert.equal(serialized.width, 400);
  assert.equal(serialized.height, 300);
  assert.ok(Math.abs(serialized.center.x - 500) < 1e-6);
  assert.ok(Math.abs(serialized.center.y - 400) < 1e-6);

  // Live in-progress crop must be restored afterward
  assert.equal(img.cropX, 50);
  assert.equal(img.cropY, 40);
  assert.equal(img.width, 220);
  assert.equal(img.height, 180);
  assert.ok(Math.abs(img.getCenterPoint().x - 460) < 1e-6);
  assert.ok(Math.abs(img.getCenterPoint().y - 380) < 1e-6);
});
