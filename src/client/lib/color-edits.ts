/**
 * Pure helpers for:
 *  1. Multi-color editing of SVG vector groups (extract & replace child fill/stroke hexes)
 *  2. Non-destructive raster image color filters (Duotone via ColorMatrix, Invert, Hue,
 *     Brightness, Contrast, Saturation) using Fabric v6 built-in serializable filters.
 */

import * as fabric from "fabric";

export const LUMA_R = 0.299;
export const LUMA_G = 0.587;
export const LUMA_B = 0.114;

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  orange: "#ffa500",
  purple: "#800080",
  pink: "#ffc0cb",
  navy: "#000080",
  teal: "#008080",
  silver: "#c0c0c0",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  fuchsia: "#ff00ff",
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Normalize a CSS color string (`#rgb`, `#rrggbb`, `rgb(...)`, `rgba(...)`, or
 * basic named color) into lowercase `#rrggbb`. Returns null for non-solid
 * values (`none`, `transparent`, gradients, alpha === 0).
 */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim().toLowerCase();
  if (!s || s === "none" || s === "transparent") return null;
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];

  const hex6 = /^#([0-9a-f]{6})$/.exec(s);
  if (hex6) return `#${hex6[1]}`;

  const hex3 = /^#([0-9a-f]{3})$/.exec(s);
  if (hex3) {
    const [a, b, c] = hex3[1];
    return `#${a}${a}${b}${b}${c}${c}`;
  }

  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s);
  if (rgb) {
    if (rgb[4] !== undefined && parseFloat(rgb[4]) <= 0) return null;
    return rgbToHex(parseFloat(rgb[1]), parseFloat(rgb[2]), parseFloat(rgb[3]));
  }
  return null;
}

export interface VectorNodeLike {
  fill?: unknown;
  stroke?: unknown;
  strokeWidth?: number;
  getObjects?: () => VectorNodeLike[];
  set?: (props: Record<string, unknown>) => unknown;
}

function walkVectorNodes(node: VectorNodeLike, visit: (leaf: VectorNodeLike) => void): void {
  if (typeof node.getObjects === "function") {
    for (const child of node.getObjects()) walkVectorNodes(child, visit);
  } else {
    visit(node);
  }
}

/**
 * Collect unique solid hex colors from an SVG group's descendant shapes.
 */
export function extractVectorColors(group: VectorNodeLike, maxColors = 12): string[] {
  const seen = new Set<string>();
  const colors: string[] = [];
  walkVectorNodes(group, (leaf) => {
    const fill = normalizeHexColor(leaf.fill);
    if (fill && !seen.has(fill) && colors.length < maxColors) {
      seen.add(fill);
      colors.push(fill);
    }
    const hasStroke = leaf.strokeWidth === undefined || leaf.strokeWidth > 0;
    const stroke = hasStroke ? normalizeHexColor(leaf.stroke) : null;
    if (stroke && !seen.has(stroke) && colors.length < maxColors) {
      seen.add(stroke);
      colors.push(stroke);
    }
  });
  return colors;
}

/**
 * Replace every matching fill/stroke color inside an SVG group with `toHex`.
 * Returns the number of modified color properties.
 */
export function replaceVectorColor(group: VectorNodeLike, fromHex: string, toHex: string): number {
  const target = normalizeHexColor(fromHex);
  const replacement = normalizeHexColor(toHex);
  if (!target || !replacement || target === replacement) return 0;
  let changed = 0;
  walkVectorNodes(group, (leaf) => {
    const patch: Record<string, unknown> = {};
    if (normalizeHexColor(leaf.fill) === target) {
      patch.fill = replacement;
      changed++;
    }
    if (normalizeHexColor(leaf.stroke) === target) {
      patch.stroke = replacement;
      changed++;
    }
    if (Object.keys(patch).length > 0) {
      if (typeof leaf.set === "function") {
        leaf.set({ ...patch, dirty: true });
      } else {
        Object.assign(leaf, patch);
      }
    }
  });
  if (changed > 0 && typeof group.set === "function") {
    group.set({ dirty: true });
  }
  return changed;
}

