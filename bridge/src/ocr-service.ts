/**
 * OCR service client.
 *
 * The OCR service is an OpenAI-compatible multimodal endpoint (e.g.
 * llama-server running PaddleOCR-VL): `GET /v1/models` names the model and
 * reports the context size; images are sent to `POST /v1/chat/completions` and
 * the transcription is streamed back (SSE). Used by the PDF pipeline
 * (pdf.ts renders pages and OCRs them one by one) and by `ocr_image` for
 * standalone images (processImageViaOcr).
 *
 * Cost model: OCR inference dominates (10–40s per dense page on a CPU server)
 * and the server's context is small (8K by default), so every image is sized
 * against the context ("token budget") and every request is sequential —
 * llama-server shares one context across its parallel slots and rejects
 * requests whose `prompt + max_tokens` doesn't fit.
 *
 * The service URL is a runtime value set from the extension settings
 * (chrome.storage → `set_ocr_url` WS message → PiAgent.setOcrUrl).
 */

// ── Limits ──────────────────────────────────────────────────────────────────

/** Image tokens ≈ pixels / 784: PaddleOCR-VL uses 14px patches merged 2×2, so one
 *  token covers 28×28 px (measured: a 1000×300 image → 406 prompt tokens). */
export const PIXELS_PER_TOKEN = 28 * 28;
/** Context left for the transcription (output tokens) — a dense page can need 2–3K. */
const OUTPUT_RESERVE_TOKENS = 4_000;
/** Chat-template tokens around the image. */
const PROMPT_OVERHEAD_TOKENS = 64;
/** Clamp for the per-image token budget, whatever the server's context size.
 *  (PaddleOCR-VL's mmproj itself caps an image at ~1M pixels ≈ 1,280 tokens, so
 *  images larger than that add upload size, not detail.) */
const MIN_IMAGE_TOKENS = 600;
export const MAX_IMAGE_TOKENS = 1_800;
/** Assumed server context when it doesn't report one (llama-server's default). */
const DEFAULT_SERVER_CTX = 8192;
/** Cap on a transcription's tokens. A dense page needs 1.5–3K; this stops a
 *  hallucination loop on a near-empty image from burning minutes, and together with
 *  the image budget keeps `prompt + max_tokens` inside the server's context. */
const MAX_OUTPUT_TOKENS = 4096;
/** Timeout for the wait before the first byte of a response (queueing on a busy server + image encoding). */
export const OCR_REQUEST_TIMEOUT_MS = 240_000;
/** Once text is streaming (~70–130 tok/s), this much silence means the request is stuck. */
const OCR_STALL_TIMEOUT_MS = 60_000;
/** How long a resolved server description (model id, context) is trusted. */
const SERVER_INFO_TTL_MS = 10 * 60_000;
/** Minimum gap between `onText` notifications while a transcription streams in. */
const STREAM_NOTIFY_INTERVAL_MS = 300;

// ── Types ───────────────────────────────────────────────────────────────────

export interface OcrServerInfo {
  /** Model id to send in chat-completion requests. */
  model: string;
  /** Context tokens the server reports (llama-server `--ctx-size`). */
  nCtx: number;
}

/** One image handed to the service. */
export interface OcrImage {
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
}

export interface OcrOutput {
  /** Transcription, trimmed; a trailing note when cut at the token limit. */
  text: string;
  promptTokens: number;
  completionTokens: number;
}

/** The server rejected a request because image + transcription didn't fit its context. */
export class OcrContextError extends Error {}

// ── Service discovery ───────────────────────────────────────────────────────

/** Join a base URL (possibly with a path prefix) with an endpoint path. */
function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

const serverInfoCache = new Map<string, { info: OcrServerInfo; resolvedAt: number }>();

/** Resolve the model id and context size per endpoint (re-checked every SERVER_INFO_TTL_MS
 *  so a server restarted with another model or context size is picked up). */
export async function resolveServer(baseUrl: string, timeoutMs: number): Promise<OcrServerInfo> {
  const cached = serverInfoCache.get(baseUrl);
  if (cached && Date.now() - cached.resolvedAt < SERVER_INFO_TTL_MS) return cached.info;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const modelsResp = await fetch(joinUrl(baseUrl, "/v1/models"), { signal: ac.signal });
    if (!modelsResp.ok) throw new Error(`GET /v1/models failed: ${modelsResp.status} ${modelsResp.statusText}`);
    const models = (await modelsResp.json()) as { data?: Array<{ id?: string; meta?: { n_ctx?: number } }> };
    // A server hosting several models (router) lists them all; the OCR model is the one named for it.
    const entry = models.data?.find((m) => /ocr/i.test(m.id ?? "")) ?? models.data?.[0];
    if (!entry?.id) throw new Error("OCR service returned no model in /v1/models");
    const info: OcrServerInfo = { model: entry.id, nCtx: entry.meta?.n_ctx ?? DEFAULT_SERVER_CTX };
    serverInfoCache.set(baseUrl, { info, resolvedAt: Date.now() });
    // A new server description may come with a different context: drop budget knowledge learned from the old one.
    learnedBudgets.delete(baseUrl);
    return info;
  } finally {
    clearTimeout(timer);
  }
}

