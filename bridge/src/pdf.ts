/**
 * PDF reading (see ocr-service.ts for the OCR client).
 *
 * Two modes, set per deployment (PI_CHROME_PDF_MODE, default "auto"):
 *  - "auto": each page's text layer is taken when it has one (fast, exact);
 *    pages with an empty or thin text layer (scans, photos) are rendered and
 *    OCR'd instead.
 *  - "ocr": every selected page is rendered with clawpdf (PDFium WASM) and
 *    OCR'd, whatever its text layer says.
 *
 * Either way no page images are returned to the agent — text is the result.
 * OCR'd pages are rendered one at a time against a per-page pixel budget so
 * each fits the service's context with room for its transcription; a small
 * default window of pages is read unless the caller selects pages; finished
 * pages are cached per document.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createEngine, type PdfEngine, type PdfImage, type PdfDocument } from "clawpdf";
import {
  ocrImage,
  resolveServer,
  imagePixelBudget,
  learnedPixelBudget,
  rememberPixelBudget,
  minPixelBudget,
  OcrContextError,
  OCR_REQUEST_TIMEOUT_MS,
  PIXELS_PER_TOKEN,
} from "./ocr-service.js";

// ── Limits ──────────────────────────────────────────────────────────────────

/** Hard cap on pages read in one call (each OCR'd page is one slow HTTP round-trip). */
export const MAX_PAGES_PER_CALL = 30;
/** Pages read when the caller doesn't select any — keeps the default call bounded. */
export const DEFAULT_PAGE_WINDOW = 5;
/** Max characters of page text returned to the model. */
const MAX_TEXT_CHARS = 50_000;
/** Render resolution requested before the token budget scales it down. */
const RENDER_DPI = 150;
/** A page whose text layer is shorter than this (after trim) counts as having none and is OCR'd. */
const MIN_TEXT_LAYER_CHARS = 200;
/** OCR'd pages kept in the per-process cache (≈ a few MB of text). */
const CACHE_MAX_ENTRIES = 300;

// ── Types ───────────────────────────────────────────────────────────────────

export type PdfReadMode = "ocr" | "auto";

/** A page selection as accepted from the model: a 1-based page number or a "first-last" range. */
export type PageSpec = number | string;

export interface PdfReadResult {
  /** Text of the processed pages, each under a `## Page N` heading. */
  text: string;
  /** 1-based page numbers read, ascending. */
  pagesProcessed: number[];
  /** Of those, the pages taken from the PDF's own text layer (auto mode). */
  textLayerPages: number[];
  /** Of those, the pages read by OCR (including ones served from cache). */
  ocrPages: number[];
  /** Total page count of the document. */
  totalPages: number;
  /** Requested pages dropped because they exceed MAX_PAGES_PER_CALL. */
  pagesCapped: boolean;
  /** Text was cut at MAX_TEXT_CHARS. */
  textTruncated: boolean;
  /** Wall time of the call. */
  durationMs: number;
  /** Token usage reported by the OCR service for the pages OCR'd in this call. */
  usage: { promptTokens: number; completionTokens: number };
  /** The OCR endpoint actually used. */
  ocrBaseUrl: string;
}

/** Live view of a call in progress, for `onProgress`. */
export interface ReadProgress {
  /** Text per finished page (text-layer pages, cached pages, OCR'd pages), by page number. */
  pagesText: Map<number, string>;
  /** Total page count of the document. */
  totalPages: number;
  /** Pages taken from the text layer so far. */
  textLayerPages: number[];
  /** Page being OCR'd now, if any. */
  page: number | null;
  /** Text streamed so far for `page`. */
  partialText: string;
  /** Position of `page` among the pages this call OCRs, and how many there are. */
  index: number;
  total: number;
  /** When the call started (epoch ms). */
  startedAt: number;
}

// ── Page selection ──────────────────────────────────────────────────────────

/**
 * Resolve the model's page selection into sorted, unique 1-based page numbers.
 * No selection → the first DEFAULT_PAGE_WINDOW pages. Out-of-range numbers are
 * ignored; the result is capped at MAX_PAGES_PER_CALL (the caller reports the cut).
 */
