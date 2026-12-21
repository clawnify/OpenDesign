import assert from "node:assert/strict";
import test from "node:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { useDesigns } from "./hooks/use-designs";
import type { DesignWithPages, Page } from "./types";

const canvas = (left: number) => JSON.stringify({ objects: [{ type: "Rect", layerId: "box", left }] });
const page: Page = {
  id: "page-1",
  design_id: "design-1",
  title: "Page",
  sort_order: 0,
  created_at: "",
  canvas_json: canvas(0),
};
const design: DesignWithPages = {
  id: "design-1",
  name: "Design",
  canvas_json: canvas(0),
  width: 100,
  height: 100,
  thumbnail_url: null,
  created_at: "",
  updated_at: "",
  pages: [page],
};

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("timed out waiting for state");
}

async function setup(mode: { value: "success" | "slow" | "fail" }) {
  const windowEvents = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: windowEvents, configurable: true });
  Object.defineProperty(globalThis, "document", { value: {}, configurable: true });
  const nativeFetch = globalThis.fetch;
  const localCanvas = canvas(0);
  let resolvePut: (() => void) | undefined;
  let markPutStarted: (() => void) | undefined;
  const putStarted = new Promise<void>((resolve) => { markPutStarted = resolve; });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/api/designs") return Response.json([design]);
    if (method === "GET" && url === "/api/templates") return Response.json([]);
    if (method === "GET" && url === "/api/designs/design-1") return Response.json(design);
    if (method === "PUT" && url === "/api/pages/page-1") {
      markPutStarted?.();
      if (mode.value === "fail") return Response.json({ error: "Storage unavailable" }, { status: 503 });
      if (mode.value === "slow") {
        await new Promise<void>((resolve) => { resolvePut = resolve; });
      }
      return Response.json({ ...page, canvas_json: canvas(10) });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  };

  let hook!: ReturnType<typeof useDesigns>;
  function Probe() {
    hook = useDesigns(() => localCanvas, () => ({ width: 100, height: 100 }), () => false);
    return null;
  }
  const root = { childNodes: [] } as unknown as HTMLElement;
  act(() => render(h(Probe, {}), root));
  await hook.loadDesign("design-1");
  act(() => hook.canvasReady(page, canvas(0), canvas(10)));

  const beforeUnload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    Object.defineProperty(event, "returnValue", { value: true, writable: true });
    windowEvents.dispatchEvent(event);
    return event;
  };
  const cleanup = () => {
    render(null, root);
    globalThis.fetch = nativeFetch;
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  };
  return { getHook: () => hook, beforeUnload, putStarted, resolvePut: () => resolvePut?.(), cleanup };
}

test("warns before unload while an edit is pending or saving, and stops after the save succeeds", async () => {
  const mode = { value: "slow" as const };
  const { getHook, beforeUnload, putStarted, resolvePut, cleanup } = await setup(mode);
  try {
    act(() => getHook().scheduleSave(true));
    assert.equal(getHook().saveStatus, "pending");
    const pendingEvent = beforeUnload();
    assert.equal(pendingEvent.defaultPrevented, true);
    assert.equal(pendingEvent.returnValue, "");

    await putStarted;
    await waitFor(() => getHook().saveStatus === "saving");
    const savingEvent = beforeUnload();
    assert.equal(savingEvent.defaultPrevented, true);
    assert.equal(savingEvent.returnValue, "");

    resolvePut();
    await waitFor(() => getHook().saveStatus === "saved");
    await waitFor(() => !beforeUnload().defaultPrevented);
    const savedEvent = beforeUnload();
    assert.equal(savedEvent.defaultPrevented, false);
  } finally {
    cleanup();
  }
});

test("keeps the unload warning after a failed save and clears it after a successful retry", async () => {
  const mode: { value: "success" | "slow" | "fail" } = { value: "fail" };
  const { getHook, beforeUnload, putStarted, cleanup } = await setup(mode);
  try {
    act(() => getHook().scheduleSave(true));
    await putStarted;
    await waitFor(() => getHook().saveStatus === "error");
    const failedEvent = beforeUnload();
    assert.equal(failedEvent.defaultPrevented, true);
    assert.equal(failedEvent.returnValue, "");

    mode.value = "success";
    act(() => getHook().scheduleSave(true));
    await waitFor(() => getHook().saveStatus === "saved");
    await waitFor(() => !beforeUnload().defaultPrevented);
    const savedEvent = beforeUnload();
    assert.equal(savedEvent.defaultPrevented, false);
  } finally {
    cleanup();
  }
});
