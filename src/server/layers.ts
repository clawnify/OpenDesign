// Splitting an image into layers with Gemini Nano Banana 3, through OpenRouter.
//
// One request returns the inpainted background first, then each foreground
// element on its own full-size transparent PNG, in stacking order. The model
// does not always return the number of layers asked for, so the count is open.

const MODEL = "google/gemini-nano-banana-3";

/** OpenRouter's address for this workspace. The platform sets OPENROUTER_BASE_URL
 *  to the EU address when the workspace keeps its AI processing in the EU; the
 *  fallback is for running outside Clawnify only. */
export const openRouterBase = (configured?: string) =>
  (configured ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");

/** OpenRouter refuses a model with no provider in the workspace's data region
 *  (404, "No endpoints found supporting your data region"). Its EU address
 *  serves no image model, so image features are off for an EU workspace. */
export const isRegionRefusal = (status: number, message?: string) =>
  status === 404 && /data region/i.test(message ?? "");
export const REGION_IMAGE_MESSAGE =
  "AI images are not available while this workspace keeps its AI processing in the EU.";
/** A complex split can take several minutes. */
const TIMEOUT_MS = 300_000;

// Naming the layers keeps the model to the original positions; an open-ended
// "one layer per element" let it enlarge and re-centre elements, and repeat them.
const PROMPT =
  "Decompose this image into separate full-canvas registered layers, keeping every element at its EXACT original " +
  "pixel coordinates and scale (do not re-center, enlarge, crop or duplicate any layer). Return each layer as a " +
  "separate PNG image, in this order: (1) the clean, fully inpainted background with all foreground elements and " +
  "text removed, (2) the main subject, product, photo or illustration isolated on a transparent background, " +
  "(3) all headline and body text isolated on a transparent background, (4) any logo, icon or small graphic isolated " +
  "on a transparent background. Leave out a layer the image has nothing for.";

export const SPLIT_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface LayerImage { mime: string; bytes: Uint8Array }

export class SplitError extends Error {
  constructor(message: string, readonly status: 400 | 502 | 503) {
    super(message);
  }
}

export function parseDataUrl(url: string): LayerImage | null {
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
  if (!match) return null;
  let binary: string;
  try {
    binary = atob(match[2].replace(/\s/g, ""));
  } catch {
    return null; // bad base64 length or padding
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { mime: match[1], bytes };
}

function toDataUrl({ mime, bytes }: LayerImage): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}

/** The layers, background first. Throws SplitError with a message for the user. */
export async function splitImage(
  apiKey: string | undefined,
  image: LayerImage,
  baseUrl?: string,
): Promise<LayerImage[]> {
  if (!apiKey) {
    throw new SplitError("Splitting into layers needs an OpenRouter key. Set OPENROUTER_API_KEY for this app.", 503);
  }
  let res: Response;
  try {
    res = await fetch(`${openRouterBase(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        modalities: ["image", "text"],
        messages: [{
          role: "user",
          content: [
            { type: "image_url", image_url: { url: toDataUrl(image) } },
            { type: "text", text: PROMPT },
          ],
        }],
        image_config: { image_size: "2K" },
        // Google recommends high thinking for tight spatial registration.
        reasoning: { effort: "high" },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new SplitError("The image model did not answer in time. Try again.", 502);
  }
  const body = await res.json().catch(() => null) as
    | { choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[]; error?: { message?: string } }
    | null;
  if (!res.ok) {
    console.error("layer split failed", res.status, body?.error?.message);
    if (isRegionRefusal(res.status, body?.error?.message)) throw new SplitError(REGION_IMAGE_MESSAGE, 503);
    if (res.status === 401) throw new SplitError("The OpenRouter key was rejected. Check OPENROUTER_API_KEY.", 503);
    if (res.status === 402) throw new SplitError("There are no credits left for image generation.", 503);
    throw new SplitError("The image model could not split this image. Try again.", 502);
  }
  const layers = (body?.choices?.[0]?.message?.images ?? [])
    .map(entry => parseDataUrl(entry.image_url?.url ?? ""))
    .filter((layer): layer is LayerImage => !!layer && SPLIT_TYPES.has(layer.mime));
  if (layers.length < 2) {
    throw new SplitError("The image model returned this image as a single layer. Try again, or try another image.", 502);
  }
  return layers;
}
