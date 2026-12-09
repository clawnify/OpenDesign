// Placing the layers an image was split into back onto the canvas.
//
// The model returns every layer at the full size of the image it was given, with
// the element at its original position and the rest transparent. Each layer is
// trimmed to the pixels it actually covers (through Fabric's crop, so the file
// is stored once and never re-encoded) and placed where that part of the
// original image was, under the original's scale, rotation and flips.

/** Alpha below this counts as empty: the model leaves faint 1-5 alpha specks
 *  in transparent areas, which would otherwise stretch every box to the edge. */
export const ALPHA_THRESHOLD = 16;

export interface Bounds { x: number; y: number; width: number; height: number }

/** The smallest box holding every pixel at or above the alpha threshold, or
 *  null when the layer is empty. `data` is RGBA, as getImageData returns it. */
export function alphaBounds(data: Uint8ClampedArray, width: number, height: number, threshold = ALPHA_THRESHOLD): Bounds | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] < threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** The original image as the split saw it, in its own pixels. */
export interface Source {
  /** Fabric's object transform, centre-based: [a, b, c, d, e, f]. */
  matrix: readonly number[];
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
}

export interface Placement {
  /** Canvas point the trimmed layer's centre goes to. */
  center: { x: number; y: number };
  scaleX: number;
  scaleY: number;
}

/**
 * Where a trimmed layer goes. A layer may come back at a different resolution
 * than the source, so its pixels are first mapped onto the source's, then the
 * box centre is carried through the source's transform.
 */
export function placeLayer(source: Source, layerWidth: number, layerHeight: number, box: Bounds): Placement {
  const sx = source.width / layerWidth;
  const sy = source.height / layerHeight;
  // Fabric's matrix is centred on the object, so local coordinates run from
  // -width/2 to width/2. It already holds the flips, as negative scales.
  const lx = (box.x + box.width / 2) * sx - source.width / 2;
  const ly = (box.y + box.height / 2) * sy - source.height / 2;
  const [a, b, c, d, e, f] = source.matrix;
  return {
    center: { x: a * lx + c * ly + e, y: b * lx + d * ly + f },
    scaleX: source.scaleX * sx,
    scaleY: source.scaleY * sy,
  };
}

/** Longest edge sent to the model for splitting; it answers at about 2K. */
export const SPLIT_MAX_EDGE = 2048;

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Below this share of matching pixels, a layer is not where its element was. */
export const MIN_REGISTRATION = 0.6;

/**
 * The share of a layer's solid pixels that match the source image at the same
 * place. The model is asked to keep every element where it was, but it can
 * enlarge or move one; such a layer would land in the wrong place, so it is
 * caught here rather than trusted. Parts the element hid behind another stay
 * below 1 without failing it. Samples at most `maxSamples` pixels.
 */
export function registration(source: Pixels, layer: Pixels, maxSamples = 40_000): number {
  const step = Math.max(1, Math.floor(Math.sqrt((layer.width * layer.height) / maxSamples)));
  const sx = source.width / layer.width;
  const sy = source.height / layer.height;
  let solid = 0, matching = 0;
  for (let y = 0; y < layer.height; y += step) {
    for (let x = 0; x < layer.width; x += step) {
      const i = (y * layer.width + x) * 4;
      if (layer.data[i + 3] < 128) continue;
      solid++;
      const j = (Math.min(source.height - 1, Math.floor(y * sy)) * source.width + Math.min(source.width - 1, Math.floor(x * sx))) * 4;
      const diff = (Math.abs(layer.data[i] - source.data[j]) + Math.abs(layer.data[i + 1] - source.data[j + 1])
        + Math.abs(layer.data[i + 2] - source.data[j + 2])) / 3;
      if (diff < 48) matching++;
    }
  }
  return solid ? matching / solid : 0;
}

/** Two boxes that cover nearly the same pixels hold the same element twice. */
export function sameBox(a: Bounds, b: Bounds): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  const overlap = w * h;
  return overlap / (a.width * a.height + b.width * b.height - overlap) > 0.9;
}
