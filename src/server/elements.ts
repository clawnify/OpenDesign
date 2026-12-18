// Generating canvas elements with AI through OpenRouter:
//  1. SVG elements (vector graphics parsed directly into Fabric objects)
//  2. Transparent-background illustrations (RGBA PNGs via Nano Banana 3)

import {
  isRegionRefusal,
  openRouterBase,
  parseDataUrl,
  REGION_IMAGE_MESSAGE,
  SPLIT_TYPES,
  type LayerImage,
} from "./layers.js";

// Gemini 3.1 Flash Lite answers on OpenRouter's global and EU addresses;
// Gemini 2.5 Flash, used before, has no EU provider.
const SVG_MODEL = "google/gemini-3.1-flash-lite";
const ILLUSTRATION_MODEL = "google/gemini-nano-banana-3";
const SVG_TIMEOUT_MS = 60_000;
const ILLUSTRATION_TIMEOUT_MS = 180_000;

const SVG_SYSTEM_PROMPT =
  "You are an expert vector graphic designer. Generate a clean, visually polished, self-contained SVG element " +
  "matching the user's description. Rules:\n" +
  "- Output ONLY raw <svg ...>...</svg> markup with no explanation or markdown fences.\n" +
  "- Always include xmlns=\"http://www.w3.org/2000/svg\" and a square or well-proportioned viewBox (e.g. viewBox=\"0 0 256 256\").\n" +
  "- Keep the background transparent (do NOT add a full-canvas background rectangle unless explicitly requested).\n" +
  "- Use clean SVG primitives (path, circle, rect, ellipse, polygon, line, defs/linearGradient). Never use <script>, <foreignObject>, external URLs, or event handlers.";

export class ElementError extends Error {
  constructor(message: string, readonly status: 400 | 502 | 503) {
    super(message);
  }
}

/**
 * Extract the first <svg>...</svg> block from model output and strip unsafe
 * constructs (scripts, foreignObject, event handlers, external references).
 * Returns null if no valid drawable SVG is present.
 */
export function extractAndSanitizeSvg(raw: string): string | null {
  const cleaned = raw
    .replace(/```(?:svg|xml|html)?\s*/gi, "")
    .replace(/```/g, "");
  const match = /<svg\b[^>]*>[\s\S]*?<\/svg>/i.exec(cleaned);
  if (!match) return null;

  let svg = match[0]
    // Remove dangerous elements completely
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    // Strip inline event handlers (onclick, onload, etc.)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    // Strip javascript: and external http(s): references in href/xlink:href/src
    .replace(/\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript:|data:text\/html|https?:\/\/)[^"]*"|'\s*(?:javascript:|data:text\/html|https?:\/\/)[^']*')/gi, "")
    // Strip CSS @import and external url(...) inside <style>
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\(\s*['"]?\s*(?:https?:\/\/|javascript:)[^)]*\)/gi, "none");

  // Ensure XML namespace so DOMParser parses as SVG cleanly
  if (!/\bxmlns\s*=/i.test(svg.slice(0, svg.indexOf(">") + 1))) {
    svg = svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  // Must contain at least one drawable SVG element
  if (!/<(?:path|rect|circle|ellipse|polygon|polyline|line|text|use)\b/i.test(svg)) {
    return null;
  }

  return svg.trim();
}

export async function generateSvgElement(
  apiKey: string | undefined,
  prompt: string,
  baseUrl?: string,
): Promise<string> {
  if (!apiKey) {
    throw new ElementError("AI element generation needs an OpenRouter key. Set OPENROUTER_API_KEY for this app.", 503);
  }
  let res: Response;
  try {
    res = await fetch(`${openRouterBase(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: SVG_MODEL,
        temperature: 0.4,
        max_tokens: 4096,
        messages: [
          { role: "system", content: SVG_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(SVG_TIMEOUT_MS),
    });
  } catch {
    throw new ElementError("The AI model did not answer in time. Try again.", 502);
  }

  const body = await res.json().catch(() => null) as
    | { choices?: { message?: { content?: string } }[]; error?: { message?: string } }
    | null;

  if (!res.ok) {
    console.error("svg generation failed", res.status, body?.error?.message);
    if (res.status === 401) throw new ElementError("The OpenRouter key was rejected. Check OPENROUTER_API_KEY.", 503);
    if (res.status === 402) throw new ElementError("There are no credits left for AI generation.", 503);
    throw new ElementError("Could not generate an SVG for that prompt. Try again.", 502);
  }

  const content = body?.choices?.[0]?.message?.content ?? "";
  const svg = extractAndSanitizeSvg(content);
  if (!svg) {
    throw new ElementError("The model did not return a valid SVG. Try rephrasing your prompt.", 502);
  }
  return svg;
}

export async function generateTransparentIllustration(
  apiKey: string | undefined,
  prompt: string,
  baseUrl?: string,
): Promise<LayerImage> {
  if (!apiKey) {
    throw new ElementError("AI illustration generation needs an OpenRouter key. Set OPENROUTER_API_KEY for this app.", 503);
  }
  const fullPrompt =
    `Create a standalone illustration of: ${prompt}. ` +
    "Isolate the subject cleanly on a completely transparent RGBA background (alpha = 0 everywhere outside the subject). " +
    "Do not draw any background color, backdrop, frame, border, floor shadow on white, or checkerboard pattern. " +
    "Return a single transparent PNG image.";

  let res: Response;
  try {
    res = await fetch(`${openRouterBase(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ILLUSTRATION_MODEL,
        modalities: ["image", "text"],
        messages: [{ role: "user", content: fullPrompt }],
        image_config: { image_size: "1K" },
      }),
      signal: AbortSignal.timeout(ILLUSTRATION_TIMEOUT_MS),
    });
  } catch {
    throw new ElementError("The image model did not answer in time. Try again.", 502);
  }

  const body = await res.json().catch(() => null) as
    | { choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[]; error?: { message?: string } }
    | null;

  if (!res.ok) {
    console.error("illustration generation failed", res.status, body?.error?.message);
    if (isRegionRefusal(res.status, body?.error?.message)) throw new ElementError(REGION_IMAGE_MESSAGE, 503);
    if (res.status === 401) throw new ElementError("The OpenRouter key was rejected. Check OPENROUTER_API_KEY.", 503);
    if (res.status === 402) throw new ElementError("There are no credits left for image generation.", 503);
    throw new ElementError("The image model could not generate that illustration. Try again.", 502);
  }

  const image = (body?.choices?.[0]?.message?.images ?? [])
    .map((entry) => parseDataUrl(entry.image_url?.url ?? ""))
    .find((item): item is LayerImage => !!item && SPLIT_TYPES.has(item.mime));

  if (!image) {
    throw new ElementError("The image model did not return an image. Try rephrasing your prompt.", 502);
  }
  return image;
}
