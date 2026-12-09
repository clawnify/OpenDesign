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
