/**
 * PDF read modes:
 *  [1] auto, born-digital PDF  → every page from the text layer, no OCR call, ~instant
 *  [2] auto, mixed PDF         → text pages from the layer, blank page by OCR
 *  [3] ocr mode                → everything by OCR (even with a text layer)
 *
 * Usage: npx tsx scripts/test-pdf-modes.ts [ocrBaseUrl]
 */
import { processPdf, buildPdfSummary } from "../src/pdf.js";
import { buildDensePdf, buildMixedPdf } from "./lib/build-test-pdf.js";

const ocrUrl = process.argv[2] ?? "http://100.94.110.66:8901";
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "   ✅" : "   ❌"} ${label}`); if (!ok) failures++; };

// ── [1] auto, text layer everywhere ─────────────────────────────────────
{
  const t0 = Date.now();
  const r = await processPdf(buildDensePdf(4, 45), ocrUrl, { mode: "auto" });
  console.log(`[1] auto on a 4-page text PDF: ${Date.now() - t0}ms`);
  check(r.textLayerPages.join() === "1,2,3,4" && r.ocrPages.length === 0, "all 4 pages from the text layer, none OCR'd");
  check(r.usage.promptTokens === 0 && r.usage.completionTokens === 0, "no OCR service calls");
  check(Date.now() - t0 < 1500, "fast (no rendering, no inference)");
  check(/Page 1 line 1: the quick brown fox/.test(r.text) && /Page 4 line 45:/.test(r.text), "text layer content is exact");
  console.log("   summary:", buildPdfSummary(r, "test").split("\n").slice(0, 2).join(" | "));
}

// ── [2] auto, mixed: 2 text pages + 1 blank ─────────────────────────────
{
  const r = await processPdf(buildMixedPdf(2, 1), ocrUrl, { mode: "auto" });
  console.log(`[2] auto on 2 text pages + 1 blank page: ${Math.round(r.durationMs / 1000)}s, usage=${JSON.stringify(r.usage)}`);
  check(r.textLayerPages.join() === "1,2", "pages 1–2 from the text layer");
  check(r.ocrPages.join() === "3", "blank page 3 fell back to OCR");
  console.log("   summary:", buildPdfSummary(r, "test").split("\n").slice(0, 2).join(" | "));
}

// ── [3] ocr mode ignores the text layer ─────────────────────────────────
{
  const r = await processPdf(buildDensePdf(1, 10), ocrUrl, { mode: "ocr" });
  console.log(`[3] ocr mode on a text PDF: ${Math.round(r.durationMs / 1000)}s, usage=${JSON.stringify(r.usage)}`);
  check(r.textLayerPages.length === 0 && r.ocrPages.join() === "1", "the page was OCR'd despite its text layer");
  check(r.usage.completionTokens > 0, "OCR service was used");
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
