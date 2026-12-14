// Probe the OCR service (OpenAI-compatible llama-server + PaddleOCR-VL GGUF).
// Usage: node bridge/scripts/test-ocr.mjs [baseUrl]
const base = process.argv[2] || "http://100.94.110.66:8901";
const fs = await import("node:fs/promises");

const b64 = await fs.readFile(new URL("./ocr-test.png", import.meta.url)).then((b) => b.toString("base64"));
console.log("image bytes:", b64.length, "b64 chars");

// 1) resolve model id
const models = await fetch(`${base}/v1/models`).then((r) => r.json());
const model = models?.data?.[0]?.id;
console.log("model id:", model);

// 2) OCR via chat completions
const body = {
  model,
  messages: [
    {
      role: "user",
      content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: "" },
      ],
    },
  ],
};
const t0 = Date.now();
const resp = await fetch(`${base}/v1/chat/completions`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const json = await resp.json();
console.log("HTTP", resp.status, `(${Date.now() - t0}ms)`);
console.log("content:", JSON.stringify(json.choices?.[0]?.message?.content, null, 2));
console.log("usage:", JSON.stringify(json.usage));
