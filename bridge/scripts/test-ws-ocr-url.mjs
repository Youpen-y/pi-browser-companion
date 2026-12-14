/** WS integration test: connect to the bridge, send set_ocr_url, expect an ack. */
import WebSocket from "ws";

const url = process.argv[2] ?? "ws://127.0.0.1:18731";
const ocrUrl = process.argv[3] ?? "http://100.94.110.66:8901";

const ws = new WebSocket(url);
const timeout = setTimeout(() => { console.error("TIMEOUT"); process.exit(1); }, 10_000);

ws.on("open", () => {
  console.log("connected, sending set_ocr_url…");
  ws.send(JSON.stringify({ type: "set_ocr_url", url: ocrUrl }) + "\n");
});
ws.on("message", (data) => {
  for (const line of String(data).split("\n").filter(Boolean)) {
    const msg = JSON.parse(line);
    if (msg.type === "response" && msg.command === "set_ocr_url") {
      console.log("ack:", JSON.stringify(msg));
      clearTimeout(timeout);
      ws.close();
      process.exit(0);
    }
    // connect handshake + broadcasts from the live extension — ignore quietly
  }
});
ws.on("error", (err) => { console.error("ws error:", err.message); process.exit(1); });