export function resolvePages(spec: PageSpec[] | undefined, totalPages: number): { pages: number[]; capped: boolean } {
  if (totalPages < 1) return { pages: [], capped: false };
  const wanted: number[] = [];
  if (!spec || spec.length === 0) {
    for (let p = 1; p <= Math.min(DEFAULT_PAGE_WINDOW, totalPages); p++) wanted.push(p);
  } else {
    for (const item of spec) {
      const range = typeof item === "string" ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(item) : null;
      if (range) {
        const first = Math.max(1, Number(range[1]));
        const last = Math.min(totalPages, Number(range[2]));
        for (let p = first; p <= last; p++) wanted.push(p);
        continue;
      }
      const n = Number(item);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`Invalid page ${JSON.stringify(item)} — use 1-based page numbers or ranges like "3-5"`);
      }
      if (n <= totalPages) wanted.push(n);
    }
  }
  const pages = [...new Set(wanted)].sort((a, b) => a - b);
  if (pages.length === 0) throw new Error(`None of the requested pages exist (document has ${totalPages} pages)`);
  return pages.length > MAX_PAGES_PER_CALL
    ? { pages: pages.slice(0, MAX_PAGES_PER_CALL), capped: true }
    : { pages, capped: false };
}

// ── Per-page OCR cache ──────────────────────────────────────────────────────

/** OCR text per (endpoint, document hash, render budget, page) — a repeat read of the same PDF is instant. */
const pageCache = new Map<string, string>();

function cacheKey(baseUrl: string, docHash: string, page: number, pixelBudget: number): string {
  return `${baseUrl}|${docHash}|${pixelBudget}|${page}`;
}

function cacheGet(key: string): string | undefined {
  const value = pageCache.get(key);
  if (value !== undefined) {
    pageCache.delete(key);
    pageCache.set(key, value); // touch (LRU)
  }
  return value;
}

function cacheSet(key: string, value: string): void {
  pageCache.set(key, value);
  if (pageCache.size > CACHE_MAX_ENTRIES) {
    const oldest = pageCache.keys().next().value;
    if (oldest !== undefined) pageCache.delete(oldest);
  }
}

// ── PDF engine ──────────────────────────────────────────────────────────────

/** Shared PDFium engine — the WASM is loaded once per process and reused
 *  across documents (per clawpdf's server guidance). A failed load is not
 *  cached so the next PDF retries. */
