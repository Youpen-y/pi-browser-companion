/** OCR an image fetched over HTTP — the path ocr_image takes after the background fetch.
 *  Serves a local test image over HTTP so it runs without external network. */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { processImageViaOcr, imageMimeType, imageSize } from "../src/ocr-service.js";

const file = readFileSync(new URL("./ocr-test.jpg", import.meta.url));
const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "image/jpeg" });
  res.end(file);
}).listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", () => r()));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/photo.jpg`;

try {
  const resp = await fetch(url);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  console.log(`GET ${url} → ${resp.headers.get("content-type")}; sniffed ${imageMimeType(bytes)} ${JSON.stringify(imageSize(bytes))}, ${bytes.length} bytes`);
  const r = await processImageViaOcr(bytes, process.argv[2] ?? "http://100.94.110.66:8901");
  console.log(`OCR ${Math.round(r.durationMs / 1000)}s: ${JSON.stringify(r.text)}`);
  process.exit(r.text.includes("2026-0417") ? 0 : 1);
} finally {
  server.close();
}