// ── Budgets ─────────────────────────────────────────────────────────────────

/**
 * Per-image pixel budget that keeps an image inside the server's context, minus
 * room for its transcription. (The most an image may use; a smaller image is
 * sent at its natural size.)
 */
export function imagePixelBudget(nCtx: number): number {
  const tokens = Math.min(MAX_IMAGE_TOKENS, Math.max(MIN_IMAGE_TOKENS, nCtx - OUTPUT_RESERVE_TOKENS - PROMPT_OVERHEAD_TOKENS));
  return tokens * PIXELS_PER_TOKEN;
}

/** Budgets learned from "context exceeded" replies, per endpoint (the reported n_ctx may overstate what a request gets). */
const learnedBudgets = new Map<string, number>();

export function learnedPixelBudget(baseUrl: string): number | undefined {
  return learnedBudgets.get(baseUrl);
}

export function rememberPixelBudget(baseUrl: string, budget: number): void {
  learnedBudgets.set(baseUrl, budget);
}

export function minPixelBudget(): number {
  return MIN_IMAGE_TOKENS * PIXELS_PER_TOKEN;
}

// ── Transcription ───────────────────────────────────────────────────────────

/**
 * OCR one image via the OpenAI-compatible chat endpoint. The transcription is
 * streamed (SSE) so `onText` can show it as it arrives; the resolved text and
 * token usage are returned once complete.
 *
 * Sampling is greedy (temperature 0): with the server's default sampling the
 * model tends to dress plain text up as table markup, and the same page reads
 * differently every time. `signal` (the user's abort) cancels the request.
 */
