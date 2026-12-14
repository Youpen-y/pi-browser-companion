/**
 * OCR benchmark + budget check against the real service, using locally
 * generated dense PDFs (no network dependency).
 *
 *  [1] server self-description and the per-page image budget derived from it
 *  [2] 4 dense pages, explicit pages 1–4 (shows per-page image tokens + latency)
 *  [3] re-read of [2]'s document with the range "3-4" → served from cache
 *  [4] no pages argument on a 3-page document → default window
 *
 * Usage: npx tsx scripts/bench-ocr.ts [ocrBaseUrl]
 */
import { processPdf, buildPdfSummary, imagePixelBudget } from "../src/pdf.js";
import { buildDensePdf } from "./lib/build-test-pdf.js";

const ocrUrl = (process.argv[2] ?? "http://100.94.110.66:8901").replace(/\/+$/, "");

// ── [1] server self-description ────────────────────────────────────────
const models = (await (await fetch(`${ocrUrl}/v1/models`)).json()) as any;
const meta = models.data?.[0]?.meta ?? {};
const budget = imagePixelBudget(meta.n_ctx ?? 8192);
console.log(`[1] model=${String(models.data?.[0]?.id).split("/").pop()} n_ctx=${meta.n_ctx} → budget ${Math.round(budget / 784)} image tokens/page (${budget} px)`);

async function run(label: string, bytes: Uint8Array, pages?: (number | string)[]) {
  const t0 = Date.now();
  const r = await processPdf(bytes, ocrUrl, { pages, mode: "ocr" });
  console.log(`\n${label}: ${((Date.now() - t0) / 1000).toFixed(1)}s, usage=${JSON.stringify(r.usage)}`);
  console.log(buildPdfSummary(r, "bench").split("\n").slice(0, 3).join("\n"));
  return r;
}

const docA = buildDensePdf(4, 45);
const a = await run("[2] pages [1,2,3,4]", docA, [1, 2, 3, 4]);
console.log("   sample:", a.text.split("\n").find((l) => l.includes("Page 2 line 1:"))?.slice(0, 80));

await run("[3] pages [\"3-4\"] of the same document (cached)", docA, ["3-4"]);

const docB = buildDensePdf(3, 45);
await run("[4] no pages argument on a 3-page document", docB);
