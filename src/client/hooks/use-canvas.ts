import { useState, useCallback, useRef, useEffect } from "preact/hooks";
import { readCanvas, same } from "../../shared/canvas-merge";
import { remoteGeometry, type DesignCanvas, type Geometry } from "../lib/design-canvas";
import { listenToCanvasClipboard } from "../lib/canvas-clipboard";
import { fitAll, fitText } from "../lib/fit-text";
import * as fabric from "fabric";
import type { Template, BrandKit } from "../types";
import { reflowCanvas, type Dimensions } from "../resize";
import { buildColorMap, brandFontFor, isHex } from "../lib/brand";
import { moveToPage, pageUnderObject, watchPagePreview } from "../lib/page-drag";
import { downloadDataURL, exportPagesToPDF, renderPageToPNG, slugify } from "../lib/export";
import { SPLIT_MAX_EDGE, alphaBounds, placeLayer, registration, sameBox, MIN_REGISTRATION, type Bounds } from "../lib/layers";
import { buildImageFilters, replaceVectorColor, type ImageColorState } from "../lib/color-edits";
import {
  NUDGE_COMMIT_DELAY_MS,
  applyNudgeToObject,
  arrowNudgeDelta,
} from "../lib/canvas-nudge";
import { applyZoomControlMetrics } from "../lib/image-controls";
import {
  createCropControls,
  cropBoxCanvasCenter,
  renderImageWithCropOverlay,
  withRestoredCrop,
  type CropBox,
} from "../lib/image-crop";
import {
  DEFAULT_BRUSH_SIZE,
  DEFAULT_PIXEL_SIZE,
  MAX_BRUSH_SIZE,
  MIN_BRUSH_SIZE,
  brushSizeInImagePixels,
  buildMosaicBuffer,
  canvasPointToImagePoint,
  compositePixelatedPreview,
  drawStrokeOnMask,
  hasPixelateStrokes,
  maskDimensions,
  pixelGridDimensions,
  replayStrokesOnMask,
  type BrushMode,
  type BrushStroke,
} from "../lib/pixelate-brush";
import { api } from "../api";

const MAX_HISTORY = 50;

const TEXT_PRESETS = {
  heading: { text: "Add a heading", fontSize: 48, fontWeight: "700", fontFamily: "Montserrat" },
  subheading: { text: "Add a subheading", fontSize: 32, fontWeight: "500", fontFamily: "Inter" },
  body: { text: "Add body text", fontSize: 18, fontWeight: "400", fontFamily: "Inter" },
} as const;

const SHAPE_DEFAULTS = {
  fill: "#9a9893",
  stroke: "",
  strokeWidth: 0,
  opacity: 1,
};

interface CanvasHistory {
  entries: { json: string; transfer?: readonly [string, string] }[];
  index: number;
}

// A page transfer crosses both undo stacks together. If either page has a
// newer edit, undo that edit first so restoring the pair preserves it.
function historyStep(histories: Map<string, CanvasHistory>, id: string, direction: -1 | 1) {
  const history = histories.get(id);
  if (!history?.entries[history.index + direction]) return [];
  const edge = history.index + (direction === 1 ? 1 : 0);
  const transfer = history.entries[edge].transfer;
  if (!transfer) return [id];
  const paired = transfer.every(pageId => {
    const other = histories.get(pageId);
    return other?.entries[other.index + (direction === 1 ? 1 : 0)]?.transfer === transfer
      && !!other.entries[other.index + direction];
  });
  return paired ? transfer : [];
}