export async function ocrImage(
  baseUrl: string,
  server: OcrServerInfo,
  image: OcrImage,
  onText?: (textSoFar: string) => void,
  signal?: AbortSignal,
): Promise<OcrOutput> {
  const imageTokens = Math.ceil((image.width * image.height) / PIXELS_PER_TOKEN);
  const body = {
    model: server.model,
    temperature: 0,
    max_tokens: Math.min(MAX_OUTPUT_TOKENS, Math.max(512, server.nCtx - imageTokens - PROMPT_OVERHEAD_TOKENS - 32)),
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}` },
          },
          { type: "text", text: "" },
        ],
      },
    ],
  };
  // One controller carries three deadlines: the user's abort, the wait for a
  // first byte, and — once text flows — a limit on silence between chunks.
  const ac = new AbortController();
  const onUserAbort = () => ac.abort(new Error("aborted"));
  signal?.addEventListener("abort", onUserAbort, { once: true });
  if (signal?.aborted) onUserAbort();
  let timer = setTimeout(
    () => ac.abort(new Error(`OCR service sent nothing for ${OCR_REQUEST_TIMEOUT_MS / 1000}s (overloaded or stuck)`)),
    OCR_REQUEST_TIMEOUT_MS,
  );
  const sawData = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(new Error(`OCR stream stalled for ${OCR_STALL_TIMEOUT_MS / 1000}s`)), OCR_STALL_TIMEOUT_MS);
  };
  try {
    const resp = await fetch(joinUrl(baseUrl, "/v1/chat/completions"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    }).catch((err: unknown) => {
      throw ac.signal.aborted ? ac.signal.reason : err;
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      if (/context size/i.test(detail)) throw new OcrContextError(detail.slice(0, 200));
      throw new Error(`OCR service responded ${resp.status}: ${detail.slice(0, 200)}`);
    }

    type Chunk = {
      choices?: Array<{ delta?: { content?: string }; finish_reason?: string; message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    let text = "";
    let finishReason: string | undefined;
    const usage = { promptTokens: 0, completionTokens: 0 };
    const take = (json: Chunk) => {
      const choice = json.choices?.[0];
      const piece = choice?.delta?.content ?? choice?.message?.content;
      if (typeof piece === "string" && piece) text += piece;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (typeof json.usage?.prompt_tokens === "number") usage.promptTokens = json.usage.prompt_tokens;
      if (typeof json.usage?.completion_tokens === "number") usage.completionTokens = json.usage.completion_tokens;
    };

    const isStream = (resp.headers.get("content-type") ?? "").includes("text/event-stream");
    if (!isStream) {
      // A server that answered with plain JSON despite `stream: true`.
      sawData();
      take((await resp.json().catch((err: unknown) => { throw ac.signal.aborted ? ac.signal.reason : err; })) as Chunk);
      onText?.(text);
    } else {
      if (!resp.body) throw new Error("OCR service returned an empty stream");
      const decoder = new TextDecoder();
      let buffer = "";
      let lastNotify = 0;
      for await (const chunk of resp.body) {
        sawData();
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const before = text;
            take(JSON.parse(data) as Chunk);
            if (onText && text !== before && Date.now() - lastNotify >= STREAM_NOTIFY_INTERVAL_MS) {
              lastNotify = Date.now();
              onText(text);
            }
          } catch { /* not JSON (e.g. a keep-alive comment) */ }
        }
      }
      onText?.(text);
    }

    text = text.trim();
    return {
      text: finishReason === "length" && text ? `${text}\n\n_(output truncated at the token limit)_` : text,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    };
  } catch (err) {
    // Surface our own deadline reasons (fetch reports them as a generic AbortError).
    if (ac.signal.aborted && ac.signal.reason instanceof Error) throw ac.signal.reason;
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onUserAbort);
  }
}

// ── Image helpers ───────────────────────────────────────────────────────────

/** Sniff an image's MIME type from its magic bytes (png, jpeg, gif, webp, bmp). */
export function imageMimeType(bytes: Uint8Array): string {
  const b = (i: number) => bytes[i] ?? 0;
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (b(0) === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 2) === "BM") return "image/bmp";
  return "image/png";
}

/** Pixel dimensions from the file header (png, jpeg, gif, webp); null when unknown. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number) => view.getUint32(o);
  const u16 = (o: number) => view.getUint16(o);
  const u32le = (o: number) => view.getUint32(o, true);
  const u16le = (o: number) => view.getUint16(o, true);
  if (bytes.length < 24) return null;
  if (u32(0) === 0x89504e47) return { width: u32(16), height: u32(20) }; // PNG IHDR
  if (u16(0) === 0xffd8) {
    // JPEG: walk the segments to a Start-Of-Frame marker.
    let o = 2;
    while (o + 9 < bytes.length) {
      if (bytes[o] !== 0xff) return null;
      const marker = bytes[o + 1];
      if (marker === 0xff) { o += 1; continue; } // fill byte before a marker
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; } // standalone markers
      const length = u16(o + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: u16(o + 5), width: u16(o + 7) };
      }
      o += 2 + length;
    }
    return null;
  }
  if (u16(0) === 0x424d && bytes.length >= 26) return { width: view.getInt32(18), height: Math.abs(view.getInt32(22)) }; // BMP
  if (u32(0) === 0x47494638) return { width: u16le(6), height: u16le(8) }; // GIF (little-endian)
  // WebP (little-endian fields): RIFF header, then a VP8 / VP8L / VP8X chunk.
  if (u32(0) === 0x52494646 && u32(8) === 0x56503820) return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff }; // VP8 (lossy)
  if (u32(0) === 0x52494646 && u32(8) === 0x5650384c) { // VP8L (lossless): 14-bit width−1 then height−1, from byte 21
    const bits = u32le(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (u32(0) === 0x52494646 && u32(8) === 0x56503858 && bytes.length >= 30) { // VP8X (extended): 24-bit canvas size−1
    return { width: (u32le(24) & 0xffffff) + 1, height: (u32le(27) & 0xffffff) + 1 };
  }
  return null;
}

// ── Standalone images ───────────────────────────────────────────────────────

export interface ImageOcrResult {
  text: string;
  mimeType: string;
  width: number;
  height: number;
  durationMs: number;
  usage: { promptTokens: number; completionTokens: number };
}

/**
 * OCR a standalone image (a photo, screenshot, meme, infographic…). Sent as is —
 * the service scales it to its own input limit, so nothing is resized here; a
 * request the service still can't fit surfaces as an error.
 */
export async function processImageViaOcr(
  bytes: Uint8Array,
  ocrBaseUrl: string,
  options: { onProgress?: (textSoFar: string) => void; signal?: AbortSignal } = {},
): Promise<ImageOcrResult> {
  const baseUrl = ocrBaseUrl.replace(/\/+$/, "");
  const started = Date.now();
  const server = await resolveServer(baseUrl, OCR_REQUEST_TIMEOUT_MS);
  const mimeType = imageMimeType(bytes);
  const size = imageSize(bytes) ?? { width: 0, height: 0 };
  const out = await ocrImage(
    baseUrl,
    server,
    { bytes, mimeType, width: size.width, height: size.height },
    options.onProgress,
    options.signal,
  );
  console.log(
    `[ocr] image ${size.width}x${size.height} ${mimeType} (${(bytes.length / 1024).toFixed(0)} KB) ` +
      `→ ${out.promptTokens}+${out.completionTokens} tokens in ${Date.now() - started}ms`,
  );
  return {
    text: out.text,
    mimeType,
    width: size.width,
    height: size.height,
    durationMs: Date.now() - started,
    usage: { promptTokens: out.promptTokens, completionTokens: out.completionTokens },
  };
}
