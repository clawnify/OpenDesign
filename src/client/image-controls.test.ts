import test from "node:test";
import assert from "node:assert/strict";
import * as fabric from "fabric";
import {
  applyZoomControlMetrics,
  controlScaleForZoom,
  ensureOwnControls,
  installProportionalImageControls,
  needsProportionalControls,
  proportionalScaleForAxis,
} from "./lib/image-controls";

test("proportionalScaleForAxis scales both axes identically when dragging horizontal edge", () => {
  // 400x300 image at scale 1x, dragged right to 600px wide -> 1.5x on both axes
  const grown = proportionalScaleForAxis({
    axis: "x",
    localPoint: { x: 600, y: 12 },
    dim: { x: 400, y: 300 },
    currentScale: { scaleX: 1, scaleY: 1 },
    originalScale: { scaleX: 1, scaleY: 1 },
    centered: false,
  });
  assert.deepEqual(grown, { scaleX: 1.5, scaleY: 1.5 });

  // Dragged inward to 200px wide -> 0.5x on both axes (never squeezed)
  const shrunk = proportionalScaleForAxis({
    axis: "x",
    localPoint: { x: 200, y: -40 },
    dim: { x: 400, y: 300 },
    currentScale: { scaleX: 1, scaleY: 1 },
    originalScale: { scaleX: 1, scaleY: 1 },
    centered: false,
  });
  assert.deepEqual(shrunk, { scaleX: 0.5, scaleY: 0.5 });
});

test("proportionalScaleForAxis scales both axes identically when dragging vertical edge", () => {
  // 400x300 image at scale 0.5x (200x150 on canvas), dragged down to 300px tall -> 1x on both axes
  const grown = proportionalScaleForAxis({
    axis: "y",
    localPoint: { x: 5, y: 300 },
    dim: { x: 200, y: 150 },
    currentScale: { scaleX: 0.5, scaleY: 0.5 },
    originalScale: { scaleX: 0.5, scaleY: 0.5 },
    centered: false,
  });
  assert.deepEqual(grown, { scaleX: 1, scaleY: 1 });
});

test("proportionalScaleForAxis doubles scale when centered (Alt/Option drag)", () => {
  const res = proportionalScaleForAxis({
    axis: "x",
    localPoint: { x: 150, y: 0 },
    dim: { x: 400, y: 300 },
    currentScale: { scaleX: 1, scaleY: 1 },
    originalScale: { scaleX: 1, scaleY: 1 },
    centered: true,
  });
  assert.deepEqual(res, { scaleX: 0.75, scaleY: 0.75 });
});

test("proportionalScaleForAxis clamps both axes together at minScaleLimit without distorting ratio", () => {
  const res = proportionalScaleForAxis({
    axis: "x",
    localPoint: { x: 0.5, y: 0 },
    dim: { x: 400, y: 300 },
    currentScale: { scaleX: 1, scaleY: 0.5 },
    originalScale: { scaleX: 1, scaleY: 0.5 },
    centered: false,
    minScaleLimit: 0.01,
  })!;
  assert.ok(res.scaleY >= 0.01);
  assert.ok(Math.abs(res.scaleX / res.scaleY - 2) < 1e-9);
});

test("installProportionalImageControls gives images isolated controls without mutating shapes", () => {
  const rect = new fabric.Rect({ width: 100, height: 100 });
  const fakeEl = { width: 400, height: 300, naturalWidth: 400, naturalHeight: 300 } as HTMLImageElement;
  const img = new fabric.FabricImage(fakeEl, { width: 400, height: 300 });
  const rectHandlerBefore = rect.controls.mr.actionHandler;

  assert.equal(needsProportionalControls(rect), false);
  assert.equal(needsProportionalControls(img), true);

  installProportionalImageControls(img);
  assert.notEqual(img.controls.mr.actionHandler, rectHandlerBefore);
  assert.equal(rect.controls.mr.actionHandler, rectHandlerBefore);
  assert.equal(img.controls.mr.getActionName!({} as fabric.TPointerEvent, img.controls.mr, img), "scale");
});

test("controlScaleForZoom and applyZoomControlMetrics keep handles constant when zoomed out", () => {
  assert.equal(controlScaleForZoom(1), 1);
  assert.equal(controlScaleForZoom(0.5), 2);
  assert.equal(controlScaleForZoom(0.25), 4);
  assert.equal(controlScaleForZoom(2), 0.5);

  const rect = new fabric.Rect({ width: 200, height: 100 });
  ensureOwnControls(rect);
  applyZoomControlMetrics(rect, 0.5);
  assert.equal(rect.borderScaleFactor, 3);
  assert.equal(rect.cornerSize, 28);
  assert.equal(rect.controls.mr.sizeY, 64);
  assert.equal(rect.controls.mtr.offsetY, -80);

  // Crop mode override sets padding to 0
  applyZoomControlMetrics(rect, 0.5, { padding: 0 });
  assert.equal(rect.padding, 0);
});
