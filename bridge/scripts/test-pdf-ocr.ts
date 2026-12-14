/**
 * End-to-end test: build a 2-page PDF (hand-written PDF syntax), then run
 * processPdf against the real OCR service.
 *
 * Usage: npx tsx scripts/test-pdf-ocr.mjs [ocrBaseUrl]
 */
import { processPdf, bytesFromBase64, buildPdfSummary } from "../src/pdf.js";
import { buildPdf } from "./lib/build-test-pdf.js";

const ocrUrl = process.argv[2] ?? "http://100.94.110.66:8901";

const bytes = buildPdf([
  "Invoice No: 2026-0417",
  "Total Amount: 1337.00 USD",
]);
console.log("PDF bytes:", bytes.length);

// Sanity: the base64 round-trip used by the extension → bridge path.
const roundTrip = bytesFromBase64(Buffer.from(bytes).toString("base64"));
if (Buffer.compare(Buffer.from(roundTrip), Buffer.from(bytes)) !== 0) throw new Error("base64 round-trip mismatch");

console.log("OCR URL:", ocrUrl);
const t0 = Date.now();
const result = await processPdf(roundTrip, ocrUrl, { mode: "ocr" });
console.log(`done in ${Date.now() - t0}ms; pages: [${result.pagesProcessed}] of ${result.totalPages}, capped=${result.pagesCapped} textTruncated=${result.textTruncated}`);
console.log("─── summary ───");
console.log(buildPdfSummary(result, "test"));
