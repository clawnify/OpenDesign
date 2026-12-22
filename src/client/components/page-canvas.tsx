import { useRef, useEffect, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { DesignCanvas } from "../lib/design-canvas";
import { watchDragScroll } from "../lib/drag-scroll";
import { readCanvas } from "../../shared/canvas-merge";
import { fitAll } from "../lib/fit-text";
import {
  applyZoomControlMetrics,
  controlScaleForZoom,
  ensureOwnControls,
  installProportionalImageControls,
  needsProportionalControls,
} from "../lib/image-controls";
import {
  isDoubleTapOnResizeHandle,
  isResizeControlKey,
  type TapRecord,
} from "../lib/image-crop";
import { attachAlignmentGuides } from "../lib/alignment-guides";
import * as fabric from "fabric";
import { useEditor } from "../context";
import type { Page } from "../types";

interface PageCanvasProps {
  page: Page;
  width: number;
  height: number;
  scrollAreaRef: RefObject<HTMLDivElement>;
  onActivate: () => void;
}

interface SavedSelection {
  layers: unknown[];
  caret?: [number, number];
}

// Give the same collaborator the same hue in every viewer, even after a reload.
function collaboratorHue(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return ((hash >>> 0) % 36000) / 100;
}

export function PageCanvas({revision, ...props}: PageCanvasProps & {revision: number}) {
  const saved = useRef<SavedSelection>({layers: []});
  return <FabricPage key={revision} {...props} saved={saved} />;
}

function FabricPage({page, width, height, scrollAreaRef, onActivate, saved}: PageCanvasProps & {saved: {current: SavedSelection}}) {
  const { dragPreviews, registerCanvas, unregisterCanvas, canvasReady, pageView, editors, activePageId, zoom, cropActive, startImageCrop } = useEditor();
  const canvasElRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<fabric.Canvas | null>(null);
  const [markers, setMarkers] = useState<{id: string; name: string; hue: number; labelRow: number; left: number; top: number; width: number; height: number}[]>([]);
  const activeRef = useRef(activePageId === page.id);
  activeRef.current = activePageId === page.id;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };
  const cropActiveRef = useRef(cropActive);
  cropActiveRef.current = cropActive;
  const startImageCropRef = useRef(startImageCrop);
  startImageCropRef.current = startImageCrop;
  const lastHandleTapRef = useRef<TapRecord | null>(null);

  useEffect(() => {
    if (!canvasElRef.current || fabricRef.current) return;

    const c = new DesignCanvas(canvasElRef.current, {
      width,
      height,
      backgroundColor: "#ffffff",
      preserveObjectStacking: true,
      selection: true,
      controlsAboveOverlay: true,
    }, object => dragPreviews.displayPosition(page.id, object));

    // Retina rendering
    const dpr = window.devicePixelRatio || 1;
    c.setDimensions({ width: width * dpr, height: height * dpr }, { cssOnly: false });
    c.setDimensions({ width, height }, { cssOnly: true });
    c.setViewportTransform([dpr, 0, 0, dpr, 0, 0]);

    // Selection handles take the --selection token, so they follow the theme
    // like the rest of the interface (the canvas cannot read a CSS variable).
    const selection =
      getComputedStyle(document.documentElement).getPropertyValue("--selection").trim() || "#4977ed";
    const guideColor =
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#df3656";

    // Custom control appearance — applied per-object via object:added
    const CONTROL_STYLE = {
      transparentCorners: false,
      borderColor: selection,
      borderScaleFactor: 1.5,
      padding: 6,
      cornerSize: 14,
      cornerColor: "#ffffff",
      cornerStrokeColor: selection,
      cornerStyle: "circle" as const,
    };

    // Custom render for corner controls (white circles with a selection-colour stroke).
    // Scaled inversely by zoom so handles stay a constant screen size when zooming out.
    const renderCircleCorner = (
      ctx: CanvasRenderingContext2D,
      left: number,
      top: number,
      _styleOverride: unknown,
      _fabricObject: fabric.FabricObject,
    ) => {
      const inv = controlScaleForZoom(zoomRef.current);
      const size = 14;
      ctx.save();
      ctx.translate(left, top);
      ctx.scale(inv, inv);
      ctx.beginPath();
      ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = selection;
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };

    // Custom render for side controls (rounded pill handles), constant screen size
    // across zoom levels and aligned with the object's rotation.
    const renderPillControl = (horizontal: boolean) => {
      return (
        ctx: CanvasRenderingContext2D,
        left: number,
        top: number,
        _styleOverride: unknown,
        fabricObject: fabric.FabricObject,
      ) => {
        const inv = controlScaleForZoom(zoomRef.current);
        const w = horizontal ? 28 : 8;
        const h = horizontal ? 8 : 28;
        ctx.save();
        ctx.translate(left, top);
        ctx.rotate(fabric.util.degreesToRadians(fabricObject.getTotalAngle()));
        ctx.scale(inv, inv);
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 4);
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = selection;
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      };
    };

    // Apply custom controls to an object
    const applyCustomControls = (obj: fabric.FabricObject) => {
      if (needsProportionalControls(obj)) {
        installProportionalImageControls(obj);
      } else if (obj instanceof fabric.ActiveSelection) {
        // When an image is Shift-deselected out of an ActiveSelection, Fabric
        // reuses the same instance: restore fresh default controls so shapes
        // don't stay aspect-ratio-locked.
        obj.controls = fabric.controlsUtils.createObjectDefaultControls();
      } else {
        ensureOwnControls(obj);
      }
      obj.set(CONTROL_STYLE);
      // Override corner and edge renders
      if (obj.controls) {
        for (const key of ["tl", "tr", "bl", "br", "mtr"]) {
          if (obj.controls[key]) {
            obj.controls[key].render = renderCircleCorner;
          }
        }
        for (const key of ["mt", "mb"]) {
          if (obj.controls[key]) {
            obj.controls[key].render = renderPillControl(true);
          }
        }
        for (const key of ["ml", "mr"]) {
          if (obj.controls[key]) {
            obj.controls[key].render = renderPillControl(false);
          }
        }
      }
      applyZoomControlMetrics(obj, zoomRef.current);
    };

    // Apply to all existing objects
    c.getObjects().forEach(applyCustomControls);

    // Apply to any newly added objects
    c.on("object:added", (e) => {
      if (e.target) {
        const obj = e.target as fabric.FabricObject & {layerId?: string};
        if (!obj.layerId || c.getObjects().some(other => other !== obj && other.get("layerId") === obj.layerId))
          obj.layerId = crypto.randomUUID();
        if (obj.get("_isBgImage")) obj.set({ selectable: false, evented: false });
        applyCustomControls(obj);
      }
    });

    // Multi-selections get zoom-invariant custom handles too, and lock aspect
    // ratio whenever they include an image.
    const applySelectionControls = () => {
      const active = c.getActiveObject();
      if (active instanceof fabric.ActiveSelection) {
        applyCustomControls(active);
      }
    };
    c.on("selection:created", applySelectionControls);
    c.on("selection:updated", applySelectionControls);

    // Attach alignment guides before `ready()` registers `dragPreviews` and
    // `watchPagePreview`, so snapping updates coordinates before peers read them.
    const stopAlignmentGuides = attachAlignmentGuides(c, {
      getSize: () => sizeRef.current,
      getZoom: () => zoomRef.current,
      color: guideColor,
    });

    // Load page content
    const initial = pageView(page.id)?.json ?? page.canvas_json;
    let disposed = false;
    let stopDrag: (() => void) | undefined;
    let stopPagePreview: (() => void) | undefined;
    const ready = () => {
      stopPagePreview = registerCanvas(page.id, c);
      stopDrag = dragPreviews.attach(page.id, c);
      canvasReady(page, JSON.stringify(c.toJSON()), initial || "{}");
    };
    if (initial && initial !== "{}") {
      try {
        c.loadFromJSON(readCanvas(initial)).then(() => {
          if (disposed) return;
          fitAll(c);
          c.requestRenderAll();
          ready();
          if (activeRef.current && !c.getActiveObject()) {
            const {layers, caret} = saved.current;
            const surviving = c.getObjects().filter(o => layers.includes(o.get("layerId")));
            if (surviving.length > 0) {
              const object = surviving.length === 1 ? surviving[0] : new fabric.ActiveSelection(surviving, {canvas: c});
              c.setActiveObject(object);
              if (caret && object instanceof fabric.IText) {
                object.enterEditing();
                object.setSelectionStart(Math.min(caret[0], object.text.length));
                object.setSelectionEnd(Math.min(caret[1], object.text.length));
                object.updateTextareaPosition();
              }
              c.requestRenderAll();
            }
          }
        });
      } catch {
        // ignore parse errors
      }
    }

    if (!initial || initial === "{}") ready();

    // On mouse down, activate this canvas and detect double-tap on a resize
    // edge/corner of an image to enter crop mode.
    c.on("mouse:down", (opt) => {
      onActivateRef.current();
      if (cropActiveRef.current) return;
      const target = opt.target;
      const corner = target?.getActiveControl()?.key;
      if (target instanceof fabric.FabricImage && isResizeControlKey(corner)) {
        const tap: TapRecord = { target, corner, time: performance.now() };
        if (isDoubleTapOnResizeHandle(lastHandleTapRef.current, tap)) {
          lastHandleTapRef.current = null;
          // Cancel the in-flight resize transform started by Fabric on the 2nd tap
          (c as unknown as { _currentTransform: unknown })._currentTransform = null;
          startImageCropRef.current(target);
        } else {
          lastHandleTapRef.current = tap;
        }
      } else {
        lastHandleTapRef.current = null;
      }
    });
    // Completing a resize drag should not count as the first tap of a double-tap
    c.on("object:scaling", () => {
      lastHandleTapRef.current = null;
    });

    fabricRef.current = c;
    const stopWatchingDrag = scrollAreaRef.current && watchDragScroll(c, scrollAreaRef.current);

    return () => {
      stopAlignmentGuides();
      stopWatchingDrag?.();
      stopDrag?.();
      stopPagePreview?.();
      disposed = true;
      const object = c.getActiveObject();
      saved.current = {
        layers: c.getActiveObjects().map(o => o.get("layerId")),
        caret: object instanceof fabric.IText && object.isEditing ? [object.selectionStart, object.selectionEnd] : undefined,
      };
      c.discardActiveObject();
      unregisterCanvas(page.id);
      c.dispose();
      fabricRef.current = null;
    };
  }, []);

  // Selection markers live outside Fabric so PNG and PDF exports stay clean.
  useEffect(() => {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const labelRows = new Map<string, number>();
    const selected = editors.flatMap(editor => {
      const target = editor.selection;
      if (!target || (target !== page.id && !target.startsWith(page.id + ":"))) return [];
      const labelRow = labelRows.get(target) ?? 0;
      labelRows.set(target, labelRow + 1);
      return [{target, marker: {id: editor.id, name: editor.name, hue: collaboratorHue(editor.id), labelRow}}];
    });
    const draw = () => {
      const next = selected.flatMap(({target, marker}) => {
        if (target === page.id) return [{...marker, left: 0, top: 0, width, height}];
        const layer = canvas.getObjects().find(object => page.id + ":" + object.get("layerId") === target);
        return layer ? [{...marker, ...dragPreviews.bounds(page.id, layer)}] : [];
      });
      setMarkers(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    draw();
    return canvas.on("after:render", draw);
  }, [editors, page.id, width, height]);

  // The canvas above is built once, at whatever size the frame had then. A
  // design opened later adopts its own frame (app.tsx), which can land after
  // this canvas was made and before it was registered, so applyDimensions in
  // use-canvas never reached it: a 1080x1350 design drew on a 1080x1080
  // canvas and exports read the same cut-off canvas. Follow the frame.
  useEffect(() => {
    const c = fabricRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.setDimensions({ width: width * dpr, height: height * dpr }, { cssOnly: false });
    c.setDimensions({ width, height }, { cssOnly: true });
    c.setViewportTransform([dpr, 0, 0, dpr, 0, 0]);
    c.requestRenderAll();
  }, [width, height]);

  // Keep handle hit areas, border thickness, and rotation handle offset at a
  // constant screen size whenever the canvas zooms in or out.
  useEffect(() => {
    const c = fabricRef.current;
    if (!c) return;
    const active = c.getActiveObject();
    for (const obj of c.getObjects()) {
      const isCroppingThis = cropActive && obj === active;
      applyZoomControlMetrics(obj, zoom, isCroppingThis ? { padding: 0 } : undefined);
    }
    if (active instanceof fabric.ActiveSelection) {
      applyZoomControlMetrics(active, zoom);
    }
    c.requestRenderAll();
  }, [zoom, cropActive]);

  return (
    <>
      <div class="absolute left-0 top-0 origin-top-left" style={{ width, height, transform: `scale(${zoom})` }}>
        <canvas ref={canvasElRef} />
      </div>
      <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {markers.map(m => <div key={m.id} data-collaborator={m.name} class="absolute border-2 border-collaborator"
          style={{"--collaborator-hue": m.hue, left: m.left * zoom, top: m.top * zoom, width: m.width * zoom, height: m.height * zoom}}>
          <span class="absolute left-0 top-0 whitespace-nowrap rounded-br-xs bg-collaborator px-1 text-collaborator-name text-on-collaborator"
            style={{transform: `translateY(${m.labelRow * 100}%)`}}>{m.name}</span>
        </div>)}
      </div>
    </>
  );
}
