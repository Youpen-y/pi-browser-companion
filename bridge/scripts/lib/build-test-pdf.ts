/** Build minimal, valid multi-page PDFs for tests (hand-written PDF syntax). */

function assemble(pageStreams: string[]): Uint8Array {
  const objects: string[] = [];
  // 1: catalog, 2: pages tree; then per page: content + page; last: font
  const kids: string[] = [];
  let nextObj = 3;
  for (const stream of pageStreams) {
    const contentId = nextObj++;
    const pageId = nextObj++;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${nextObj} 0 R >> >> /Contents ${contentId} 0 R >>`;
    kids.push(`${pageId} 0 R`);
  }
  const fontId = nextObj++;
  objects[fontId] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageStreams.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    if (!objects[i]) continue;
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    out += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(out, "latin1"));
}

/** One text line + a "page marker" line per page (sparse pages — fast OCR). */
export function buildPdf(pages: string[]): Uint8Array {
  return assemble(
    pages.map(
      (text) => `BT /F1 24 Tf 72 700 Td (${text}) Tj 0 -36 Td (page marker) Tj ET`,
    ),
  );
}

/** Letter pages full of 10pt text lines — emulates a paper/report page (slow, dense OCR). */
export function buildDensePdf(pages: number, linesPerPage = 45): Uint8Array {
  return assemble(
    Array.from({ length: pages }, (_, p) => {
      let s = "BT /F1 10 Tf 72 740 Td 14 TL\n";
      for (let l = 0; l < linesPerPage; l++) {
        s += `(Page ${p + 1} line ${l + 1}: the quick brown fox jumps over the lazy dog 0123456789) Tj T*\n`;
      }
      return s + "ET";
    }),
  );
}

/** A text page followed by blank pages (no text layer) — for text-layer/OCR split tests. */
export function buildMixedPdf(textPages: number, blankPages: number): Uint8Array {
  const streams = Array.from({ length: textPages }, (_, p) => {
    let s = "BT /F1 10 Tf 72 740 Td 14 TL\n";
    for (let l = 0; l < 45; l++) s += `(Text page ${p + 1} line ${l + 1}: the quick brown fox jumps over the lazy dog 0123456789) Tj T*\n`;
    return s + "ET";
  });
  for (let i = 0; i < blankPages; i++) streams.push(""); // empty content stream: renders blank, no text layer
  return assemble(streams);
}
