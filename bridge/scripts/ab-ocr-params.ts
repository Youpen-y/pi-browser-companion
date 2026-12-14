/**
 * A/B experiment on OCR request parameters, using a real dense page (arxiv paper
 * page 1; falls back to a synthetic page when arxiv is unreachable).
 *
 *   A: empty prompt, server-default sampling (what the bridge sends today)
 *   B: empty prompt, temperature 0
 *   C: "OCR" prompt, temperature 0
 *
 * Usage: npx tsx scripts/ab-ocr-params.ts [ocrBaseUrl]
 */
import { extractPdf } from "clawpdf";

const ocrUrl = (process.argv[2] ?? "http://100.94.110.66:8901").replace(/\/+$/, "");
const model = ((await (await fetch(`${ocrUrl}/v1/models`)).json()) as any).data[0].id;

let pdf: Uint8Array;
let source: string;
try {
  const resp = await fetch("https://arxiv.org/pdf/2606.03264", { signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) throw new Error(String(resp.status));
  pdf = new Uint8Array(await resp.arrayBuffer());
  source = "arxiv 2606.03264 page 1";
} catch {
  const { buildDensePdf } = await import("./lib/build-test-pdf.js");
  pdf = buildDensePdf(1, 45);
  source = "synthetic dense page";
}
const rendered = await extractPdf(pdf, { mode: "images", pages: [1], image: { dpi: 150, maxPixels: 1800 * 784, forms: true } });
const img = rendered.images[0];
const dataUrl = `data:image/png;base64,${Buffer.from(img.bytes).toString("base64")}`;
console.log(`page: ${source}, ${img.width}x${img.height}, ${(img.bytes.length / 1024).toFixed(0)} KB PNG\n`);

async function ocr(prompt: string, temperature?: number) {
  const body: Record<string, unknown> = {
    model,
    max_tokens: 4096,
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: dataUrl } }, { type: "text", text: prompt }] }],
  };
  if (temperature !== undefined) body.temperature = temperature;
  const t0 = Date.now();
  const r = await fetch(`${ocrUrl}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json: any = await r.json();
  const text: string = json.choices?.[0]?.message?.content ?? "";
  const genMs = json.timings?.predicted_ms ?? 0;
  return { text, ms: Date.now() - t0, genMs, promptTokens: json.usage?.prompt_tokens, outTokens: json.usage?.completion_tokens, tokPerSec: outTokensSafe(json) };
}
function outTokensSafe(json: any) {
  const n = json.usage?.completion_tokens ?? 0;
  const ms = json.timings?.predicted_ms ?? 1;
  return Math.round(n / (ms / 1000));
}

const variants: Array<[string, string, number | undefined]> = [
  ["A: empty prompt, default sampling", "", undefined],
  ["B: empty prompt, temperature 0", "", 0],
  ['C: "OCR" prompt, temperature 0', "OCR", 0],
];
const results: Array<ReturnType<typeof ocr> extends Promise<infer T> ? T : never> = [];
for (const [label, prompt, temp] of variants) {
  const r = await ocr(prompt, temp);
  results.push(r);
  console.log(`── ${label} ── ${r.ms}ms, ${r.promptTokens}+${r.outTokens} tokens, ${r.tokPerSec} tok/s, ${r.text.length} chars`);
  console.log(r.text.slice(0, 700).replace(/\n/g, "\n   "));
  console.log();
}
const [a, b, c] = results;
const same = (x: string, y: string) => x.trim() === y.trim();
console.log(`identical text: A=B ${same(a.text, b.text)}, B=C ${same(b.text, c.text)}`);