// ── Image color filters (Duotone, Invert, Hue, Brightness, Contrast, Saturation) ──

export interface DuotoneColors {
  dark: string;
  light: string;
}

export interface ImageColorState {
  invert: boolean;
  duotone: DuotoneColors | null;
  /** Hue rotation in [-1, 1] (maps to -180°..180°). */
  hue: number;
  /** Brightness in [-1, 1]. */
  brightness: number;
  /** Contrast in [-1, 1]. */
  contrast: number;
  /** Saturation in [-1, 1]. */
  saturation: number;
}

export const DEFAULT_IMAGE_COLOR_STATE: ImageColorState = {
  invert: false,
  duotone: null,
  hue: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
};

export const DEFAULT_DUOTONE: DuotoneColors = {
  dark: "#1b1a19",
  light: "#df3656",
};

/**
 * Sample representative shadow (`dark`) and highlight (`light`) colors from
 * RGBA pixel data, ignoring transparent pixels and averaging the 10–25%
 * darkest and 75–90% brightest opaque pixels so single black/white specks
 * don't skew the result.
 */
export function sampleDuotoneFromPixels(data: Uint8ClampedArray): DuotoneColors {
  const opaque: { luma: number; r: number; g: number; b: number }[] = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 64) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    opaque.push({ luma: r * LUMA_R + g * LUMA_G + b * LUMA_B, r, g, b });
  }
  if (opaque.length < 4) return { ...DEFAULT_DUOTONE };
  opaque.sort((a, b) => a.luma - b.luma);

  const avgSlice = (startRatio: number, endRatio: number): string => {
    const start = Math.floor(opaque.length * startRatio);
    const end = Math.max(start + 1, Math.floor(opaque.length * endRatio));
    let r = 0, g = 0, b = 0;
    for (let i = start; i < end; i++) {
      r += opaque[i].r;
      g += opaque[i].g;
      b += opaque[i].b;
    }
    const n = end - start;
    return rgbToHex(r / n, g / n, b / n);
  };

  return {
    dark: avgSlice(0.1, 0.25),
    light: avgSlice(0.75, 0.9),
  };
}

/**
 * Sample an image's own dark/light tones from its original (unfiltered) element
 * to seed Duotone. Falls back to `DEFAULT_DUOTONE` for cross-origin images.
 */
export function sampleImageDuotoneColors(image: fabric.FabricImage): DuotoneColors {
  try {
    const el = ((image as unknown as { _originalElement?: CanvasImageSource })._originalElement
      ?? image.getElement()) as HTMLImageElement;
    const w = image.width || el.naturalWidth || 0;
    const h = image.height || el.naturalHeight || 0;
    if (!w || !h) return { ...DEFAULT_DUOTONE };
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ...DEFAULT_DUOTONE };
    ctx.drawImage(el, image.cropX || 0, image.cropY || 0, w, h, 0, 0, size, size);
    return sampleDuotoneFromPixels(ctx.getImageData(0, 0, size, size).data);
  } catch {
    return { ...DEFAULT_DUOTONE };
  }
}

/**
 * Build a Fabric v6 5x4 ColorMatrix mapping pixel luminance to [darkHex..lightHex]
 * while leaving alpha untouched.
 */
export function duotoneMatrix(darkHex: string, lightHex: string): number[] {
  const d = hexToRgb(darkHex) ?? [27, 26, 25];
  const l = hexToRgb(lightHex) ?? [223, 54, 86];
  const [dr, dg, db] = [d[0] / 255, d[1] / 255, d[2] / 255];
  const [rr, rg, rb] = [l[0] / 255 - dr, l[1] / 255 - dg, l[2] / 255 - db];
  return [
    rr * LUMA_R, rr * LUMA_G, rr * LUMA_B, 0, dr,
    rg * LUMA_R, rg * LUMA_G, rg * LUMA_B, 0, dg,
    rb * LUMA_R, rb * LUMA_G, rb * LUMA_B, 0, db,
    0, 0, 0, 1, 0,
  ];
}

