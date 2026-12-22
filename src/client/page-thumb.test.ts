import test from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_LABEL_MIN_WIDTH,
  PAGE_THUMB_HEIGHT,
  PAGE_THUMB_MAX_WIDTH,
  PAGE_THUMB_MIN_WIDTH,
  PAGE_TILE_PADDING,
  pageThumbLayout,
} from "./lib/page-thumb";

test("pageThumbLayout preserves exact ratios across square, portrait, and landscape presets", () => {
  const square = pageThumbLayout(1080, 1080);
  assert.equal(square.thumbWidth, PAGE_THUMB_HEIGHT);
  assert.equal(square.thumbHeight, PAGE_THUMB_HEIGHT);
  assert.equal(square.tileWidth, square.thumbWidth + PAGE_TILE_PADDING * 2);
  assert.equal(square.tileHeight, square.thumbHeight + PAGE_TILE_PADDING * 2);

  const portrait45 = pageThumbLayout(1080, 1350);
  assert.equal(portrait45.thumbHeight, PAGE_THUMB_HEIGHT);
  assert.equal(portrait45.thumbWidth, Math.round(PAGE_THUMB_HEIGHT * (1080 / 1350)));
  assert.ok(portrait45.thumbWidth < portrait45.thumbHeight);

  const story916 = pageThumbLayout(1080, 1920);
  assert.equal(story916.thumbWidth, 32);
  assert.equal(story916.thumbHeight, PAGE_THUMB_HEIGHT);
  assert.equal(story916.labelWidth, PAGE_LABEL_MIN_WIDTH);

  const wide169 = pageThumbLayout(1920, 1080);
  assert.equal(wide169.thumbWidth, 100);
  assert.equal(wide169.thumbHeight, PAGE_THUMB_HEIGHT);
  assert.equal(wide169.labelWidth, wide169.tileWidth);
});

test("pageThumbLayout clamps extreme aspect ratios and guards invalid dimensions", () => {
  const ultraWide = pageThumbLayout(3000, 100);
  assert.equal(ultraWide.thumbWidth, PAGE_THUMB_MAX_WIDTH);
  assert.equal(ultraWide.thumbHeight, PAGE_THUMB_HEIGHT);

  const ultraTall = pageThumbLayout(100, 3000);
  assert.equal(ultraTall.thumbWidth, PAGE_THUMB_MIN_WIDTH);
  assert.equal(ultraTall.thumbHeight, PAGE_THUMB_HEIGHT);
  assert.equal(ultraTall.labelWidth, PAGE_LABEL_MIN_WIDTH);

  const invalid = pageThumbLayout(0, -10);
  assert.equal(invalid.thumbWidth, PAGE_THUMB_HEIGHT);
  assert.equal(invalid.thumbHeight, PAGE_THUMB_HEIGHT);
});
