import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

export interface SavedElement {
  name: string;
  kind: "svg" | "illustration";
  url: string;
}

interface ElementPage {
  elements: SavedElement[];
  cursor: string | null;
}

export function ElementGallery({
  onAddSvg,
  onAddIllustration,
}: {
  onAddSvg: (svg: string) => Promise<void>;
  onAddIllustration: (url: string) => Promise<void>;
}) {
  const [elements, setElements] = useState<SavedElement[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [request, setRequest] = useState({ cursor: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [addingUrl, setAddingUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const query = request.cursor ? `?cursor=${encodeURIComponent(request.cursor)}` : "";
    setLoading(true);
    setError(false);
    api<ElementPage>("GET", `/api/elements${query}`)
      .then((page) => {
        if (!active) return;
        setElements((prev) => [...prev, ...page.elements]);
        setNextCursor(page.cursor);
      })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [request]);

  const handleSelect = async (el: SavedElement) => {
    if (addingUrl) return;
    setAddingUrl(el.url);
    try {
      if (el.kind === "svg") {
        const res = await fetch(el.url);
        if (!res.ok) throw new Error("Failed to load SVG");
        const svg = await res.text();
        await onAddSvg(svg);
      } else {
        await onAddIllustration(el.url);
      }
    } catch (e) {
      console.error("Failed to add saved element:", e);
    } finally {
      setAddingUrl(null);
    }
  };

  if (!loading && !error && elements.length === 0) return null;

  return (
    <div class="pt-4 border-t border-border">
      <p class="field-label mb-2">Saved elements</p>
      {elements.length > 0 && (
        <div class="grid grid-cols-2 gap-2">
          {elements.map((el) => (
            <button
              type="button"
              key={el.url}
              disabled={addingUrl === el.url}
              class="card is-interactive min-w-0 overflow-hidden p-1.5 cursor-pointer text-left"
              aria-label={`Add ${el.name} to canvas`}
              title={`${el.name} (${el.kind === "svg" ? "SVG" : "Illustration"})`}
              onClick={() => void handleSelect(el)}
            >
              <div class="w-full h-16 rounded-xs bg-surface-sunken flex items-center justify-center p-1 overflow-hidden">
                <img class="max-w-full max-h-full object-contain" src={el.url} alt="" loading="lazy" />
              </div>
              <span class="block truncate text-fine text-foreground mt-1">{el.name}</span>
            </button>
          ))}
        </div>
      )}
      {loading && <p role="status" class="text-fine text-muted mt-2 mb-0">Loading elements…</p>}
      {error && <p role="alert" class="text-fine text-danger mt-2 mb-0">Couldn’t load saved elements.</p>}
      {!loading && (error || nextCursor) && (
        <button
          type="button"
          class="btn btn-secondary w-full mt-2"
          onClick={() => setRequest({ cursor: error ? request.cursor : nextCursor! })}
        >
          {error ? "Retry" : "Load more"}
        </button>
      )}
    </div>
  );
}