/**
 * Recover `{ dark, light }` hex colors from a ColorMatrix produced by `duotoneMatrix`.
 * Returns null if the matrix is not a luminance-based duotone matrix.
 */
export function parseDuotoneMatrix(matrix: readonly number[]): DuotoneColors | null {
  if (matrix.length !== 20) return null;
  const checkRow = (base: number): [number, number] | null => {
    const rCoef = matrix[base];
    const gCoef = matrix[base + 1];
    const bCoef = matrix[base + 2];
    const offset = matrix[base + 4];
    const delta = rCoef / LUMA_R;
    if (
      Math.abs(gCoef - delta * LUMA_G) > 1e-3 ||
      Math.abs(bCoef - delta * LUMA_B) > 1e-3 ||
      Math.abs(matrix[base + 3]) > 1e-3
    ) {
      return null;
    }
    return [offset, offset + delta];
  };
  const r = checkRow(0);
  const g = checkRow(5);
  const b = checkRow(10);
  if (!r || !g || !b) return null;
  return {
    dark: rgbToHex(r[0] * 255, g[0] * 255, b[0] * 255),
    light: rgbToHex(r[1] * 255, g[1] * 255, b[1] * 255),
  };
}

export function isDefaultImageColorState(state: ImageColorState): boolean {
  return (
    !state.invert &&
    state.duotone === null &&
    Math.abs(state.hue) < 1e-4 &&
    Math.abs(state.brightness) < 1e-4 &&
    Math.abs(state.contrast) < 1e-4 &&
    Math.abs(state.saturation) < 1e-4
  );
}

/**
 * Read current image color controls from a FabricImage's `filters` array.
 */
export function readImageColorState(filters: readonly unknown[] | undefined): ImageColorState {
  const state: ImageColorState = { ...DEFAULT_IMAGE_COLOR_STATE };
  if (!filters) return state;
  for (const raw of filters) {
    const f = raw as { type?: string; brightness?: number; contrast?: number; saturation?: number; rotation?: number; matrix?: number[] };
    const type = f?.type;
    if (type === "Invert") {
      state.invert = true;
    } else if (type === "Brightness" && typeof f.brightness === "number") {
      state.brightness = f.brightness;
    } else if (type === "Contrast" && typeof f.contrast === "number") {
      state.contrast = f.contrast;
    } else if (type === "Saturation" && typeof f.saturation === "number") {
      state.saturation = f.saturation;
    } else if (type === "HueRotation" && typeof f.rotation === "number") {
      state.hue = f.rotation;
    } else if (type === "ColorMatrix" && Array.isArray(f.matrix)) {
      const parsed = parseDuotoneMatrix(f.matrix);
      if (parsed) state.duotone = parsed;
    }
  }
  return state;
}

/**
 * Build the serializable Fabric v6 `filters` array for an `ImageColorState`.
 */
export function buildImageFilters(state: ImageColorState): fabric.filters.BaseFilter<string>[] {
  const out: fabric.filters.BaseFilter<string>[] = [];
  if (Math.abs(state.brightness) >= 1e-4) {
    out.push(new fabric.filters.Brightness({ brightness: state.brightness }));
  }
  if (Math.abs(state.contrast) >= 1e-4) {
    out.push(new fabric.filters.Contrast({ contrast: state.contrast }));
  }
  if (Math.abs(state.saturation) >= 1e-4) {
    out.push(new fabric.filters.Saturation({ saturation: state.saturation }));
  }
  if (Math.abs(state.hue) >= 1e-4) {
    out.push(new fabric.filters.HueRotation({ rotation: state.hue }));
  }
  if (state.invert) {
    out.push(new fabric.filters.Invert());
  }
  if (state.duotone) {
    out.push(new fabric.filters.ColorMatrix({
      matrix: duotoneMatrix(state.duotone.dark, state.duotone.light),
    }));
  }
  return out;
}
