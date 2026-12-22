import test from "node:test";
import assert from "node:assert/strict";
import { computeCenterAlignment, snapThresholdForZoom } from "./lib/alignment-guides";

test("snaps to canvas vertical and horizontal center and emits full-page guide lines", () => {
  const res = computeCenterAlignment({
    moving: {
      centerX: 543,
      centerY: 537,
      bounds: { left: 443, top: 487, width: 200, height: 100 },
    },
    peers: [],
    canvasWidth: 1080,
    canvasHeight: 1080,
    threshold: 6,
  });

  assert.equal(res.snapX, 540);
  assert.equal(res.snapY, 540);
  assert.deepEqual(res.guides, [
    { orientation: "vertical", position: 540, start: 0, end: 1080 },
    { orientation: "horizontal", position: 540, start: 0, end: 1080 },
  ]);
});

test("shows horizontal line when vertically centered and vertical line when horizontally centered", () => {
  // Vertically centered only (y = 540, x = 200)
  const vOnly = computeCenterAlignment({
    moving: {
      centerX: 200,
      centerY: 542,
      bounds: { left: 150, top: 492, width: 100, height: 100 },
    },
    peers: [],
    canvasWidth: 1080,
    canvasHeight: 1080,
    threshold: 6,
  });
  assert.equal(vOnly.snapX, null);
  assert.equal(vOnly.snapY, 540);
  assert.deepEqual(vOnly.guides, [{ orientation: "horizontal", position: 540, start: 0, end: 1080 }]);

  // Horizontally centered only (x = 540, y = 200)
  const hOnly = computeCenterAlignment({
    moving: {
      centerX: 538,
      centerY: 200,
      bounds: { left: 488, top: 150, width: 100, height: 100 },
    },
    peers: [],
    canvasWidth: 1080,
    canvasHeight: 1080,
    threshold: 6,
  });
  assert.equal(hOnly.snapX, 540);
  assert.equal(hOnly.snapY, null);
  assert.deepEqual(hOnly.guides, [{ orientation: "vertical", position: 540, start: 0, end: 1080 }]);
});

test("snaps to another object's center and spans the guide between both objects", () => {
  const peer = {
    centerX: 250,
    centerY: 200,
    bounds: { left: 200, top: 150, width: 100, height: 100 },
  };
  const res = computeCenterAlignment({
    moving: {
      centerX: 253,
      centerY: 600,
      bounds: { left: 203, top: 550, width: 100, height: 100 },
    },
    peers: [peer],
    canvasWidth: 1080,
    canvasHeight: 1080,
    threshold: 6,
    overhang: 10,
  });

  assert.equal(res.snapX, 250);
  assert.equal(res.snapY, null);
  assert.deepEqual(res.guides, [
    { orientation: "vertical", position: 250, start: 140, end: 660 },
  ]);
});

test("picks closest alignment candidate and scales snap threshold inversely with zoom", () => {
  const peerA = { centerX: 300, centerY: 300, bounds: { left: 250, top: 250, width: 100, height: 100 } };
  const peerB = { centerX: 304, centerY: 700, bounds: { left: 254, top: 650, width: 100, height: 100 } };
  const res = computeCenterAlignment({
    moving: { centerX: 303.2, centerY: 500, bounds: { left: 253.2, top: 450, width: 100, height: 100 } },
    peers: [peerA, peerB],
    canvasWidth: 1080,
    canvasHeight: 1080,
    threshold: 6,
    overhang: 0,
  });
  assert.equal(res.snapX, 304);
  assert.equal(snapThresholdForZoom(1), 6);
  assert.equal(snapThresholdForZoom(0.5), 12);
});
