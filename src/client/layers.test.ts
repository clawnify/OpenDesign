import test from "node:test";
import assert from "node:assert/strict";
import { alphaBounds, placeLayer, registration, sameBox, MIN_REGISTRATION } from "./lib/layers";
import { parseDataUrl } from "../server/layers";

function rgba(width: number, height: number, opaque: Array<[number, number, number]>) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, alpha] of opaque) data[(y * width + x) * 4 + 3] = alpha;
  return data;
}

test("alphaBounds boxes the covered pixels", () => {
  const data = rgba(10, 8, [[2, 3, 255], [6, 5, 200]]);
  assert.deepEqual(alphaBounds(data, 10, 8), { x: 2, y: 3, width: 5, height: 3 });
});

test("alphaBounds ignores the faint specks the model leaves in empty areas", () => {
  const data = rgba(10, 8, [[0, 0, 5], [9, 7, 15], [4, 4, 16]]);
  assert.deepEqual(alphaBounds(data, 10, 8), { x: 4, y: 4, width: 1, height: 1 });
});

test("alphaBounds is null for an empty layer", () => {
  assert.equal(alphaBounds(rgba(4, 4, [[1, 1, 3]]), 4, 4), null);
});

// A 400x200 image drawn at half size with its centre at (300, 150), unrotated.
const source = { matrix: [0.5, 0, 0, 0.5, 300, 150], width: 400, height: 200, scaleX: 0.5, scaleY: 0.5 };

test("placeLayer puts a full-size layer exactly over the original", () => {
  const p = placeLayer(source, 400, 200, { x: 0, y: 0, width: 400, height: 200 });
  assert.deepEqual(p, { center: { x: 300, y: 150 }, scaleX: 0.5, scaleY: 0.5 });
});

test("placeLayer maps a trimmed box to where that part of the image was", () => {
  // Top-left quarter: centre at local (-100, -50), which is canvas (250, 125).
  const p = placeLayer(source, 400, 200, { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual(p.center, { x: 250, y: 125 });
});

test("placeLayer rescales a layer that came back at another resolution", () => {
  // The same top-left quarter, returned at twice the pixels.
  const p = placeLayer(source, 800, 400, { x: 0, y: 0, width: 400, height: 200 });
  assert.deepEqual(p, { center: { x: 250, y: 125 }, scaleX: 0.25, scaleY: 0.25 });
});

test("placeLayer follows rotation and flips through the matrix", () => {
  // Rotated 90 degrees: local +x points down the canvas.
  const rotated = { ...source, matrix: [0, 0.5, -0.5, 0, 300, 150] };
  const p = placeLayer(rotated, 400, 200, { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual(p.center, { x: 325, y: 100 });
  // Flipped horizontally: the left half lands on the right.
  const flipped = { ...source, matrix: [-0.5, 0, 0, 0.5, 300, 150] };
  assert.deepEqual(placeLayer(flipped, 400, 200, { x: 0, y: 0, width: 200, height: 200 }).center, { x: 350, y: 150 });
});

function solid(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4);
  return { data, width, height };
}

// Source: a red square at (10..19, 10..19) on white, 40x40.
const red = (x: number, y: number) => x >= 10 && x < 20 && y >= 10 && y < 20;
const sourcePixels = solid(40, 40, (x, y) => red(x, y) ? [220, 20, 20, 255] : [255, 255, 255, 255]);

test("registration accepts a layer that keeps the element in place, at any resolution", () => {
  const inPlace = solid(80, 80, (x, y) => red(x / 2, y / 2) ? [220, 20, 20, 255] : [0, 0, 0, 0]);
  assert.equal(registration(sourcePixels, inPlace), 1);
});

test("registration rejects a layer that moved or enlarged the element", () => {
  const moved = solid(40, 40, (x, y) => red(x - 15, y - 15) ? [220, 20, 20, 255] : [0, 0, 0, 0]);
  assert.ok(registration(sourcePixels, moved) < MIN_REGISTRATION);
  const enlarged = solid(40, 40, (x, y) => x >= 5 && x < 35 && y >= 5 && y < 35 ? [220, 20, 20, 255] : [0, 0, 0, 0]);
  assert.ok(registration(sourcePixels, enlarged) < MIN_REGISTRATION);
});

test("sameBox spots a repeated element but not neighbours", () => {
  assert.equal(sameBox({ x: 153, y: 602, width: 2253, height: 998 }, { x: 157, y: 602, width: 2245, height: 998 }), true);
  assert.equal(sameBox({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 0, width: 100, height: 100 }), false);
});

test("parseDataUrl rejects broken base64 instead of throwing", () => {
  assert.equal(parseDataUrl("data:image/png;base64,AAAAA"), null);
  assert.deepEqual(parseDataUrl("data:image/png;base64,AAEC")?.bytes, new Uint8Array([0, 1, 2]));
});
