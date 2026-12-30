import assert from "node:assert/strict";
import test from "node:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { EditorContext } from "./context";
import { Home } from "./components/home";
import { DesignList } from "./components/design-list";
import { useDesigns } from "./hooks/use-designs";
import type { Design } from "./types";

interface ListenerEntry {
  fn: (e: any) => void;
  capture: boolean;
}

function installDomShim(t: test.TestContext) {
  const windowListeners = new Map<string, ListenerEntry[]>();
  let activeElement: FakeElement | null = null;

  class FakeElement {
    nodeType = 1;
    tagName: string;
    props: Record<string, any> = {};
    attrs: Record<string, string> = {};
    style: Record<string, string> = {};
    childNodes: FakeNode[] = [];
    parentNode: FakeElement | null = null;
    _domListeners = new Map<string, ListenerEntry[]>();
    disabled = false;
    value = "";
    onclick: ((e: any) => void) | null = null;

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }

    get parentElement(): FakeElement | null {
      return this.parentNode;
    }

    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }

    set textContent(val: string) {
      this.childNodes = val ? [new FakeText(String(val))] : [];
    }

    setAttribute(name: string, val: string) {
      this.attrs[name] = String(val);
      if (name === "disabled") this.disabled = true;
    }

    removeAttribute(name: string) {
      delete this.attrs[name];
      if (name === "disabled") this.disabled = false;
    }

    getAttribute(name: string) {
      return name in this.attrs ? this.attrs[name] : null;
    }

    appendChild(child: FakeNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(child: FakeNode, ref: FakeNode | null) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx === -1) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }

    removeChild(child: FakeNode) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }

    addEventListener(type: string, fn: (e: any) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const list = this._domListeners.get(type) ?? [];
      list.push({ fn, capture });
      this._domListeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e: any) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const list = this._domListeners.get(type) ?? [];
      this._domListeners.set(type, list.filter((entry) => !(entry.fn === fn && entry.capture === capture)));
    }

    focus() {
      activeElement = this;
    }

    click() {
      let stopped = false;
      const makeEvent = (target: FakeElement, currentTarget: FakeElement) => ({
        type: "click",
        target,
        currentTarget,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
      });
      let node: FakeElement | null = this;
      while (node && !stopped) {
        for (const entry of node._domListeners.get("click") ?? []) {
          entry.fn.call(node, makeEvent(this, node));
        }
        node = node.parentNode;
      }
    }

    closest() {
      return null;
    }

    contains(other: FakeNode | null) {
      let cur: FakeNode | null = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class FakeText {
    nodeType = 3;
    parentNode: FakeElement | null = null;
    data: string;
    constructor(data: string) {
      this.data = data;
    }
    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null;
    }
    get textContent() { return this.data; }
    set textContent(val: string) { this.data = String(val); }
  }

  type FakeNode = FakeElement | FakeText;

  const doc = {
    body: new FakeElement("body"),
    get activeElement() { return activeElement; },
    getElementById: () => null,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(text),
    createComment: (text: string) => new FakeText(text),
  };

  const win = {
    addEventListener(type: string, fn: (e: any) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const list = windowListeners.get(type) ?? [];
      list.push({ fn, capture });
      windowListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: any) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const list = windowListeners.get(type) ?? [];
      windowListeners.set(type, list.filter((entry) => !(entry.fn === fn && entry.capture === capture)));
    },
    dispatchKeyDown(key: string) {
      let stopped = false;
      const evt = {
        type: "keydown",
        key,
        target: activeElement ?? doc.body,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
      };
      const entries = [...(windowListeners.get("keydown") ?? [])].sort((a, b) => Number(b.capture) - Number(a.capture));
      for (const entry of entries) {
        if (stopped) break;
        entry.fn(evt);
      }
      return evt;
    },
  };

  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });

  t.after(() => {
    if (prevDocument === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
  });

  const findAll = (root: FakeElement, pred: (el: FakeElement) => boolean): FakeElement[] => {
    const out: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      if (node instanceof FakeElement) {
        if (pred(node)) out.push(node);
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(root);
    return out;
  };

  return { doc, win, findAll };
}

const makeDesign = (id: string, name: string): Design => ({
  id,
  name,
  width: 800,
  height: 600,
  canvas_json: "{}",
  thumbnail_url: "data:image/png;base64,iVBORw0KGgo=",
  is_template: 0,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

test("Home requires confirmation before deleting a design, focuses Cancel, and handles Cancel/Escape/Delete", async (t) => {
  const { doc, win, findAll } = installDomShim(t);
  const root = doc.createElement("div");
  const designs = [makeDesign("d1", "Summer Poster"), makeDesign("d2", "Menu Card")];
  const deleted: string[] = [];

  const renderHome = () => {
    act(() => {
      render(
        h(Home, {
          designs,
          templates: [],
          navigate: () => {},
          createDesign: async () => undefined,
          deleteDesign: async (id: string) => { deleted.push(id); },
          renameDesign: async () => {},
          createFromTemplate: async () => undefined,
        }),
        root as unknown as HTMLElement
      );
    });
  };
  renderHome();

  // Clicking the trash button opens the confirmation dialog instead of deleting immediately.
  const deleteButtons = findAll(root, (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Delete");
  assert.equal(deleteButtons.length, 2);
  act(() => { deleteButtons[0].click(); });
  assert.deepEqual(deleted, []);

  let dialogs = findAll(root, (el) => el.getAttribute("role") === "alertdialog");
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].textContent, /Summer Poster/);
  assert.match(dialogs[0].textContent, /all of its pages/i);

  // Cancel button receives initial focus.
  const cancelBtn = findAll(dialogs[0], (el) => el.tagName === "BUTTON" && el.textContent === "Cancel")[0];
  assert.equal(doc.activeElement, cancelBtn);

  // Cancel closes the dialog without deleting.
  act(() => { cancelBtn.click(); });
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 0);
  assert.deepEqual(deleted, []);

  // Re-open and press Escape: closes without deleting.
  act(() => { deleteButtons[0].click(); });
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 1);
  act(() => { win.dispatchKeyDown("Escape"); });
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 0);
  assert.deepEqual(deleted, []);

  // Re-open and click Delete: deletes only the named design.
  act(() => { deleteButtons[0].click(); });
  dialogs = findAll(root, (el) => el.getAttribute("role") === "alertdialog");
  const confirmBtn = findAll(dialogs[0], (el) => el.tagName === "BUTTON" && el.textContent === "Delete")[0];
  await act(async () => {
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.deepEqual(deleted, ["d1"]);
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 0);
  render(null, root as unknown as HTMLElement);
});

test("DesignList confirms deletion, keeps design and shows error if delete fails", async (t) => {
  const { doc, findAll } = installDomShim(t);
  const root = doc.createElement("div");
  const designs = [makeDesign("d1", "Open Flyer"), makeDesign("d2", "Draft Banner")];
  const deleted: string[] = [];
  let shouldFail = true;

  act(() => {
    render(
      h(
        EditorContext.Provider,
        {
          value: {
            designs,
            activeDesign: designs[0],
            createDesign: async () => undefined,
            loadDesign: async () => {},
            deleteDesign: async (id: string) => {
              if (shouldFail) throw new Error("Server unavailable");
              deleted.push(id);
            },
            renameDesign: async () => {},
            navigate: () => {},
          } as any,
        },
        h(DesignList, {})
      ),
      root as unknown as HTMLElement
    );
  });
  const deleteButtons = findAll(root, (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Delete");
  assert.equal(deleteButtons.length, 2);

  // Open confirmation for the currently open design.
  act(() => { deleteButtons[0].click(); });
  const dialog = findAll(root, (el) => el.getAttribute("role") === "alertdialog")[0];
  assert.ok(dialog);
  assert.match(dialog.textContent, /Open Flyer/);
  assert.match(dialog.textContent, /all of its pages/i);

  // Failed delete keeps the dialog open and shows the error message.
  const confirmBtn = findAll(dialog, (el) => el.tagName === "BUTTON" && el.textContent === "Delete")[0];
  await act(async () => {
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.deepEqual(deleted, []);
  const alertEl = findAll(root, (el) => el.getAttribute("role") === "alert")[0];
  assert.ok(alertEl);
  assert.match(alertEl.textContent, /Server unavailable/);
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 1);

  // Subsequent successful delete removes only that design and closes the dialog.
  shouldFail = false;
  await act(async () => {
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.deepEqual(deleted, ["d1"]);
  assert.equal(findAll(root, (el) => el.getAttribute("role") === "alertdialog").length, 0);
  render(null, root as unknown as HTMLElement);
});

test("useDesigns.deleteDesign keeps design available and rethrows when API returns an error", async (t) => {
  const { doc } = installDomShim(t);
  const root = doc.createElement("div");
  const initial = [makeDesign("d1", "Keep Me")];
  let hook!: ReturnType<typeof useDesigns>;

  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/designs" && (!init?.method || init.method === "GET")) {
      return Response.json(initial);
    }
    if (url === "/api/templates") {
      return Response.json([]);
    }
    if (url === "/api/designs/d1" && init?.method === "DELETE") {
      return Response.json({ error: "Database locked" }, { status: 500 });
    }
    return Response.json({});
  });

  function Probe() {
    hook = useDesigns(() => "{}", () => ({ width: 800, height: 600 }));
    return null;
  }

  await act(async () => {
    render(h(Probe, {}), root as unknown as HTMLElement);
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.equal(hook.designs.length, 1);
  await assert.rejects(() => hook.deleteDesign("d1"), /Database locked/);
  assert.equal(hook.designs.length, 1);
  assert.equal(hook.designs[0].id, "d1");
  render(null, root as unknown as HTMLElement);
});