let enginePromise: Promise<PdfEngine> | null = null;
function getEngine(): Promise<PdfEngine> {
  if (!enginePromise) {
    enginePromise = createEngine().catch((err: unknown) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}

/** The page's text layer, trimmed; empty when the page has no usable text. */
function textLayerOf(doc: PdfDocument, page: number): string {
  try {
    return doc.text({ pages: [page], maxChars: MAX_TEXT_CHARS }).trim();
  } catch {
    return ""; // a page PDFium can't read as text is simply OCR'd
  }
}

/** Render one page, at most `pixelBudget` pixels, in its own extract call:
 *  clawpdf's `maxPixels` is a budget that each page may use up in full, so
 *  rendering pages together would let the first one starve the rest. */
async function renderPage(doc: PdfDocument, page: number, pixelBudget: number): Promise<PdfImage> {
  const result = await doc.extract({
    mode: "images",
    pages: [page],
    image: { dpi: RENDER_DPI, maxPixels: pixelBudget, forms: true },
  });
  const image = result.images[0];
  if (!image) throw new Error(`failed to render page ${page}`);
  return image;
}

// ── Main entry ──────────────────────────────────────────────────────────────

/**
 * Read the selected pages of a PDF: from the text layer where allowed and
 * available (auto mode), otherwise by rendering and OCRing them one at a time
 * (see ocr-service.ts for why OCR requests are never concurrent). OCR'd pages
 * of the same document are served from cache on repeat reads. `onProgress`
 * gets a live view as each transcription streams in.
 */
export async function processPdf(
  bytes: Uint8Array,
  ocrBaseUrl: string,
  options: { pages?: PageSpec[]; mode?: PdfReadMode; signal?: AbortSignal; onProgress?: (progress: ReadProgress) => void } = {},
): Promise<PdfReadResult> {
  const mode = options.mode ?? "auto";
  const baseUrl = ocrBaseUrl.replace(/\/+$/, "");
  const started = Date.now();
  const server = await resolveServer(baseUrl, OCR_REQUEST_TIMEOUT_MS);
  const docHash = createHash("sha256").update(bytes).digest("hex");
  const usage = { promptTokens: 0, completionTokens: 0 };

  const engine = await getEngine();
  const doc = await engine.open(bytes);
  try {
    const totalPages = doc.pageCount;
    const { pages, capped } = resolvePages(options.pages, totalPages);
    const keyFor = (pixelBudget: number) => (page: number) => cacheKey(baseUrl, docHash, page, pixelBudget);

    // Text layer first (auto mode): a page with a usable one never reaches the OCR service.
    const pagesText = new Map<number, string>();
    const textLayerPages: number[] = [];
    if (mode === "auto") {
      for (const page of pages) {
        const layer = textLayerOf(doc, page);
        if (layer.length >= MIN_TEXT_LAYER_CHARS) {
          pagesText.set(page, layer);
          textLayerPages.push(page);
        }
      }
    }
    const needsOcr = pages.filter((page) => !textLayerPages.includes(page));

    // OCR pages not in cache. A budget learned from an earlier "context exceeded"
    // reply has its own cache keys, so both it and the default budget are checked.
    const defaultBudget = imagePixelBudget(server.nCtx);
    const learnedBudget = learnedPixelBudget(baseUrl);
    const storedBudget = new Map<number, number>(); // page → budget whose cache entry holds its text
    const todo: number[] = [];
    for (const page of needsOcr) {
      const candidates = learnedBudget && learnedBudget !== defaultBudget ? [learnedBudget, defaultBudget] : [defaultBudget];
      const hit = candidates.find((b) => cacheGet(keyFor(b)(page)) !== undefined);
      if (hit !== undefined) {
        storedBudget.set(page, hit);
        pagesText.set(page, cacheGet(keyFor(hit)(page)) ?? "");
      } else {
        todo.push(page);
      }
    }
    const pixelBudget = learnedBudget ?? defaultBudget; // starting budget for pages OCR'd in this call
    if (todo.length > 0) {
      console.log(
        `[ocr] ${server.model.split("/").pop()}: ${todo.length} page(s) to OCR${textLayerPages.length ? ` (${textLayerPages.length} from text layer)` : ""}, budget ${Math.round(pixelBudget / PIXELS_PER_TOKEN)} image tokens/page`,
      );
    } else if (textLayerPages.length) {
      console.log(`[pdf] ${textLayerPages.length} page(s) read from the text layer, no OCR needed`);
    }

    const notify = (page: number | null, partialText: string, index: number) =>
      options.onProgress?.({
        pagesText: new Map(pagesText), totalPages, textLayerPages: [...textLayerPages], page, partialText,
        index, total: todo.length, startedAt: started,
      });
    notify(null, "", 0);

    for (const [i, page] of todo.entries()) {
      if (options.signal?.aborted) throw new Error("aborted");
      notify(page, "", i + 1);
      let budget = pixelBudget;
      for (let attempt = 1; ; attempt++) {
        const image = await renderPage(doc, page, budget);
        const t0 = Date.now();
        try {
          const out = await ocrImage(
            baseUrl,
            server,
            { bytes: image.bytes, mimeType: "image/png", width: image.width, height: image.height },
            (textSoFar) => notify(page, textSoFar, i + 1),
            options.signal,
          );
          usage.promptTokens += out.promptTokens;
          usage.completionTokens += out.completionTokens;
          cacheSet(keyFor(budget)(page), out.text);
          storedBudget.set(page, budget);
          pagesText.set(page, out.text);
          notify(null, "", i + 1);
          console.log(
            `[ocr] page ${page} ${image.width}x${image.height} (${Math.ceil((image.width * image.height) / PIXELS_PER_TOKEN)} img tokens) ` +
              `→ ${out.promptTokens}+${out.completionTokens} tokens in ${Date.now() - t0}ms`,
          );
          break;
        } catch (err) {
          // The image didn't fit with room for its text: halve it and retry, and
          // remember the smaller budget so later pages don't repeat the failure.
          const floor = minPixelBudget();
          if (attempt < 4 && err instanceof OcrContextError && budget > floor) {
            budget = Math.max(floor, Math.floor(budget / 2));
            rememberPixelBudget(baseUrl, budget);
            notify(page, "", i + 1); // drop the failed attempt's partial text from the live view
            console.warn(`[ocr] page ${page}: context exceeded, retrying at ${Math.round(budget / PIXELS_PER_TOKEN)} image tokens`);
            continue;
          }
          throw err;
        }
      }
    }

    const blocks = pages.map((page) => `## Page ${page}\n\n${pagesText.get(page) || "_(no text found)_"}`);
    let text = blocks.join("\n\n");
    let textTruncated = false;
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS) + "\n\n…";
      textTruncated = true;
    }

    return {
      text,
      pagesProcessed: pages,
      textLayerPages,
      ocrPages: needsOcr,
      totalPages,
      pagesCapped: capped,
      textTruncated,
      durationMs: Date.now() - started,
      usage,
      ocrBaseUrl: baseUrl,
    };
  } finally {
    doc.destroy();
  }
}

