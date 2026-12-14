import test from "node:test";
import assert from "node:assert/strict";
import {
  brushSizeInImagePixels,
  canvasPointToImagePoint,
  hasPixelateStrokes,
  invertMatrix,
  maskDimensions,
  matrixAverageScale,
  pixelGridDimensions,
} from "./lib/pixelate-brush";

test("canvasPointToImagePoint maps centre and corners for translated image", () => {
  // 200x100 image centred at (300, 150) with scale 1, no rotation
  const m = [1, 0, 0, 1, 300, 150];
  assert.deepEqual(canvasPointToImagePoint({ x: 300, y: 150 }, m, 200, 100), { x: 100, y: 50 });
  assert.deepEqual(canvasPointToImagePoint({ x: 200, y: 100 }, m, 200, 100), { x: 0, y: 0 });
  assert.deepEqual(canvasPointToImagePoint({ x: 400, y: 200 }, m, 200, 100), { x: 200, y: 100 });
});

test("canvasPointToImagePoint handles 90-degree rotation and flips", () => {
  // 90° clockwise rotation: [0, 1, -1, 0, 500, 500]
  const rot90 = [0, 1, -1, 0, 500, 500];
  const p = canvasPointToImagePoint({ x: 500, y: 550 }, rot90, 200, 100)!;
  assert.ok(Math.abs(p.x - 150) < 1e-6);
  assert.ok(Math.abs(p.y - 50) < 1e-6);

  // Flipped horizontally with 2x scale: [-2, 0, 0, 2, 400, 300]
  const flipX = [-2, 0, 0, 2, 400, 300];
  const q = canvasPointToImagePoint({ x: 300, y: 350 }, flipX, 200, 100)!;
  // lx = (300 - 400) / -2 = 50 -> x = 150; ly = (350 - 300) / 2 = 25 -> y = 75
  assert.ok(Math.abs(q.x - 150) < 1e-6);
  assert.ok(Math.abs(q.y - 75) < 1e-6);
});

test("invertMatrix returns null for degenerate transform", () => {
  assert.equal(invertMatrix([0, 0, 0, 0, 10, 20]), null);
});

test("pixelGridDimensions keeps visual block size consistent across image scales", () => {
  // 1000x1000 image at 1x scale with 20px block -> 50x50 grid
  assert.deepEqual(pixelGridDimensions(1000, 1000, 20, [1, 0, 0, 1, 0, 0]), { width: 50, height: 50 });

  // 3000x3000 photo scaled down to 0.2x (600px on canvas) with 20px block -> 30x30 grid
  assert.deepEqual(pixelGridDimensions(3000, 3000, 20, [0.2, 0, 0, 0.2, 0, 0]), { width: 30, height: 30 });

  // 300x300 image scaled up to 2x (600px on canvas) with 20px block -> 30x30 grid
  assert.deepEqual(pixelGridDimensions(300, 300, 20, [2, 0, 0, 2, 0, 0]), { width: 30, height: 30 });
});

test("brushSizeInImagePixels scales inversely with image transform", () => {
  assert.equal(matrixAverageScale([0.5, 0, 0, 0.5, 0, 0]), 0.5);
  assert.equal(brushSizeInImagePixels(40, [0.5, 0, 0, 0.5, 0, 0]), 80);
  assert.equal(brushSizeInImagePixels(40, [2, 0, 0, 2, 0, 0]), 20);
});

test("maskDimensions caps longest edge at 1024 while preserving aspect ratio", () => {
  assert.deepEqual(maskDimensions(800, 600), { width: 800, height: 600, scale: 1 });
  const big = maskDimensions(4096, 2048);
  assert.equal(big.width, 1024);
  assert.equal(big.height, 512);
  assert.equal(big.scale, 0.25);
});

test("hasPixelateStrokes detects painted pixelation strokes", () => {
  assert.equal(hasPixelateStrokes([]), false);
  assert.equal(hasPixelateStrokes([{ mode: "restore", size: 20, points: [{ x: 1, y: 1 }] }]), false);
  assert.equal(hasPixelateStrokes([{ mode: "pixelate", size: 20, points: [{ x: 1, y: 1 }] }]), true);
});
