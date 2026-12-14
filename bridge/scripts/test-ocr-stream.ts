/**
 * Streaming test: OCR one dense page with an onProgress listener and check
 * that the transcription arrives incrementally (SSE), monotonically, and that
 * the final text matches the resolved result.
 *
 * Usage: npx tsx scripts/test-ocr-stream.ts [ocrBaseUrl]
 */
import { processPdf } from "../src/pdf.js";
import { buildDensePdf } from "./lib/build-test-pdf.js";

const ocrUrl = process.argv[2] ?? "http://100.94.110.66:8901";
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "   ✅" : "   ❌"} ${label}`); if (!ok) failures++; };

const seen: Array<{ page: number | null; len: number; t: number }> = [];
const t0 = Date.now();
const result = await processPdf(buildDensePdf(1, 45), ocrUrl, {
  mode: "ocr",
  onProgress: (p) => seen.push({ page: p.page, len: p.partialText.length, t: Date.now() - t0 }),
});

const streaming = seen.filter((s) => s.page !== null);
console.log(`notifications: ${seen.length} total, ${streaming.length} while page 1 streamed, over ${Math.round((t0 ? (Date.now() - t0) : 0) / 1000)}s`);
check(streaming.length >= 5, "text arrived in several increments (not one blob at the end)");
check(streaming.some((s) => s.len > 0 && s.len < result.text.length - 50), "partial text was visible before the page finished");
check(streaming.every((s, i) => i === 0 || s.len >= streaming[i - 1].len), "partial text grew monotonically");
check(seen.at(-1)?.page === null, "ended with a page-complete notification");
check(result.text.includes("Page 1 line 1:") && result.text.includes("line 45:"), "final text complete (line 1 … line 45)");

// Gaps between notifications should be ≥ the throttle interval once text is flowing.
const gaps = streaming.slice(1).map((s, i) => s.t - streaming[i].t);
console.log(`   notify gaps (ms): first ${gaps.slice(0, 4).map(Math.round).join(", ")} … median ${Math.round([...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] ?? 0)}`);
console.log(`   usage=${JSON.stringify(result.usage)}`);

// ── Abort mid-stream: the rejection must follow at once, not after the page finishes ──
{
  const ac = new AbortController();
  let abortAt = 0;
  let err: unknown;
  try {
    // Abort as soon as the first text has streamed in — i.e. with the request in flight.
    await processPdf(buildDensePdf(1, 44), ocrUrl, {
      mode: "ocr",
      signal: ac.signal,
      onProgress: (p) => { if (p.partialText && !abortAt) { abortAt = Date.now(); ac.abort(); } },
    });
  } catch (e) {
    err = e;
  }
  const took = abortAt ? Date.now() - abortAt : -1;
  console.log(`\nabort mid-stream: rejected ${took}ms after the abort with "${(err as Error)?.message}"`);
  check(abortAt > 0 && ac.signal.aborted && (err as Error)?.message === "aborted", "user abort surfaced as \"aborted\"");
  check(took >= 0 && took < 3000, "rejection was immediate (the in-flight request was cancelled)");
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
