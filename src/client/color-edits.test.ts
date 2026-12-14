import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_IMAGE_COLOR_STATE,
  duotoneMatrix,
  extractVectorColors,
  isDefaultImageColorState,
  normalizeHexColor,
  parseDuotoneMatrix,
  readImageColorState,
  replaceVectorColor,
  sampleDuotoneFromPixels,
  type VectorNodeLike,
} from "./lib/color-edits";

test("normalizeHexColor handles hex3, hex6, rgb/rgba, named colors, and rejects transparent/none", () => {
  assert.equal(normalizeHexColor("#ABC"), "#aabbcc");
  assert.equal(normalizeHexColor("#Df3656"), "#df3656");
  assert.equal(normalizeHexColor("rgb(255, 0, 128)"), "#ff0080");
  assert.equal(normalizeHexColor("rgba(0, 0, 0, 0)"), null);
  assert.equal(normalizeHexColor("white"), "#ffffff");
  assert.equal(normalizeHexColor("none"), null);
  assert.equal(normalizeHexColor("transparent"), null);
  assert.equal(normalizeHexColor({ type: "linear" }), null);
});

test("extractVectorColors and replaceVectorColor walk nested groups and update fills/strokes", () => {
  const leaf1: VectorNodeLike = { fill: "#df3656", stroke: "#1b1a19", strokeWidth: 2 };
  const leaf2: VectorNodeLike = { fill: "rgb(223, 54, 86)", stroke: "none", strokeWidth: 0 };
  const leaf3: VectorNodeLike = { fill: "#fff" };
  const group: VectorNodeLike = {
    getObjects: () => [leaf1, { getObjects: () => [leaf2, leaf3] }],
  };

  assert.deepEqual(extractVectorColors(group), ["#df3656", "#1b1a19", "#ffffff"]);

  const count = replaceVectorColor(group, "#df3656", "#2563eb");
  assert.equal(count, 2);
  assert.equal(leaf1.fill, "#2563eb");
  assert.equal(leaf2.fill, "#2563eb");
  assert.equal(leaf1.stroke, "#1b1a19");
  assert.deepEqual(extractVectorColors(group), ["#2563eb", "#1b1a19", "#ffffff"]);
});

test("duotoneMatrix round-trips dark and light hex colors through parseDuotoneMatrix", () => {
  const m = duotoneMatrix("#1b1a19", "#df3656");
  assert.equal(m.length, 20);
  // Alpha row stays identity
  assert.deepEqual(m.slice(15), [0, 0, 0, 1, 0]);
  assert.deepEqual(parseDuotoneMatrix(m), { dark: "#1b1a19", light: "#df3656" });
});

test("readImageColorState extracts invert, duotone, and adjustments from serialized filter objects", () => {
  assert.equal(isDefaultImageColorState(DEFAULT_IMAGE_COLOR_STATE), true);
  const state = readImageColorState([
    { type: "Brightness", brightness: 0.2 },
    { type: "Contrast", contrast: -0.15 },
    { type: "Saturation", saturation: 0.4 },
    { type: "HueRotation", rotation: 0.5 },
    { type: "Invert" },
    { type: "ColorMatrix", matrix: duotoneMatrix("#0f172a", "#38bdf8") },
  ]);
  assert.deepEqual(state, {
    invert: true,
    duotone: { dark: "#0f172a", light: "#38bdf8" },
    hue: 0.5,
    brightness: 0.2,
    contrast: -0.15,
    saturation: 0.4,
  });
  assert.equal(isDefaultImageColorState(state), false);
});

test("sampleDuotoneFromPixels extracts dark and light opaque tones while skipping transparency", () => {
  // 8 transparent pixels + 10 dark navy (#102040) + 10 warm coral (#f06050)
  const pixels: number[] = [];
  for (let i = 0; i < 8; i++) pixels.push(0, 0, 0, 0);
  for (let i = 0; i < 10; i++) pixels.push(0x10, 0x20, 0x40, 255);
  for (let i = 0; i < 10; i++) pixels.push(0xf0, 0x60, 0x50, 255);
  assert.deepEqual(sampleDuotoneFromPixels(new Uint8ClampedArray(pixels)), {
    dark: "#102040",
    light: "#f06050",
  });
});