export function useCanvasState(onChange: (immediate?: boolean) => void = () => {}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const canvasMapRef = useRef<Map<string, DesignCanvas>>(new Map());
  const historyMapRef = useRef<Map<string, CanvasHistory>>(new Map());
  const [activeCanvasId, setActiveCanvasId] = useState<string | null>(null);
  const activeCanvasIdRef = useRef<string | null>(null);
  const [selectedObject, setSelectedObject] = useState<fabric.FabricObject | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(1080);
  const [canvasHeight, setCanvasHeight] = useState(1080);
  const canvasWidthRef = useRef(1080);
  const canvasHeightRef = useRef(1080);
  // A resize spans every page at once, so it cannot be expressed in the
  // per-page undo stacks. It gets one snapshot of its own instead.
  const resizeSnapshotRef = useRef<
    { width: number; height: number; pages: Map<string, string> } | null
  >(null);
  const [canUndoResize, setCanUndoResize] = useState(false);
  const [manualZoom, setZoom] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const zoom = manualZoom ?? fitScale;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [exporting, setExporting] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const isRestoringRef = useRef<Set<string>>(new Set());

  interface PixelateSession {
    pageId: string;
    canvas: DesignCanvas;
    image: fabric.FabricImage;
    origElement: CanvasImageSource;
    origCropX: number;
    origCropY: number;
    origWidth: number;
    origHeight: number;
    matrix: number[];
    maskCanvas: HTMLCanvasElement;
    maskScale: number;
    previewCanvas: HTMLCanvasElement;
    mosaicBuffer: HTMLCanvasElement;
    strokes: BrushStroke[];
    activeStroke: BrushStroke | null;
    prevSelection: boolean;
    prevDefaultCursor: string;
    prevHoverCursor: string;
    prevObjectFlags: { obj: fabric.FabricObject; selectable: boolean; evented: boolean }[];
    lastCursor: { x: number; y: number } | null;
    detach: () => void;
  }

  const pixelateSessionRef = useRef<PixelateSession | null>(null);
  const [pixelateBrushActive, setPixelateBrushActive] = useState(false);
  const [pixelateMode, setPixelateMode] = useState<BrushMode>("pixelate");
  const [pixelateBrushSize, setPixelateBrushSize] = useState(DEFAULT_BRUSH_SIZE);
  const [pixelatePixelSize, setPixelatePixelSize] = useState(DEFAULT_PIXEL_SIZE);
  const [pixelateStrokeCount, setPixelateStrokeCount] = useState(0);
  const [pixelateHasChanges, setPixelateHasChanges] = useState(false);
  const [pixelateApplying, setPixelateApplying] = useState(false);
  const [pixelateError, setPixelateError] = useState<string | null>(null);
  const pixelateModeRef = useRef<BrushMode>(pixelateMode);
  pixelateModeRef.current = pixelateMode;
  const pixelateBrushSizeRef = useRef<number>(pixelateBrushSize);
  pixelateBrushSizeRef.current = pixelateBrushSize;
  const pixelatePixelSizeRef = useRef<number>(pixelatePixelSize);
  pixelatePixelSizeRef.current = pixelatePixelSize;

  const drawBrushCursor = useCallback((session: PixelateSession, scenePoint: { x: number; y: number } | null) => {
    const { canvas } = session;
    const ctx = canvas.getTopContext();
    canvas.clearContext(ctx);
    if (!scenePoint) return;
    const radius = pixelateBrushSizeRef.current / 2;
    const isRestore = pixelateModeRef.current === "restore";
    ctx.save();
    ctx.transform(...canvas.viewportTransform);
    ctx.beginPath();
    ctx.arc(scenePoint.x, scenePoint.y, radius, 0, Math.PI * 2);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    if (isRestore) ctx.setLineDash([6, 4]);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(scenePoint.x, scenePoint.y, radius, 0, Math.PI * 2);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = "rgba(27, 26, 25, 0.9)";
    if (isRestore) ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.restore();
  }, []);

  const teardownPixelateSession = useCallback((restoreOriginal: boolean, reselect = true) => {
    const session = pixelateSessionRef.current;
    if (!session) return;
    pixelateSessionRef.current = null;
    session.detach();
    session.canvas.clearContext(session.canvas.getTopContext());
    session.canvas.selection = session.prevSelection;
    session.canvas.defaultCursor = session.prevDefaultCursor;
    session.canvas.hoverCursor = session.prevHoverCursor;
    for (const { obj, selectable, evented } of session.prevObjectFlags) {
      obj.set({ selectable, evented });
    }
    if (restoreOriginal) {
      session.image.setElement(session.origElement as HTMLImageElement, {
        width: session.origWidth,
        height: session.origHeight,
      });
      session.image.set({ cropX: session.origCropX, cropY: session.origCropY, dirty: true });
    }
    if (reselect && session.canvas.getObjects().includes(session.image)) {
      session.canvas.setActiveObject(session.image);
      setSelectedObject(session.image);
    }
    session.canvas.requestRenderAll();
    setPixelateBrushActive(false);
    setPixelateStrokeCount(0);
    setPixelateHasChanges(false);
    setPixelateApplying(false);
  }, []);

  interface CropSession {
    pageId: string;
    canvas: DesignCanvas;
    image: fabric.FabricImage;
    naturalWidth: number;
    naturalHeight: number;
    origCrop: CropBox;
    origCenter: fabric.Point;
    origControls: Record<string, fabric.Control>;
    origRender: (ctx: CanvasRenderingContext2D) => void;
    origObjectCaching: boolean;
    origLockMovementX: boolean;
    origLockMovementY: boolean;
    prevSelection: boolean;
    prevObjectFlags: { obj: fabric.FabricObject; selectable: boolean; evented: boolean }[];
    detach: () => void;
  }

  const cropSessionRef = useRef<CropSession | null>(null);
  const [cropActive, setCropActive] = useState(false);
  const nudgeCommitRef = useRef<{ pageId: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => () => {
    if (nudgeCommitRef.current) {
      clearTimeout(nudgeCommitRef.current.timer);
      nudgeCommitRef.current = null;
    }
  }, []);

  const teardownCropSession = useCallback((restoreOriginal: boolean, reselect = true) => {
    const session = cropSessionRef.current;
    if (!session) return;
    cropSessionRef.current = null;
    session.detach();
    const { image, canvas } = session;
    image.controls = session.origControls;
    image._render = session.origRender;
    image.set({
      objectCaching: session.origObjectCaching,
      lockMovementX: session.origLockMovementX,
      lockMovementY: session.origLockMovementY,
      dirty: true,
    });
    if (restoreOriginal) {
      image.set({
        cropX: session.origCrop.cropX,
        cropY: session.origCrop.cropY,
        width: session.origCrop.width,
        height: session.origCrop.height,
        dirty: true,
      });
      image.setPositionByOrigin(session.origCenter, "center", "center");
    }
    applyZoomControlMetrics(image, zoomRef.current);
    canvas.selection = session.prevSelection;
    for (const { obj, selectable, evented } of session.prevObjectFlags) {
      obj.set({ selectable, evented });
    }
    if (reselect && canvas.getObjects().includes(image)) {
      canvas.setActiveObject(image);
      setSelectedObject(image);
    }
    canvas.requestRenderAll();
    setCropActive(false);
  }, []);

  // Helper to get the active canvas
  const getActiveCanvas = useCallback((): fabric.Canvas | null => {
    const id = activeCanvasIdRef.current;
    if (!id) return null;
    return canvasMapRef.current.get(id) ?? null;
  }, []);

  // Update undo/redo state for active canvas
  const updateUndoRedoState = useCallback(() => {
    const pageId = activeCanvasIdRef.current;
    if (!pageId) return;
    setCanUndo(historyStep(historyMapRef.current, pageId, -1).length > 0);
    setCanRedo(historyStep(historyMapRef.current, pageId, 1).length > 0);
  }, []);

  const serializeCanvasStable = useCallback((pageId: string, canvas: fabric.Canvas): string => {
    const session = cropSessionRef.current;
    if (!session || session.pageId !== pageId || !canvas.getObjects().includes(session.image)) {
      return JSON.stringify(canvas.toJSON());
    }
    return withRestoredCrop(
      session.image,
      session.origCrop,
      session.origCenter,
      { width: session.naturalWidth, height: session.naturalHeight },
      () => JSON.stringify(canvas.toJSON()),
    );
  }, []);

  const saveHistory = useCallback((pageId: string, transfer?: readonly [string, string], immediate = false) => {
    if (isRestoringRef.current.has(pageId)) return;
    const canvas = canvasMapRef.current.get(pageId);
    if (!canvas) return;
    if (nudgeCommitRef.current?.pageId === pageId) {
      clearTimeout(nudgeCommitRef.current.timer);
      nudgeCommitRef.current = null;
    }
    // An edit lands on top of the resize. Restoring the snapshot would now
    // throw this work away too, so the resize stops being undoable here.
    if (resizeSnapshotRef.current) {
      resizeSnapshotRef.current = null;
      setCanUndoResize(false);
    }
    const json = serializeCanvasStable(pageId, canvas);
    let hist = historyMapRef.current.get(pageId);
    if (!hist) {
      hist = { entries: [], index: -1 };
      historyMapRef.current.set(pageId, hist);
    }
    // Truncate forward history
    hist.entries = hist.entries.slice(0, hist.index + 1);
    hist.entries.push({json, transfer});
    if (hist.entries.length > MAX_HISTORY) {
      hist.entries.shift();
    } else {
      hist.index = hist.entries.length - 1;
    }
    updateUndoRedoState();
    onChangeRef.current(immediate);
  }, [updateUndoRedoState, serializeCanvasStable]);

  const flushNudgeHistory = useCallback((onlyPageId?: string) => {
    const pending = nudgeCommitRef.current;
    if (!pending) return;
    if (onlyPageId && pending.pageId !== onlyPageId) return;
    clearTimeout(pending.timer);
    nudgeCommitRef.current = null;
    saveHistory(pending.pageId);
  }, [saveHistory]);

  const scheduleNudgeHistory = useCallback((pageId: string) => {
    const pending = nudgeCommitRef.current;
    if (pending) {
      clearTimeout(pending.timer);
      nudgeCommitRef.current = null;
      if (pending.pageId !== pageId) {
        saveHistory(pending.pageId);
      }
    }
    // A nudge is an edit on top of any resize snapshot and must dirty autosave
    // immediately so a remote refresh within the history debounce window cannot
    // drop the unsaved move.
    if (resizeSnapshotRef.current) {
      resizeSnapshotRef.current = null;
      setCanUndoResize(false);
    }
    onChangeRef.current();
    const timer = setTimeout(() => {
      if (nudgeCommitRef.current?.timer === timer) {
        nudgeCommitRef.current = null;
        saveHistory(pageId);
      }
    }, NUDGE_COMMIT_DELAY_MS);
    nudgeCommitRef.current = { pageId, timer };
  }, [saveHistory]);

  const commitCropSession = useCallback((reselect = true) => {
    const session = cropSessionRef.current;
    if (!session) return;
    const { pageId, image, origCrop } = session;
    const changed =
      Math.abs((image.cropX || 0) - origCrop.cropX) > 1e-3 ||
      Math.abs((image.cropY || 0) - origCrop.cropY) > 1e-3 ||
      Math.abs((image.width || 0) - origCrop.width) > 1e-3 ||
      Math.abs((image.height || 0) - origCrop.height) > 1e-3;
    teardownCropSession(false, reselect);
    if (changed) {
      saveHistory(pageId);
      bumpSelection();
    }
  }, [teardownCropSession, saveHistory]);

  const unregisterCanvas = useCallback((pageId: string) => {
    if (nudgeCommitRef.current?.pageId === pageId) {
      clearTimeout(nudgeCommitRef.current.timer);
      nudgeCommitRef.current = null;
    }
    if (pixelateSessionRef.current?.pageId === pageId) {
      teardownPixelateSession(true, false);
    }
    if (cropSessionRef.current?.pageId === pageId) {
      teardownCropSession(true, false);
    }
    canvasMapRef.current.delete(pageId);
    historyMapRef.current.delete(pageId);
    updateUndoRedoState();
    // The snapshot holds JSON keyed by page id. Once a page it captured is
    // gone -- page deleted, or the editor left for another design -- it can no
    // longer be restored onto the canvases that are actually mounted.
    if (resizeSnapshotRef.current?.pages.has(pageId)) {
      resizeSnapshotRef.current = null;
      setCanUndoResize(false);
    }
  }, [updateUndoRedoState, teardownPixelateSession, teardownCropSession]);

  const setActiveCanvas = useCallback((pageId: string) => {
    const prevId = activeCanvasIdRef.current;
    if (prevId === pageId) return;
    flushNudgeHistory();
    if (pixelateSessionRef.current) {
      teardownPixelateSession(true, false);
    }
    if (cropSessionRef.current) {
      commitCropSession(false);
    }

    // Clear selection on previous canvas
    if (prevId) {
      const prevCanvas = canvasMapRef.current.get(prevId);
      if (prevCanvas) {
        prevCanvas.discardActiveObject();
        prevCanvas.requestRenderAll();
      }
    }

    activeCanvasIdRef.current = pageId;
    setActiveCanvasId(pageId);
    setSelectedObject(null);
    updateUndoRedoState();
  }, [updateUndoRedoState, flushNudgeHistory, teardownPixelateSession, commitCropSession]);

  const registerCanvas = useCallback((pageId: string, canvas: DesignCanvas) => {
    canvasMapRef.current.set(pageId, canvas);
    if (pageId === activeCanvasIdRef.current) setSelectionVersion(v => v + 1);

    // Selection events
    canvas.on("selection:created", (e) => {
      if (activeCanvasIdRef.current === pageId) {
        setSelectedObject(e.selected?.[0] ?? null);
      }
    });
    canvas.on("selection:updated", (e) => {
      if (activeCanvasIdRef.current === pageId) {
        setSelectedObject(e.selected?.[0] ?? null);
      }
    });
    canvas.on("selection:cleared", () => {
      if (activeCanvasIdRef.current === pageId && !pixelateSessionRef.current && !cropSessionRef.current) {
        setSelectedObject(null);
      }
    });

    // History events
    canvas.on("mouse:down", () => flushNudgeHistory(pageId));
    canvas.on("object:added", () => saveHistory(pageId));
    canvas.on("object:modified", ({ target, action }) => {
      if (cropSessionRef.current?.canvas === canvas) return;
      const destination = action === "drag" && pageUnderObject(canvas, target, canvasMapRef.current);
      if (!destination || isRestoringRef.current.has(destination.id)) {
        saveHistory(pageId, undefined, action === "drag");
        return;
      }
      const pair = [pageId, destination.id] as const;
      pair.forEach(id => isRestoringRef.current.add(id));
      try {
        const selection = moveToPage(canvas, target, destination);
        setActiveCanvas(destination.id);
        destination.canvas.setActiveObject(selection);
      } finally {
        pair.forEach(id => isRestoringRef.current.delete(id));
      }
      for (const id of pair) saveHistory(id, pair, true);
    });
    canvas.on("object:removed", () => saveHistory(pageId));
    canvas.on("text:changed", (e) => {
      // A fitted text shrinks as it is typed, so the layout never gets a line it has no room for.
      if (e.target && fitText(e.target)) canvas.requestRenderAll();
      onChangeRef.current();
    });

    const json = JSON.stringify(canvas.toJSON());
    historyMapRef.current.set(pageId, { entries: [{json}], index: 0 });
    updateUndoRedoState();
    return watchPagePreview(canvas, canvasMapRef.current);
  }, [saveHistory, flushNudgeHistory, setActiveCanvas, updateUndoRedoState]);

  // ── Text ────────────────────────────────────────────────────────────

  const addText = useCallback(
    (preset: "heading" | "subheading" | "body") => {
      flushNudgeHistory();
      if (cropSessionRef.current) commitCropSession(false);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      const cfg = TEXT_PRESETS[preset];
      const text = new fabric.Textbox(cfg.text, {
        left: canvasWidth / 2 - 200,
        top: canvasHeight / 2 - 30,
        width: 400,
        fontSize: cfg.fontSize,
        fontWeight: cfg.fontWeight,
        fontFamily: cfg.fontFamily,
        fill: "#000000",
        textAlign: "center",
        editable: true,
      });
      canvas.add(text);
      canvas.setActiveObject(text);
      canvas.requestRenderAll();
    },
    [getActiveCanvas, canvasWidth, canvasHeight, commitCropSession, flushNudgeHistory]
  );

  // ── Shapes ──────────────────────────────────────────────────────────

  const addShape = useCallback(
    (type: "rect" | "circle" | "line" | "triangle") => {
      flushNudgeHistory();
      if (cropSessionRef.current) commitCropSession(false);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      let obj: fabric.FabricObject;
      const cx = canvasWidth / 2;
      const cy = canvasHeight / 2;

      switch (type) {
        case "rect":
          obj = new fabric.Rect({
            left: cx - 75,
            top: cy - 75,
            width: 150,
            height: 150,
            rx: 8,
            ry: 8,
            ...SHAPE_DEFAULTS,
          });
          break;
        case "circle":
          obj = new fabric.Circle({
            left: cx - 60,
            top: cy - 60,
            radius: 60,
            ...SHAPE_DEFAULTS,
          });
          break;
        case "triangle":
          obj = new fabric.Triangle({
            left: cx - 60,
            top: cy - 60,
            width: 120,
            height: 120,
            ...SHAPE_DEFAULTS,
          });
          break;
        case "line":
          obj = new fabric.Line([cx - 100, cy, cx + 100, cy], {
            stroke: "#1b1a19",
            strokeWidth: 3,
            fill: "",
          });
          break;
        default:
          return;
      }
      canvas.add(obj);
      canvas.setActiveObject(obj);
      canvas.requestRenderAll();
    },
    [getActiveCanvas, canvasWidth, canvasHeight, commitCropSession, flushNudgeHistory]
  );

  // ── Images ──────────────────────────────────────────────────────────

  const addImage = useCallback(
    async (url: string) => {
      flushNudgeHistory();
      if (cropSessionRef.current) commitCropSession(false);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      try {
        const img = await fabric.FabricImage.fromURL(url, { crossOrigin: "anonymous" });
        const scale = Math.min(
          (canvasWidth * 0.6) / (img.width || 1),
          (canvasHeight * 0.6) / (img.height || 1),
          1
        );
        img.set({
          left: canvasWidth / 2 - ((img.width || 0) * scale) / 2,
          top: canvasHeight / 2 - ((img.height || 0) * scale) / 2,
          scaleX: scale,
          scaleY: scale,
        });
        canvas.add(img);
        canvas.setActiveObject(img);
        canvas.requestRenderAll();
      } catch (e) {
        console.error("Failed to load image:", e);
      }
    },
    [getActiveCanvas, canvasWidth, canvasHeight, commitCropSession, flushNudgeHistory]
  );

  const addSvg = useCallback(
    async (svg: string) => {
      flushNudgeHistory();
      if (cropSessionRef.current) commitCropSession(false);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      const { objects, options } = await fabric.loadSVGFromString(svg);
      const valid = objects.filter((o): o is fabric.FabricObject => o !== null);
      if (valid.length === 0) {
        throw new Error("The generated SVG had no drawable elements.");
      }
      const element = fabric.util.groupSVGElements(valid, options);
      const targetMax = Math.min(canvasWidth, canvasHeight) * 0.35;
      const w = Math.max(1, element.width || 1);
      const h = Math.max(1, element.height || 1);
      const scale = targetMax / Math.max(w, h);
      element.set({ scaleX: scale, scaleY: scale });
      element.setPositionByOrigin(new fabric.Point(canvasWidth / 2, canvasHeight / 2), "center", "center");
      element.setCoords();
      canvas.add(element);
      canvas.setActiveObject(element);
      canvas.requestRenderAll();
    },
    [getActiveCanvas, canvasWidth, canvasHeight, commitCropSession, flushNudgeHistory]
  );

  /** Add a transparent-background illustration, trimming empty alpha padding
   *  with Fabric crop so the selection handles hug the artwork tightly. */
  const addTrimmedImage = useCallback(
    async (url: string) => {
      flushNudgeHistory();
      if (cropSessionRef.current) commitCropSession(false);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      const img = await fabric.FabricImage.fromURL(url, { crossOrigin: "anonymous" });
      const el = img.getElement() as HTMLImageElement;
      const w = el.naturalWidth || img.width || 1;
      const h = el.naturalHeight || img.height || 1;
      try {
        const probe = document.createElement("canvas");
        probe.width = w;
        probe.height = h;
        const ctx = probe.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(el, 0, 0);
          const box = alphaBounds(ctx.getImageData(0, 0, w, h).data, w, h);
          if (box) {
            img.set({ cropX: box.x, cropY: box.y, width: box.width, height: box.height });
          }
        }
      } catch {
        // Keep full bounds if pixel read fails
      }
      const scale = Math.min(
        (canvasWidth * 0.45) / (img.width || 1),
        (canvasHeight * 0.45) / (img.height || 1),
        1
      );
      img.set({ scaleX: scale, scaleY: scale });
      img.setPositionByOrigin(new fabric.Point(canvasWidth / 2, canvasHeight / 2), "center", "center");
      img.setCoords();
      canvas.add(img);
      canvas.setActiveObject(img);
      canvas.requestRenderAll();
    },
    [getActiveCanvas, canvasWidth, canvasHeight, commitCropSession, flushNudgeHistory]
  );

  // ── Split into layers ───────────────────────────────────────────────

  const [splitting, setSplitting] = useState(false);
  const splittingRef = useRef(false);
  splittingRef.current = splitting;
  const [splitError, setSplitError] = useState<string | null>(null);
  // An error belongs to the image it was about; a new selection starts clean.
  useEffect(() => setSplitError(null), [selectedObject]);

  /**
   * Replace the selected image with the layers the image model splits it into,
   * in its place in the stack, as one undo step. Waits for the model, which can
   * take a minute or more; the image stays editable meanwhile, and the result
   * is dropped if the image was deleted in the meantime.
   */
  const splitSelectedImage = useCallback(async () => {
    const canvas = getActiveCanvas();
    const pageId = activeCanvasIdRef.current;
    const image = selectedObject;
    if (!canvas || !pageId || !(image instanceof fabric.FabricImage) || splitting) return;
    setSplitting(true);
    setSplitError(null);
    try {
      const element = image.getElement() as HTMLImageElement;
      const width = image.width || element.naturalWidth;
      const height = image.height || element.naturalHeight;
      // The model answers at about 2K, so a larger image only costs upload size
      // (a 12 MP photo as PNG would pass the 15 MB limit). Layers are placed by
      // ratio to the image, so the sent size does not affect placement.
      const fit = Math.min(1, SPLIT_MAX_EDGE / Math.max(width, height));
      const draw = document.createElement("canvas");
      draw.width = Math.round(width * fit);
      draw.height = Math.round(height * fit);
      draw.getContext("2d")!.drawImage(element, image.cropX || 0, image.cropY || 0, width, height, 0, 0, draw.width, draw.height);
      let source: string;
      try {
        source = draw.toDataURL("image/png");
      } catch {
        throw new Error("This image comes from another site and can't be read. Upload it, then split it.");
      }
      const { layers } = await api<{ layers: { url: string; background: boolean }[] }>(
        "POST", "/api/layers/split", { image: source, name: "Split image" },
      );
      const sourcePixels = { data: draw.getContext("2d")!.getImageData(0, 0, draw.width, draw.height).data, width: draw.width, height: draw.height };
      const loaded = await Promise.all(layers.map(async ({ url, background }) => {
        const layer = await fabric.FabricImage.fromURL(url, { crossOrigin: "anonymous" });
        const el = layer.getElement() as HTMLImageElement;
        const w = el.naturalWidth, h = el.naturalHeight;
        if (background) return { layer, w, h, box: { x: 0, y: 0, width: w, height: h } as Bounds, background };
        const read = document.createElement("canvas");
        read.width = w;
        read.height = h;
        const ctx = read.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(el, 0, 0);
        const data = ctx.getImageData(0, 0, w, h).data;
        const box = alphaBounds(data, w, h);
        if (!box) return null;
        // A layer the model moved or enlarged would land in the wrong place, and
        // leaving it out would lose that element: the whole split is refused.
        if (registration(sourcePixels, { data, width: w, height: h }) < MIN_REGISTRATION) {
          throw new Error("The image model moved an element while splitting. Try again.");
        }
        return { layer, w, h, box, background };
      }));
      const kept: NonNullable<(typeof loaded)[number]>[] = [];
      for (const entry of loaded) {
        if (entry && !kept.some(other => !other.background && !entry.background && sameBox(other.box, entry.box))) kept.push(entry);
      }
      if (!kept.some(entry => !entry.background)) {
        throw new Error("The image model found nothing to separate from the background. Try another image.");
      }
      const placed = kept.map(({ layer, w, h, box }) => {
        const place = placeLayer(
          { matrix: image.calcTransformMatrix(), width, height, scaleX: image.scaleX, scaleY: image.scaleY },
          w, h, box,
        );
        layer.set({
          cropX: box.x, cropY: box.y, width: box.width, height: box.height,
          scaleX: place.scaleX, scaleY: place.scaleY,
          angle: image.angle, flipX: image.flipX, flipY: image.flipY,
          skewX: image.skewX, skewY: image.skewY, opacity: image.opacity,
        });
        layer.setPositionByOrigin(new fabric.Point(place.center.x, place.center.y), "center", "center");
        layer.setCoords();
        return layer;
      });
      const index = canvas.getObjects().indexOf(image);
      if (index < 0 || canvasMapRef.current.get(pageId) !== canvas) return;
      isRestoringRef.current.add(pageId);
      try {
        canvas.discardActiveObject();
        canvas.remove(image);
        canvas.insertAt(index, ...placed);
      } finally {
        isRestoringRef.current.delete(pageId);
      }
      saveHistory(pageId);
      if (activeCanvasIdRef.current === pageId) {
        canvas.setActiveObject(new fabric.ActiveSelection(placed, { canvas }));
      }
      canvas.requestRenderAll();
    } catch (error) {
      // A gateway timeout answers with an HTML page, which fails to parse as JSON.
      setSplitError(error instanceof Error && !(error instanceof SyntaxError)
        ? error.message : "The split didn't finish. Try again.");
    } finally {
      setSplitting(false);
    }
  }, [getActiveCanvas, selectedObject, splitting, saveHistory]);

  // ── Pixelate brush ──────────────────────────────────────────────────

  useEffect(() => setPixelateError(null), [selectedObject]);

  useEffect(() => () => teardownPixelateSession(true, false), [teardownPixelateSession]);

  // Live-update mosaic blockiness when the pixel size slider moves.
  useEffect(() => {
    const session = pixelateSessionRef.current;
    if (!session) return;
    const grid = pixelGridDimensions(session.origWidth, session.origHeight, pixelatePixelSize, session.matrix);
    session.mosaicBuffer = buildMosaicBuffer(
      session.origElement,
      session.origCropX,
      session.origCropY,
      session.origWidth,
      session.origHeight,
      grid,
    );
    compositePixelatedPreview(
      session.previewCanvas,
      session.origElement,
      session.origCropX,
      session.origCropY,
      session.origWidth,
      session.origHeight,
      session.mosaicBuffer,
      session.maskCanvas,
    );
    session.image.set({ dirty: true });
    session.canvas.requestRenderAll();
  }, [pixelatePixelSize]);

  // Refresh the visible brush ring when size or mode changes via sliders or shortcuts.
  useEffect(() => {
    const session = pixelateSessionRef.current;
    if (session?.lastCursor) drawBrushCursor(session, session.lastCursor);
  }, [pixelateBrushSize, pixelateMode, drawBrushCursor]);

  const startPixelateBrush = useCallback(() => {
    flushNudgeHistory();
    const canvas = getActiveCanvas() as DesignCanvas | null;
    const pageId = activeCanvasIdRef.current;
    const image = selectedObject;
    if (!canvas || !pageId || !(image instanceof fabric.FabricImage) || pixelateSessionRef.current) return;
    if (canvas.getActiveObjects().length !== 1) return;

    setPixelateError(null);
    const origElement = image.getElement() as HTMLImageElement;
    const origCropX = image.cropX || 0;
    const origCropY = image.cropY || 0;
    const origWidth = Math.max(1, Math.round(image.width || origElement.naturalWidth || 1));
    const origHeight = Math.max(1, Math.round(image.height || origElement.naturalHeight || 1));
    const matrix = Array.from(image.calcTransformMatrix());

    // Fail fast if the image is cross-origin tainted so the user never paints
    // strokes that cannot be exported on Apply.
    const grid = pixelGridDimensions(origWidth, origHeight, pixelatePixelSizeRef.current, matrix);
    const mosaicBuffer = buildMosaicBuffer(origElement, origCropX, origCropY, origWidth, origHeight, grid);
    try {
      mosaicBuffer.toDataURL("image/png");
    } catch {
      setPixelateError("This image comes from another site and can't be edited. Upload it first.");
      return;
    }

    const maskInfo = maskDimensions(origWidth, origHeight);
    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = maskInfo.width;
    maskCanvas.height = maskInfo.height;

    const previewCanvas = document.createElement("canvas");
    previewCanvas.width = origWidth;
    previewCanvas.height = origHeight;
    compositePixelatedPreview(
      previewCanvas, origElement, origCropX, origCropY, origWidth, origHeight, mosaicBuffer, maskCanvas,
    );

    const prevSelection = canvas.selection;
    const prevDefaultCursor = canvas.defaultCursor;
    const prevHoverCursor = canvas.hoverCursor;
    const prevObjectFlags = canvas.getObjects().map((obj) => ({
      obj,
      selectable: Boolean(obj.selectable),
      evented: Boolean(obj.evented),
    }));

    const session: PixelateSession = {
      pageId,
      canvas,
      image,
      origElement,
      origCropX,
      origCropY,
      origWidth,
      origHeight,
      matrix,
      maskCanvas,
      maskScale: maskInfo.scale,
      previewCanvas,
      mosaicBuffer,
      strokes: [],
      activeStroke: null,
      prevSelection,
      prevDefaultCursor,
      prevHoverCursor,
      prevObjectFlags,
      lastCursor: null,
      detach: () => {},
    };

    const refreshPreview = () => {
      compositePixelatedPreview(
        session.previewCanvas,
        session.origElement,
        session.origCropX,
        session.origCropY,
        session.origWidth,
        session.origHeight,
        session.mosaicBuffer,
        session.maskCanvas,
      );
      session.image.set({ dirty: true });
      session.canvas.requestRenderAll();
    };

    const finishStroke = () => {
      if (!session.activeStroke) return;
      session.activeStroke = null;
      setPixelateStrokeCount(session.strokes.length);
      setPixelateHasChanges(hasPixelateStrokes(session.strokes));
    };

    const offDown = canvas.on("mouse:down", (opt) => {
      const sp = canvas.getScenePoint(opt.e);
      session.lastCursor = { x: sp.x, y: sp.y };
      drawBrushCursor(session, session.lastCursor);
      const pt = canvasPointToImagePoint(sp, session.matrix, session.origWidth, session.origHeight);
      if (!pt) return;
      const stroke: BrushStroke = {
        mode: pixelateModeRef.current,
        size: brushSizeInImagePixels(pixelateBrushSizeRef.current, session.matrix),
        points: [pt],
      };
      session.strokes.push(stroke);
      session.activeStroke = stroke;
      const ctx = session.maskCanvas.getContext("2d");
      if (ctx) drawStrokeOnMask(ctx, stroke, session.maskScale);
      refreshPreview();
    });

    const offMove = canvas.on("mouse:move", (opt) => {
      const sp = canvas.getScenePoint(opt.e);
      session.lastCursor = { x: sp.x, y: sp.y };
      drawBrushCursor(session, session.lastCursor);
      const active = session.activeStroke;
      if (!active) return;
      const pt = canvasPointToImagePoint(sp, session.matrix, session.origWidth, session.origHeight);
      if (!pt) return;
      const prev = active.points[active.points.length - 1];
      active.points.push(pt);
      const ctx = session.maskCanvas.getContext("2d");
      if (ctx) {
        drawStrokeOnMask(ctx, { mode: active.mode, size: active.size, points: [prev, pt] }, session.maskScale);
      }
      refreshPreview();
    });

    const offUp = canvas.on("mouse:up", finishStroke);
    const offOut = canvas.on("mouse:out", () => {
      session.lastCursor = null;
      drawBrushCursor(session, null);
    });
    window.addEventListener("pointerup", finishStroke);

    session.detach = () => {
      offDown();
      offMove();
      offUp();
      offOut();
      window.removeEventListener("pointerup", finishStroke);
    };

    pixelateSessionRef.current = session;
    canvas.selection = false;
    canvas.defaultCursor = "none";
    canvas.hoverCursor = "none";
    for (const { obj } of prevObjectFlags) obj.set({ selectable: false, evented: false });
    canvas.discardActiveObject();
    image.set({ cropX: 0, cropY: 0 });
    image.setElement(previewCanvas, { width: origWidth, height: origHeight });
    image.set({ dirty: true });
    canvas.requestRenderAll();

    setPixelateMode("pixelate");
    setPixelateStrokeCount(0);
    setPixelateHasChanges(false);
    setPixelateBrushActive(true);
  }, [getActiveCanvas, selectedObject, drawBrushCursor, flushNudgeHistory]);

  const undoPixelateStroke = useCallback(() => {
    const session = pixelateSessionRef.current;
    if (!session || session.strokes.length === 0) return;
    session.strokes.pop();
    replayStrokesOnMask(session.maskCanvas, session.strokes, session.maskScale);
    compositePixelatedPreview(
      session.previewCanvas,
      session.origElement,
      session.origCropX,
      session.origCropY,
      session.origWidth,
      session.origHeight,
      session.mosaicBuffer,
      session.maskCanvas,
    );
    session.image.set({ dirty: true });
    session.canvas.requestRenderAll();
    setPixelateStrokeCount(session.strokes.length);
    setPixelateHasChanges(hasPixelateStrokes(session.strokes));
  }, []);

  const clearPixelateStrokes = useCallback(() => {
    const session = pixelateSessionRef.current;
    if (!session || session.strokes.length === 0) return;
    session.strokes = [];
    session.activeStroke = null;
    replayStrokesOnMask(session.maskCanvas, session.strokes, session.maskScale);
    compositePixelatedPreview(
      session.previewCanvas,
      session.origElement,
      session.origCropX,
      session.origCropY,
      session.origWidth,
      session.origHeight,
      session.mosaicBuffer,
      session.maskCanvas,
    );
    session.image.set({ dirty: true });
    session.canvas.requestRenderAll();
    setPixelateStrokeCount(0);
    setPixelateHasChanges(false);
  }, []);

  const cancelPixelateBrush = useCallback(() => {
    setPixelateError(null);
    teardownPixelateSession(true, true);
  }, [teardownPixelateSession]);

  const applyPixelateBrush = useCallback(async () => {
    const session = pixelateSessionRef.current;
    if (!session || pixelateApplying) return;
    if (!hasPixelateStrokes(session.strokes)) {
      cancelPixelateBrush();
      return;
    }
    setPixelateApplying(true);
    setPixelateError(null);
    try {
      const blob = await new Promise<Blob>((resolve, reject) => {
        session.previewCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Could not encode pixelated image."))),
          "image/png",
        );
      });
      const form = new FormData();
      form.append("file", blob, "pixelated-image.png");
      const res = await fetch("/api/uploads", { method: "POST", body: form });
      const data = await res.json().catch(() => ({})) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || "Could not save pixelated image.");
      }
      // Guard against the session being cancelled while the upload was in flight.
      if (pixelateSessionRef.current !== session) return;

      await session.image.setSrc(data.url, { crossOrigin: "anonymous" });
      session.image.set({
        cropX: 0,
        cropY: 0,
        width: session.origWidth,
        height: session.origHeight,
        dirty: true,
      });
      const { pageId } = session;
      teardownPixelateSession(false, true);
      saveHistory(pageId);
    } catch (error) {
      setPixelateError(error instanceof Error ? error.message : "Could not save pixelated image.");
      setPixelateApplying(false);
    }
  }, [pixelateApplying, cancelPixelateBrush, teardownPixelateSession, saveHistory]);

  // ── Image crop ──────────────────────────────────────────────────────

  useEffect(() => () => teardownCropSession(true, false), [teardownCropSession]);

  useEffect(() => {
    const session = cropSessionRef.current;
    if (!session) return;
    applyZoomControlMetrics(session.image, zoom, { padding: 0 });
    session.canvas.requestRenderAll();
  }, [zoom]);

  const applyImageCrop = useCallback(() => {
    commitCropSession(true);
  }, [commitCropSession]);

  const cancelImageCrop = useCallback(() => {
    teardownCropSession(true, true);
  }, [teardownCropSession]);

  const resetImageCrop = useCallback(() => {
    const session = cropSessionRef.current;
    if (!session) return;
    const { image, canvas, naturalWidth, naturalHeight } = session;
    const prevCrop: CropBox = {
      cropX: image.cropX || 0,
      cropY: image.cropY || 0,
      width: image.width || naturalWidth,
      height: image.height || naturalHeight,
    };
    const nextCrop: CropBox = { cropX: 0, cropY: 0, width: naturalWidth, height: naturalHeight };
    const center = cropBoxCanvasCenter(prevCrop, nextCrop, image.calcTransformMatrix());
    image.set({ ...nextCrop, dirty: true });
    image.setPositionByOrigin(new fabric.Point(center.x, center.y), "center", "center");
    image.setCoords();
    canvas.requestRenderAll();
  }, []);

  const startImageCrop = useCallback((explicitTarget?: fabric.FabricImage) => {
    flushNudgeHistory();
    const canvas = getActiveCanvas() as DesignCanvas | null;
    const pageId = activeCanvasIdRef.current;
    const image = explicitTarget ?? selectedObject;
    if (
      !canvas ||
      !pageId ||
      !(image instanceof fabric.FabricImage) ||
      cropSessionRef.current ||
      pixelateSessionRef.current ||
      splittingRef.current
    ) {
      return;
    }
    if (!explicitTarget && canvas.getActiveObjects().length !== 1) return;

    const el = ((image as unknown as { _originalElement?: HTMLImageElement })._originalElement
      ?? image.getElement()) as HTMLImageElement | null;
    const naturalWidth = Math.max(1, Math.round(el?.naturalWidth || el?.width || image.width || 1));
    const naturalHeight = Math.max(1, Math.round(el?.naturalHeight || el?.height || image.height || 1));

    const origCrop: CropBox = {
      cropX: image.cropX || 0,
      cropY: image.cropY || 0,
      width: image.width || naturalWidth,
      height: image.height || naturalHeight,
    };
    const origCenter = image.getCenterPoint();
    const origControls = image.controls;
    const origRender = image._render;
    const origObjectCaching = Boolean(image.objectCaching);
    const origLockMovementX = Boolean(image.lockMovementX);
    const origLockMovementY = Boolean(image.lockMovementY);
    const prevSelection = canvas.selection;
    const prevObjectFlags = canvas
      .getObjects()
      .filter((obj) => obj !== image)
      .map((obj) => ({
        obj,
        selectable: Boolean(obj.selectable),
        evented: Boolean(obj.evented),
      }));

    const cropControls = createCropControls(
      naturalWidth,
      naturalHeight,
      () => zoomRef.current,
      () => canvas.requestRenderAll(),
    );

    const offDown = canvas.on("mouse:down", (opt) => {
      if (opt.target !== image) {
        applyImageCrop();
      }
    });

    cropSessionRef.current = {
      pageId,
      canvas,
      image,
      naturalWidth,
      naturalHeight,
      origCrop,
      origCenter,
      origControls,
      origRender,
      origObjectCaching,
      origLockMovementX,
      origLockMovementY,
      prevSelection,
      prevObjectFlags,
      detach: offDown,
    };

    canvas.selection = false;
    for (const { obj } of prevObjectFlags) obj.set({ selectable: false, evented: false });

    image.controls = cropControls;
    image._render = function (this: fabric.FabricImage, ctx: CanvasRenderingContext2D) {
      // Only paint the dimmed overlay and grid on the live editor canvas,
      // never onto offscreen export/thumbnail canvases created by `toDataURL`.
      if (ctx !== canvas.getContext()) {
        origRender.call(this, ctx);
        return;
      }
      renderImageWithCropOverlay(ctx, this, origRender, naturalWidth, naturalHeight, zoomRef.current);
    };
    image.set({
      objectCaching: false,
      lockMovementX: true,
      lockMovementY: true,
      dirty: true,
    });
    applyZoomControlMetrics(image, zoomRef.current, { padding: 0 });
    canvas.setActiveObject(image);
    setSelectedObject(image);
    canvas.requestRenderAll();
    setCropActive(true);
  }, [getActiveCanvas, selectedObject, applyImageCrop, flushNudgeHistory]);

  // ── Background ──────────────────────────────────────────────────────

  const setBackground = useCallback(
    (type: "color" | "gradient" | "image", value: string) => {
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !pageId) return;
      if (type === "color" || type === "gradient") {
        canvas.backgroundColor = value;
        canvas.requestRenderAll();
        saveHistory(pageId);
      } else if (type === "image") {
        fabric.FabricImage.fromURL(value, { crossOrigin: "anonymous" }).then((img) => {
          const scaleX = canvasWidth / (img.width || 1);
          const scaleY = canvasHeight / (img.height || 1);
          img.set({ left: 0, top: 0, scaleX, scaleY, selectable: false, evented: false });
          const objects = canvas.getObjects();
          const bgObj = objects.find((o) => (o as any)._isBgImage);
          if (bgObj) canvas.remove(bgObj);
          (img as any)._isBgImage = true;
          canvas.add(img);
          canvas.sendObjectToBack(img);
          canvas.requestRenderAll();
          saveHistory(pageId);
        });
      }
    },
    [getActiveCanvas, canvasWidth, canvasHeight, saveHistory, flushNudgeHistory]
  );

  // ── Object manipulation ─────────────────────────────────────────────

  // Editing a property mutates the live Fabric object, which React can't see.
  // This counter is what re-renders the sidebar. Spreading the object into a
  // new one would also re-render, but it strips the prototype — and in Fabric
  // v6 that takes `.set()` and the `type` getter with it, so the panel would
  // mistake a textbox for a shape and the next edit would throw.
  const [, setSelectionVersion] = useState(0);
  const bumpSelection = () => setSelectionVersion((v) => v + 1);

  const updateSelectedObject = useCallback(
    (props: Record<string, unknown>) => {
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !selectedObject || !pageId) return;
      // With fit on, a size chosen by hand is the new designed size, and the fit works down from it.
      // "maxLines" in props: turning fit off sends maxLines: undefined, which must win.
      const fitted = "maxLines" in props ? props.maxLines : (selectedObject as { maxLines?: number }).maxLines;
      const next = typeof props.fontSize === "number" && fitted ? { ...props, fitFontSize: props.fontSize } : props;
      selectedObject.set(next as Partial<fabric.FabricObject>);
      fitText(selectedObject);
      canvas.requestRenderAll();
      saveHistory(pageId);
      bumpSelection();
    },
    [getActiveCanvas, selectedObject, saveHistory, flushNudgeHistory]
  );

  const replaceSelectedVectorColor = useCallback(
    (fromHex: string, toHex: string) => {
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !pageId || !(selectedObject instanceof fabric.Group)) return;
      if (replaceVectorColor(selectedObject, fromHex, toHex) === 0) return;
      canvas.requestRenderAll();
      saveHistory(pageId);
      bumpSelection();
    },
    [getActiveCanvas, selectedObject, saveHistory, flushNudgeHistory]
  );

  const setSelectedImageColors = useCallback(
    (state: ImageColorState) => {
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !pageId || !(selectedObject instanceof fabric.FabricImage)) return;
      selectedObject.filters = buildImageFilters(state);
      selectedObject.applyFilters();
      canvas.requestRenderAll();
      saveHistory(pageId);
      bumpSelection();
    },
    [getActiveCanvas, selectedObject, saveHistory, flushNudgeHistory]
  );

  const changeLayer = useCallback(
    (action: "front" | "forward" | "backward" | "back") => {
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !selectedObject || !pageId) return;
      const changed = action === "front" ? canvas.bringObjectToFront(selectedObject)
        : action === "forward" ? canvas.bringObjectForward(selectedObject)
        : action === "backward" ? canvas.sendObjectBackwards(selectedObject)
        : canvas.sendObjectToBack(selectedObject);
      if (!changed) return;
      canvas.requestRenderAll();
      saveHistory(pageId);
      bumpSelection();
    },
    [getActiveCanvas, selectedObject, saveHistory, flushNudgeHistory]
  );

  const deleteSelected = useCallback(() => {
    flushNudgeHistory();
    const canvas = getActiveCanvas();
    if (!canvas) return;
    const active = canvas.getActiveObjects();
    if (active.length === 0) return;
    active.forEach((obj) => canvas.remove(obj));
    canvas.discardActiveObject();
    canvas.requestRenderAll();
  }, [getActiveCanvas, flushNudgeHistory]);

  // ── Undo / Redo ─────────────────────────────────────────────────────

  const restoreFromHistory = useCallback(async (direction: -1 | 1) => {
    const pageId = activeCanvasIdRef.current;
    if (!pageId) return;
    const pages = historyStep(historyMapRef.current, pageId, direction);
    if (!pages.length || pages.some(id => isRestoringRef.current.has(id))) return;
    pages.forEach(id => isRestoringRef.current.add(id));
    try {
      await Promise.all(pages.map(async id => {
        const canvas = canvasMapRef.current.get(id)!;
        const history = historyMapRef.current.get(id)!;
        canvas.discardActiveObject();
        await canvas.loadFromJSON(history.entries[history.index + direction].json);
        history.index += direction;
        fitAll(canvas);
        canvas.requestRenderAll();
      }));
      onChangeRef.current();
    } finally {
      pages.forEach(id => isRestoringRef.current.delete(id));
      updateUndoRedoState();
    }
  }, [updateUndoRedoState]);

  const undo = useCallback(() => {
    if (cropSessionRef.current) teardownCropSession(true, false);
    flushNudgeHistory();
    restoreFromHistory(-1);
  }, [restoreFromHistory, teardownCropSession, flushNudgeHistory]);
  const redo = useCallback(() => {
    if (cropSessionRef.current) teardownCropSession(true, false);
    flushNudgeHistory();
    restoreFromHistory(1);
  }, [restoreFromHistory, teardownCropSession, flushNudgeHistory]);

  // ── Canvas size ─────────────────────────────────────────────────────

  // Retarget every page's canvas to a new frame. Moves no artwork.
  const applyDimensions = useCallback((width: number, height: number) => {
    setCanvasWidth(width);
    setCanvasHeight(height);
    canvasWidthRef.current = width;
    canvasHeightRef.current = height;
    const dpr = window.devicePixelRatio || 1;
    for (const canvas of canvasMapRef.current.values()) {
      canvas.setDimensions({ width: width * dpr, height: height * dpr }, { cssOnly: false });
      canvas.setDimensions({ width, height }, { cssOnly: true });
      canvas.setViewportTransform([dpr, 0, 0, dpr, 0, 0]);
      canvas.requestRenderAll();
    }
  }, []);

  const getCanvasSize = useCallback(
    (): Dimensions => ({ width: canvasWidthRef.current, height: canvasHeightRef.current }),
    []
  );

  const setCanvasSize = useCallback(
    (width: number, height: number, options?: { reflow?: boolean }) => {
      const from = getCanvasSize();
      const to = { width, height };

      // Adopting a saved design's own frame: the stored artwork already fits it.
      if (options?.reflow === false) {
        applyDimensions(width, height);
        return;
      }
      if (from.width === to.width && from.height === to.height) return;
      if (cropSessionRef.current) commitCropSession(false);
      flushNudgeHistory();

      const pages = new Map<string, string>();
      for (const [pageId, canvas] of canvasMapRef.current) {
        pages.set(pageId, JSON.stringify(canvas.toJSON()));
      }
      resizeSnapshotRef.current = { ...from, pages };
      setCanUndoResize(true);

      applyDimensions(width, height);
      for (const [pageId, canvas] of canvasMapRef.current) {
        isRestoringRef.current.add(pageId);
        reflowCanvas(canvas, from, to);
        isRestoringRef.current.delete(pageId);
        // A resize is a commit point: undoing across it page by page would
        // leave that page's artwork sized for the frame it no longer has.
        historyMapRef.current.set(pageId, {
          entries: [{json: JSON.stringify(canvas.toJSON())}],
          index: 0,
        });
        updateUndoRedoState();
      }
      onChangeRef.current();
    },
    [applyDimensions, getCanvasSize, updateUndoRedoState, commitCropSession, flushNudgeHistory]
  );

  // Restores the frame and every page's artwork together.
  const undoResize = useCallback(() => {
    if (cropSessionRef.current) teardownCropSession(true, false);
    if (nudgeCommitRef.current) {
      clearTimeout(nudgeCommitRef.current.timer);
      nudgeCommitRef.current = null;
    }
    const snapshot = resizeSnapshotRef.current;
    if (!snapshot) return;
    resizeSnapshotRef.current = null;
    setCanUndoResize(false);
    applyDimensions(snapshot.width, snapshot.height);
    for (const [pageId, canvas] of canvasMapRef.current) {
      const json = snapshot.pages.get(pageId);
      if (!json) continue;
      isRestoringRef.current.add(pageId);
      canvas.loadFromJSON(JSON.parse(json)).then(() => {
        fitAll(canvas);
        canvas.requestRenderAll();
        isRestoringRef.current.delete(pageId);
        historyMapRef.current.set(pageId, { entries: [{json}], index: 0 });
        updateUndoRedoState();
        onChangeRef.current();
      });
    }
  }, [applyDimensions, updateUndoRedoState, teardownCropSession]);

  // ── Zoom ────────────────────────────────────────────────────────────

  const zoomToFit = useCallback(() => {
    setZoom(null);
  }, []);

  const zoomIn = useCallback(() => {
    setZoom((z) => Math.min((z ?? fitScale) * 1.2, 3));
  }, [fitScale]);

  const zoomOut = useCallback(() => {
    setZoom((z) => Math.max((z ?? fitScale) / 1.2, Math.min(fitScale, 0.05)));
  }, [fitScale]);

  // ── Export ──────────────────────────────────────────────────────────

  // Page ids come from the design, which owns their order. A Map has none.
  const canvasesForPages = useCallback(
    (pageIds: string[]) =>
      pageIds
        .map((id) => canvasMapRef.current.get(id))
        .filter((c): c is DesignCanvas => Boolean(c)),
    []
  );

  const exportPNG = useCallback(
    (designName: string) => {
      if (cropSessionRef.current) commitCropSession(true);
      const canvas = getActiveCanvas();
      if (!canvas) return;
      downloadDataURL(renderPageToPNG(canvas), `${slugify(designName)}.png`);
    },
    [getActiveCanvas, commitCropSession]
  );

  const exportAllPNG = useCallback(
    (pageIds: string[], designName: string) => {
      if (cropSessionRef.current) commitCropSession(true);
      const canvases = canvasesForPages(pageIds);
      const slug = slugify(designName);
      // Ceiling: one download per page, staggered. Browsers drop downloads fired
      // in the same tick, and prompt once for a burst. Fine for the 5-20 slides a
      // social carousel runs to. If designs ever get long enough for that to be a
      // nuisance, zip them (fflate is already in the tree under jspdf) rather than
      // adding a dependency. The editor mounts every page's canvas at once, so it
      // runs out of memory well before this does.
      canvases.forEach((canvas, i) => {
        setTimeout(() => downloadDataURL(renderPageToPNG(canvas), `${slug}-${i + 1}.png`), i * 250);
      });
    },
    [canvasesForPages, commitCropSession]
  );

  const exportPDF = useCallback(
    async (pageIds: string[], designName: string) => {
      if (cropSessionRef.current) commitCropSession(true);
      const canvases = canvasesForPages(pageIds);
      if (canvases.length === 0) return;
      setExporting(true);
      try {
        await exportPagesToPDF(canvases, canvasWidth, canvasHeight, `${slugify(designName)}.pdf`);
      } catch (e) {
        console.error("Failed to export PDF:", e);
      } finally {
        setExporting(false);
      }
    },
    [canvasesForPages, canvasWidth, canvasHeight, commitCropSession]
  );

  // ── Serialization ───────────────────────────────────────────────────

  const getCanvasJSON = useCallback(() => {
    const pageId = activeCanvasIdRef.current;
    const canvas = getActiveCanvas();
    if (!canvas || !pageId) return "{}";
    return serializeCanvasStable(pageId, canvas);
  }, [getActiveCanvas, serializeCanvasStable]);

  const getCanvasJSONForPage = useCallback((pageId: string) => {
    const canvas = canvasMapRef.current.get(pageId);
    if (!canvas) return "{}";
    return serializeCanvasStable(pageId, canvas);
  }, [serializeCanvasStable]);

  // Keep Fabric's live objects, pointer gesture and focused textarea for moves.
  // Structural edits use the full Fabric loader, which knows how to revive assets.
  const applyRemoteMove = useCallback((pageId: string, before: string, after: string) => {
    const canvas = canvasMapRef.current.get(pageId);
    if (!canvas) return false;
    const {objects: old, ...oldPage} = readCanvas(before);
    const {objects: next, ...nextPage} = readCanvas(after);
    if (!same(oldPage, nextPage) || old.length !== next.length) return false;
    const objects = new Map(canvas.getObjects().map(obj => [obj.get("layerId"), obj]));
    const croppedImage = cropSessionRef.current?.pageId === pageId ? cropSessionRef.current.image : null;
    const moves: {object: fabric.FabricObject; geometry: Geometry}[] = [];
    for (let i = 0; i < next.length; i++) {
      if (same(old[i], next[i])) continue;
      const object = objects.get(next[i].layerId);
      if (!object || object.group || object === croppedImage) return false;
      const geometry = remoteGeometry(old[i], next[i], object);
      if (!geometry) return false;
      moves.push({object, geometry});
    }
    for (const {object, geometry} of moves) canvas.moveLayer(object, geometry);
    if (moves.length) {
      if (nudgeCommitRef.current?.pageId === pageId) {
        clearTimeout(nudgeCommitRef.current.timer);
        nudgeCommitRef.current = null;
      }
      canvas.requestRenderAll();
      // Undo snapshots predating a remote move would undo another editor's work.
      historyMapRef.current.set(pageId, {entries: [{json: serializeCanvasStable(pageId, canvas)}], index: 0});
      if (resizeSnapshotRef.current?.pages.has(pageId)) {
        resizeSnapshotRef.current = null;
        setCanUndoResize(false);
      }
      updateUndoRedoState();
    }
    return true;
  }, [updateUndoRedoState, serializeCanvasStable]);

  const loadTemplate = useCallback(
    (template: Template) => {
      if (cropSessionRef.current) teardownCropSession(true, false);
      if (nudgeCommitRef.current) {
        clearTimeout(nudgeCommitRef.current.timer);
        nudgeCommitRef.current = null;
      }
      // The template brings its own frame and artwork, so nothing is reflowed.
      applyDimensions(template.width, template.height);
      resizeSnapshotRef.current = null;
      setCanUndoResize(false);
      // Load template JSON onto active canvas
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (canvas && pageId) {
        isRestoringRef.current.add(pageId);
        canvas.loadFromJSON(readCanvas(template.canvas_json)).then(() => {
          fitAll(canvas);
          canvas.requestRenderAll();
          isRestoringRef.current.delete(pageId);
          historyMapRef.current.set(pageId, {
            entries: [{json: JSON.stringify(canvas.toJSON())}],
            index: 0,
          });
          updateUndoRedoState();
          onChangeRef.current();
        });
      }
    },
    [applyDimensions, getActiveCanvas, updateUndoRedoState, teardownCropSession]
  );

  // ── Brand kit ───────────────────────────────────────────────────────

  // Re-brands the page in one pass: text takes the kit's heading/body font, and
  // every colour in the design is swapped for the brand colour of the same
  // light-to-dark rank (see lib/brand.ts). It is one history entry, so a user
  // who does not like the result presses Cmd+Z once.
  const applyBrandKit = useCallback(
    (kit: BrandKit) => {
      if (cropSessionRef.current) commitCropSession(false);
      flushNudgeHistory();
      const canvas = getActiveCanvas();
      const pageId = activeCanvasIdRef.current;
      if (!canvas || !pageId) return;

      const objects = canvas.getObjects();
      const used: string[] = [];
      if (isHex(canvas.backgroundColor)) used.push(canvas.backgroundColor);
      for (const obj of objects) {
        if (isHex(obj.fill)) used.push(obj.fill);
        if (isHex(obj.stroke)) used.push(obj.stroke);
      }
      const colorMap = buildColorMap(used, kit.colors);
      const remap = (v: unknown) => (isHex(v) ? colorMap.get(v.toLowerCase()) ?? v : v);

      if (isHex(canvas.backgroundColor)) {
        canvas.backgroundColor = remap(canvas.backgroundColor) as string;
      }

      for (const obj of objects) {
        const props: Record<string, unknown> = {};
        if (isHex(obj.fill)) props.fill = remap(obj.fill);
        if (isHex(obj.stroke)) props.stroke = remap(obj.stroke);
        if (obj instanceof fabric.Textbox || obj instanceof fabric.IText) {
          props.fontFamily = brandFontFor(obj.fontSize ?? 18, kit);
        }
        if (Object.keys(props).length > 0) obj.set(props as Partial<fabric.FabricObject>);
      }

      canvas.requestRenderAll();
      saveHistory(pageId);
      bumpSelection();
    },
    [getActiveCanvas, saveHistory, commitCropSession, flushNudgeHistory]
  );

  // ── Keyboard shortcuts ──────────────────────────────────────────────

  useEffect(() => listenToCanvasClipboard(getActiveCanvas, (canvas, change) => {
    const pageId = activeCanvasIdRef.current;
    if (!pageId || isRestoringRef.current.has(pageId)) return;
    flushNudgeHistory();
    if (cropSessionRef.current) commitCropSession(false);
    // A multi-layer cut or paste is one undoable edit and one autosave.
    isRestoringRef.current.add(pageId);
    try {
      change();
    } finally {
      isRestoringRef.current.delete(pageId);
      canvas.requestRenderAll();
      saveHistory(pageId);
    }
  }), [getActiveCanvas, saveHistory, commitCropSession, flushNudgeHistory]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);
      const inInteractive = inField || Boolean(target?.closest("button, a, [role='button']"));
      if (pixelateSessionRef.current) {
        if (e.key === "Escape") {
          e.preventDefault();
          cancelPixelateBrush();
        } else if (e.key === "Enter" && !inInteractive) {
          e.preventDefault();
          void applyPixelateBrush();
        } else if (meta && e.key.toLowerCase() === "z" && !e.shiftKey) {
          e.preventDefault();
          undoPixelateStroke();
        } else if (!inField && e.key === "[") {
          e.preventDefault();
          setPixelateBrushSize((s) => Math.max(MIN_BRUSH_SIZE, s - 8));
        } else if (!inField && e.key === "]") {
          e.preventDefault();
          setPixelateBrushSize((s) => Math.min(MAX_BRUSH_SIZE, s + 8));
        }
        return;
      }
      if (cropSessionRef.current) {
        if (e.key === "Escape") {
          e.preventDefault();
          cancelImageCrop();
        } else if (e.key === "Enter" && !inInteractive) {
          e.preventDefault();
          applyImageCrop();
        }
        return;
      }
      if (inField) return;
      const inPopupOrControl = Boolean(
        target?.closest("[role='menu'], [role='listbox'], [role='radiogroup'], [role='tablist'], [role='slider'], [role='dialog'], dialog, .menu")
      );
      const nudge = !inPopupOrControl ? arrowNudgeDelta(e) : null;
      if (nudge && !isTextEditing()) {
        const canvas = getActiveCanvas();
        const pageId = activeCanvasIdRef.current;
        const activeObj = canvas?.getActiveObject();
        if (canvas && pageId && activeObj) {
          e.preventDefault();
          if (applyNudgeToObject(activeObj, nudge)) {
            canvas.requestRenderAll();
            bumpSelection();
            scheduleNudgeHistory(pageId);
          }
          return;
        }
      }
      if (meta && e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (meta && e.key === "z" && e.shiftKey) {
        e.preventDefault();
        redo();
      } else if (meta && (e.code === "BracketRight" || e.key === "]")) {
        e.preventDefault();
        changeLayer(e.altKey ? "front" : "forward");
      } else if (meta && (e.code === "BracketLeft" || e.key === "[")) {
        e.preventDefault();
        changeLayer(e.altKey ? "back" : "backward");
      } else if ((e.key === "Delete" || e.key === "Backspace") && !isTextEditing()) {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [getActiveCanvas, scheduleNudgeHistory, undo, redo, changeLayer, deleteSelected, cancelPixelateBrush, applyPixelateBrush, undoPixelateStroke, cancelImageCrop, applyImageCrop]);

  function isTextEditing(): boolean {
    const canvas = getActiveCanvas();
    if (!canvas) return false;
    const obj = canvas.getActiveObject();
    return obj instanceof fabric.IText && obj.isEditing === true;
  }

  return {
    // Canvas map management
    registerCanvas,
    unregisterCanvas,
    setActiveCanvas,
    activeCanvasId,
    canvasMap: canvasMapRef,
    // For backward compat (right-sidebar uses canvas directly)
    get canvas() {
      return getActiveCanvas();
    },
    selectedObject,
    canvasWidth,
    canvasHeight,
    zoom,
    setZoomRaw: setZoom,
    fitScale,
    setFitScale,
    addText,
    addShape,
    addImage,
    addSvg,
    addTrimmedImage,
    splitSelectedImage,
    splitting,
    splitError,
    pixelateBrushActive,
    pixelateMode,
    setPixelateMode,
    pixelateBrushSize,
    setPixelateBrushSize,
    pixelatePixelSize,
    setPixelatePixelSize,
    pixelateStrokeCount,
    pixelateHasChanges,
    pixelateApplying,
    pixelateError,
    startPixelateBrush,
    undoPixelateStroke,
    clearPixelateStrokes,
    applyPixelateBrush,
    cancelPixelateBrush,
    cropActive,
    startImageCrop,
    applyImageCrop,
    resetImageCrop,
    cancelImageCrop,
    setBackground,
    updateSelectedObject,
    replaceSelectedVectorColor,
    setSelectedImageColors,
    changeLayer,
    deleteSelected,
    undo,
    redo,
    canUndo,
    canRedo,
    setCanvasSize,
    getCanvasSize,
    undoResize,
    canUndoResize,
    zoomToFit,
    zoomIn,
    zoomOut,
    exportPNG,
    exportAllPNG,
    exportPDF,
    exporting,
    getCanvasJSON,
    getCanvasJSONForPage,
    applyRemoteMove,
    loadTemplate,
    applyBrandKit,
  };
}
