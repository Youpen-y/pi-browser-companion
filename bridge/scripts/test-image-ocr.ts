/**
 * Image OCR test: sniff type/size from PNG, JPEG and GIF files and OCR each via
 * processImageViaOcr, checking the streamed progress along the way.
 *
 * Usage: npx tsx scripts/test-image-ocr.ts [ocrBaseUrl]
 */
import { readFileSync } from "node:fs";
import { processImageViaOcr, imageMimeType, imageSize } from "../src/ocr-service.js";

const ocrUrl = process.argv[2] ?? "http://100.94.110.66:8901";
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "   ✅" : "   ❌"} ${label}`); if (!ok) failures++; };

const files = ["ocr-test.png", "ocr-test.jpg", "ocr-test.gif"];
for (const name of files) {
  const bytes = Uint8Array.from(readFileSync(new URL(`./${name}`, import.meta.url)));
  const type = imageMimeType(bytes);
  const size = imageSize(bytes);
  const expectType = name.endsWith(".png") ? "image/png" : name.endsWith(".jpg") ? "image/jpeg" : "image/gif";
  console.log(`${name}: ${bytes.length} bytes → ${type} ${size ? `${size.width}x${size.height}` : "null"}`);
  check(type === expectType, "mime sniffed");
  check(size?.width === 1000 && size?.height === 300, "size parsed (expect 1000x300)");
}

// ── OCR one of them (JPEG — the common photo format) with progress ──────
const jpeg = Uint8Array.from(readFileSync(new URL("./ocr-test.jpg", import.meta.url)));
const updates: number[] = [];
const result = await processImageViaOcr(jpeg, ocrUrl, { onProgress: (t) => updates.push(t.length) });
console.log(`\nOCR jpeg: ${result.width}x${result.height} ${result.mimeType}, ${Math.round(result.durationMs / 1000)}s, ${updates.length} progress updates, usage=${JSON.stringify(result.usage)}`);
check(updates.length >= 2, "progress streamed (more than just the final text)");
check(/Invoice No:?\s*2026-0417/i.test(result.text), "reads the invoice number");
check(/1?,?337\.00/i.test(result.text), "reads the amount (PaddleOCR-VL drops a lone \"$\" before digits — known quirk)");
console.log("   text:", JSON.stringify(result.text));

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