// ── Byte sources shared with the image path ─────────────────────────────────

/**
 * Decode a base64 string (as forwarded by the extension) into bytes.
 * Node's Buffer handles both pure base64 and data: URLs.
 */
export function bytesFromBase64(base64: string): Uint8Array {
  const stripped = base64.startsWith("data:") ? base64.split(",")[1] ?? "" : base64;
  return Uint8Array.from(Buffer.from(stripped, "base64"));
}

/**
 * Read bytes from a file:// URL (local PDFs/images opened in the browser).
 * Extensions cannot fetch file:// URLs, so the bridge reads them from disk.
 * Callers must apply their own sensitive-path policy first.
 */
export async function bytesFromFileUrl(fileUrl: string): Promise<Uint8Array> {
  return Uint8Array.from(await readFile(fileURLToPath(fileUrl)));
}

/** "1,2,3,7" → "1–3, 7" */
function formatPageList(pages: number[]): string {
  const parts: string[] = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? String(pages[i]) : `${pages[i]}–${pages[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** Build the text result shown to the model. */
export function buildPdfSummary(result: PdfReadResult, source: string): string {
  const parts: string[] = [];
  const done = result.pagesProcessed;
  parts.push(`# PDF read (${source})`);
  const elapsed = Math.round(result.durationMs / 1000);
  if (result.ocrPages.length === 0) {
    parts.push(`Pages read: ${formatPageList(done)} of ${result.totalPages} (${elapsed}s) — from the PDF's own text layer, exact and fast`);
  } else {
    const how = result.textLayerPages.length
      ? ` (${formatPageList(result.textLayerPages)} from the text layer, ${formatPageList(result.ocrPages)} by OCR)`
      : "";
    parts.push(`Pages read: ${formatPageList(done)} of ${result.totalPages} (${elapsed}s)${how}`);
  }

  const unread = result.totalPages - done.length;
  if (unread > 0) {
    // When the read pages are a prefix 1..k, suggest the remainder as one range.
    const isPrefix = done.every((p, i) => p === i + 1);
    const next = isPrefix ? ` ["${done.length + 1}-${result.totalPages}"]` : ` (1-based numbers or "first-last" ranges)`;
    parts.push(
      result.ocrPages.length === 0
        ? `This PDF has a text layer, so reading more pages is fast: call read_page_content again with pages${next}.`
        : `${unread} page(s) not read yet. OCR is slow (10–40s per page), so request more only when needed: call read_page_content again with pages${next}.`,
    );
  }
  if (result.pagesCapped) {
    parts.push(`⚠️ Only the first ${MAX_PAGES_PER_CALL} requested pages were processed; request the rest in another call.`);
  }
  if (result.textTruncated) {
    parts.push("⚠️ Text truncated to fit context; ask for specific pages if needed.");
  }
  parts.push("");
  if (result.text.trim()) {
    parts.push(result.text);
  } else {
    parts.push("_(No text found — the document may be empty or the OCR service failed to read it.)_");
  }
  return parts.join("\n");
}
