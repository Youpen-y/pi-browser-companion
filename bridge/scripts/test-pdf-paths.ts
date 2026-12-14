/**
 * Path-specific tests for the PDF→OCR fix:
 *  1. file:// URL → disk read → OCR (local PDF flow)
 *  2. sensitive-path rejection
 *  3. real arxiv PDF fetched over HTTP → OCR (remote flow, bytes as the
 *     background will deliver them)
 *
 * Usage: npx tsx scripts/test-pdf-paths.ts [ocrBaseUrl]
 */
import { writeFileSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bytesFromFileUrl, processPdf, buildPdfSummary } from "../src/pdf.js";
import { sensitiveReason } from "../src/pi-agent.js";
import { buildPdf } from "./lib/build-test-pdf.js";

const ocrUrl = process.argv[2] ?? "http://100.94.110.66:8901";
let failures = 0;

// ── 1. file:// flow ──────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), "pi-pdf-"));
  const file = join(dir, "local-doc.pdf");
  writeFileSync(file, buildPdf(["Local file PDF test", "via file URL"]));
  const fileUrl = pathToFileURL(file).href; // file:///C:/Users/.../local-doc.pdf
  console.log("1) file URL:", fileUrl);
  const bytes = await bytesFromFileUrl(fileUrl);
  const result = await processPdf(bytes, ocrUrl, { mode: "ocr" });
  const ok = result.text.includes("Local file PDF test") && result.text.includes("via file URL");
  console.log(ok ? "   ✅ OCR text matches" : `   ❌ unexpected text: ${result.text.slice(0, 200)}`);
  if (!ok) failures++;
}

// ── 2. sensitive-path rejection (mirror of the pi-agent check) ────────
{
  const sshPath = join(homedir(), ".ssh", "doc.pdf");
  const sensitive = sensitiveReason(sshPath);
  console.log("2) sensitive check for", sshPath, "→", sensitive);
  const ok = sensitive !== null;
  console.log(ok ? "   ✅ sensitive path blocked" : "   ❌ NOT blocked");
  if (!ok) failures++;
}

// ── 3. real arxiv PDF (remote flow) ───────────────────────────────────
{
  const url = "https://arxiv.org/pdf/2606.03264";
  console.log("3) fetching", url);
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  console.log(`   got ${(buf.length / 1024).toFixed(0)} KB, magic: ${String.fromCharCode(...buf.subarray(0, 5))}`);
  const t0 = Date.now();
  const result = await processPdf(buf, ocrUrl, { pages: [1, 2], mode: "ocr" }); // cap: keep the test quick
  const summary = buildPdfSummary(result, url);
  const looksRight = result.pagesProcessed.length > 0 && result.text.length > 200;
  console.log(`   OCR'd ${result.pagesProcessed.length}/${result.totalPages} pages in ${((Date.now() - t0) / 1000).toFixed(0)}s, ${result.text.length} chars`);
  console.log(looksRight ? "   ✅ arxiv PDF extracted" : "   ❌ extraction looks wrong");
  console.log("   first lines:", result.text.split("\n").filter(Boolean).slice(0, 4).join(" | ").slice(0, 220));
  if (!looksRight) failures++;
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
